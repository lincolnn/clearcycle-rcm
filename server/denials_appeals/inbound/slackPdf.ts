import { wrapToolResult } from "../../shared/tools/untrustedWrap.ts";
/**
 * Inbound orchestrator: when a biller drops a denial PDF into
 * #billing-ops (or whatever SLACK_APPEALS_REVIEWER_CHANNEL is set
 * to), this pipeline turns it into an appeals packet posted right
 * back into the same thread.
 *
 * Flow:
 *   1. Slack `file_shared` handler in slack/bot.ts validates that the
 *      file is in the configured reviewer channel and is a PDF, then
 *      calls processInboundPdf below.
 *   2. We download the file via files.info → url_private (needs
 *      files:read scope on the bot).
 *   3. extractPdfText pulls plain text out of the PDF.
 *   4. extractDenialFields runs a single Claude call to parse the
 *      structured denial fields. If required fields (claim id, payer,
 *      amount, reason code) are missing OR the doc isn't a denial, we
 *      reply in-thread asking for the missing fields and stop.
 *   5. appendEvent("discovered") on the case log keyed by the
 *      extracted claim_id.
 *   6. We open a SlackThreadContext so assemble_appeals_packet's
 *      handler knows to post into THIS thread instead of going through
 *      the Action Center.
 *   7. We invoke the denials-appeals agent via runAgentAsk with a
 *      structured task: "we just received this denial — pick KB docs,
 *      draft the letter, then assemble_appeals_packet". The agent's
 *      assemble_appeals_packet call posts the packet markdown back
 *      into the originating thread and writes packet_drafted +
 *      packet_sent to the case log.
 *   8. We clear the thread context.
 *
 * Idempotency: each Slack file_shared event delivers a unique file_id;
 * we tag it on the discovered/case-log events as `source_file_id`.
 * Slack occasionally redelivers events under load — the orchestrator
 * checks for an existing case-log entry with the same source_file_id
 * and skips reprocessing.
 */

import { runAgentAsk } from "../agent.ts";
import { extractPdfText } from "../../shared/pdf/extract.ts";
import {
  downloadSlackFile,
  getSlackFileInfo,
  postThreadReply,
} from "../../channels/slack/files.ts";
import { extractDenialFields } from "./extractDenialFields.ts";
import {
  appendEvent,
  readEvents,
} from "../cases/store.ts";
import { withSlackThreadContext } from "./threadContext.ts";

export interface InboundPdfInput {
  bot_token: string;
  /** The channel the file was shared into (where we post the reply). */
  channel_id: string;
  /** The Slack file id from the file_shared event. */
  file_id: string;
  /** Slack user id of whoever uploaded the file. */
  user_id?: string;
  /**
   * The thread ts to reply into. Slack file_shared events sometimes
   * include a `thread_ts` (when the file was uploaded inside a thread)
   * but more commonly the file is uploaded as a top-level message and
   * the message ts itself becomes the thread root. We pass either; the
   * orchestrator falls back to the file's own share message.
   */
  thread_ts?: string;
}

function pickShareTs(
  fileShares: NonNullable<
    Awaited<ReturnType<typeof getSlackFileInfo>>["file"]
  >["shares"],
  channel_id: string
): string | undefined {
  if (!fileShares) return undefined;
  for (const bucket of [fileShares.public, fileShares.private]) {
    if (!bucket) continue;
    const shares = bucket[channel_id];
    if (shares && shares.length > 0) {
      // Use the most recent share's ts (or its thread root if it was
      // uploaded inside an existing thread).
      const last = shares[shares.length - 1];
      return last.thread_ts ?? last.ts;
    }
  }
  return undefined;
}

export async function processInboundPdf(input: InboundPdfInput): Promise<void> {
  const { bot_token, channel_id, file_id } = input;

  if (channel_id !== process.env.SLACK_APPEALS_REVIEWER_CHANNEL) return;

  const info = await getSlackFileInfo(bot_token, file_id);
  if (!info.ok || !info.file) {
    console.warn(`[inbound-pdf] files.info failed: ${info.error}`);
    return;
  }
  const file = info.file;

  // Filter: only PDFs.
  const looksPdf =
    (file.filetype && file.filetype.toLowerCase() === "pdf") ||
    (file.mimetype && file.mimetype.toLowerCase() === "application/pdf") ||
    (file.name && file.name.toLowerCase().endsWith(".pdf"));
  if (!looksPdf) {
    console.log(
      `[inbound-pdf] ignoring non-pdf file=${file_id} type=${file.filetype} mime=${file.mimetype}`
    );
    return;
  }

  // Slack's files.info sometimes returns before the file's shares are
  // populated (race against completeUploadExternal). Retry up to ~6s
  // before giving up.
  let thread_ts: string | undefined =
    pickShareTs(file.shares, channel_id);
  if (!thread_ts) {
    for (let i = 0; i < 6 && !thread_ts; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const retry = await getSlackFileInfo(bot_token, file_id);
      if (retry.ok && retry.file) {
        Object.assign(file, retry.file);
        thread_ts = pickShareTs(retry.file.shares, channel_id);
      }
    }
  }
  if (!thread_ts) {
    console.warn(
      `[inbound-pdf] could not determine thread_ts for file=${file_id} in channel=${channel_id} after retry`
    );
    return;
  }

  if (input.thread_ts && input.thread_ts !== thread_ts) return;

  // Reply quickly so the biller knows the bot saw the upload.
  await postThreadReply(
    bot_token,
    channel_id,
    thread_ts,
    `🤖 Got it — reading \`${file.name}\` and drafting an appeals packet.`
  );

  // Download the binary.
  if (!file.url_private) {
    await postThreadReply(
      bot_token,
      channel_id,
      thread_ts,
      `⚠️ Couldn't read \`${file.name}\` — no \`url_private\` from Slack. Files:read scope may be missing or the bot lost access to the channel.`
    );
    return;
  }
  const dl = await downloadSlackFile(bot_token, file.url_private);
  if (!dl.ok || !dl.bytes) {
    await postThreadReply(
      bot_token,
      channel_id,
      thread_ts,
      `⚠️ Couldn't download \`${file.name}\`: ${dl.error}. The bot may need the \`files:read\` scope (re-install the app after adding it).`
    );
    return;
  }

  // Extract text.
  const ext = await extractPdfText(dl.bytes);
  if (ext.ok === false) {
    await postThreadReply(
      bot_token,
      channel_id,
      thread_ts,
      `⚠️ Couldn't read \`${file.name}\`: ${ext.error}. If this is a scanned image PDF, please run OCR first.`
    );
    return;
  }
  if (ext.truncated) {
    console.log(
      `[inbound-pdf] truncated text from ${file.name} (${dl.bytes.byteLength} bytes)`
    );
  }

  // Extract structured fields.
  const fields = await extractDenialFields(ext.text);

  // The hard floor: without claim_id and payer we genuinely can't
  // proceed (no way to key a case file or address the appeal letter).
  // Everything else is best-effort — we draft the packet with
  // placeholders for partial fields and flag them in the thread.
  const f = fields.fields ?? null;
  if (!f || !f.claim_id || !f.payer) {
    const present = f
      ? [
          f.claim_id ? `claim_id=\`${f.claim_id}\`` : null,
          f.payer ? `payer=\`${f.payer}\`` : null,
          f.denied_amount_usd != null
            ? `amount=\`$${f.denied_amount_usd}\``
            : null,
          f.reason_code ? `reason=\`${f.reason_code}\`` : null,
        ]
          .filter(Boolean)
          .join(", ")
      : "(nothing)";
    const stillMissing: string[] = [];
    if (!f?.claim_id) stillMissing.push("claim_id");
    if (!f?.payer) stillMissing.push("payer");
    const errorNote = fields.error ? `\n\n_${fields.error}_` : "";
    await postThreadReply(
      bot_token,
      channel_id,
      thread_ts,
      `⚠️ I read \`${file.name}\` but couldn't pull a claim id and payer from it — those are the minimum I need to start a case file.${errorNote}\n\nWhat I did extract: ${present}\n\nReply in this thread with the missing fields (e.g. *claim_id: DEMO-CLAIM-01, payer: Juniper Sample Plan*) or skip if this isn't a denial.`
    );
    return;
  }

  const claim_id = f.claim_id;
  const payer = f.payer;
  // Best-effort placeholders for fields the extractor couldn't pull.
  // The agent's prompt is told to handle "0" / "UNKNOWN" gracefully,
  // and the bot's thread reply (further down) tells the founder what
  // to fill in if they want to refine the draft.
  const amount_usd = f.denied_amount_usd ?? 0;
  const reason_code = f.reason_code ?? "UNKNOWN";
  const missing_optional: string[] = [];
  if (f.denied_amount_usd == null) missing_optional.push("denied_amount_usd");
  if (!f.reason_code) missing_optional.push("reason_code");
  if (!f.appeal_deadline) missing_optional.push("appeal_deadline");

  // Idempotency: skip if we've already processed this exact source file.
  const existing = readEvents(claim_id);
  const alreadyProcessed = existing.some(
    (e) => e.metadata?.source_file_id === file_id
  );
  if (alreadyProcessed) {
    console.log(
      `[inbound-pdf] file=${file_id} already processed for ${claim_id}; skipping`
    );
    return;
  }

  // Log discovery on the case timeline.
  appendEvent({
    denial_id: claim_id,
    type: "discovered",
    agent_id: "denials-appeals",
    summary: `Inbound denial PDF received in #${channel_id} (${file.name}). Payer: ${payer}, $${amount_usd.toLocaleString()}, ${reason_code}.`,
    metadata: {
      source: "slack-pdf",
      source_file_id: file_id,
      source_filename: file.name,
      source_user_id: input.user_id ?? file.user,
      slack_channel_id: channel_id,
      slack_thread_ts: thread_ts,
      payer,
      amount_usd,
      reason_code,
      reason_text: f.reason_text ?? undefined,
      denied_at: f.denied_at ?? undefined,
      appeal_deadline: f.appeal_deadline ?? undefined,
      patient_ref: f.patient_ref ?? undefined,
      missing_optional: missing_optional.length > 0 ? missing_optional : undefined,
    },
  });

  // If the extractor couldn't get every optional field, tell the
  // founder what was inferred / what's still TBD before the agent
  // starts drafting. They can correct in-thread (we don't yet parse
  // those replies, but the biller team uses them for context when
  // they edit the draft markdown).
  if (missing_optional.length > 0) {
    const inferredLines: string[] = [];
    inferredLines.push(`📝 _Extracted from \`${file.name}\` — please verify before sending:_`);
    inferredLines.push(`• Claim ID: \`${claim_id}\``);
    inferredLines.push(`• Payer: ${payer}`);
    inferredLines.push(
      `• Denied amount: ${
        f.denied_amount_usd != null
          ? "$" + f.denied_amount_usd.toLocaleString()
          : "_couldn't parse — please add to the draft_"
      }`
    );
    inferredLines.push(
      `• Reason code: ${
        f.reason_code
          ? f.reason_code +
            (f.reason_text ? ` _("${f.reason_text.slice(0, 100)}")_` : "")
          : "_couldn't infer a CARC code — agent will draft a generic medical-necessity appeal; please refine_"
      }`
    );
    if (f.appeal_deadline)
      inferredLines.push(`• Appeal deadline: ${f.appeal_deadline}`);
    else
      inferredLines.push(`• Appeal deadline: _not stated; default to 30 days from denial date if unknown_`);
    await postThreadReply(
      bot_token,
      channel_id,
      thread_ts,
      inferredLines.join("\n")
    );
  }

  // Build the agent prompt. Restate everything explicitly because the
  // agent doesn't see the Slack thread.
  const question = [
    "A denial PDF was uploaded. Use the extracted fields below as source data.",
    wrapToolResult("denial_pdf", JSON.stringify({ filename: file.name, ...f, denial_id: claim_id, payer, amount_usd, reason_code })),
    "",
    "Build a complete appeals packet for this denial:",
    "1. Call list_kb_docs (filter by reason code or relevant tags) to find guidelines / RCTs in the knowledge base.",
    "2. Call read_kb_doc on each one you'll cite — quote sparingly, cite by title + source_url.",
    "3. Draft the appeal letter body in markdown, citing each kb doc by title where you quote it.",
    "4. Call assemble_appeals_packet with the letter body and the ordered kb_doc_ids you cited. The packet will be posted directly back to the originating Slack thread.",
    "",
    "Use denial_id, payer, amount_usd, reason_code and patient_ref from the extracted fields when assembling the packet.",
    "",
    "If the knowledge base is empty for this reason code, draft the letter without citations and note in the `reason` field that the KB lacked supporting docs.",
    "",
    'If amount or reason_code is "UNKNOWN" / "$0" (extractor couldn\'t parse them), explicitly note this in the `reason` field — something like "Note: extractor could not parse [denied_amount | CARC code]; biller must fill in before submission." The biller-facing thread already has a parallel note, but flagging it inside the packet markdown ensures it isn\'t missed when the .md is converted to letterhead.',
  ]
    .filter(Boolean)
    .join("\n");

  // Open the Slack thread context so assemble_appeals_packet posts
  // straight into this thread instead of routing through the Action
  // Center.
  const context = {
    channel_id,
    thread_ts,
    denial_id: claim_id,
    source_file_id: file_id,
    source_user_id: input.user_id ?? file.user,
    bot_token,
  };
  try {
    const result = await withSlackThreadContext(context, () => runAgentAsk(question, {
      caller: "channel:slack-pdf",
      correlation_id: `slack_pdf_${file_id}`,
      depth: 0,
    }));
    if (result.error && !result.answer) {
      await postThreadReply(
        bot_token,
        channel_id,
        thread_ts,
        `⚠️ Agent run errored: ${result.error}`
      );
      appendEvent({
        denial_id: claim_id,
        type: "note",
        agent_id: "denials-appeals",
        summary: `Agent run errored during inbound-pdf flow: ${result.error}`,
        metadata: { source_file_id: file_id },
      });
    }
  } catch (err) {
    console.error("[inbound-pdf] agent run crashed:", err);
    await postThreadReply(
      bot_token,
      channel_id,
      thread_ts,
      `⚠️ Crashed building the packet: ${(err as Error).message}`
    );
  }
}
