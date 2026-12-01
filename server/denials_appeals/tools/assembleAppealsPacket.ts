import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import { dispatchAction } from "../../shared/actions/index.ts";
import { getDoc, listDocs } from "../kb/store.ts";
import { appendEvent, linkActionToDenial } from "../cases/store.ts";
import { getSlackThreadContext } from "../inbound/threadContext.ts";
import {
  postThreadReply,
  uploadFileToThread,
} from "../../channels/slack/files.ts";
import { renderMarkdownToPdf } from "../../shared/pdf/render.ts";
import type { Server as SocketIOServer } from "socket.io";

export const definition: Tool = {
  name: "assemble_appeals_packet",
  description:
    "Bundle a first-level appeal letter together with the cited knowledge-base documents into a single appeals packet routed to the Action Center for founder approval. Use after you have drafted the appeal letter body in markdown and selected the KB docs that anchor your argument. The packet's cover page lists the denial id, payer, amount, reason code, and a numbered list of cited references with title + source_url + byte_size. Markdown/text references are inlined under their headings; PDFs are linked by filename (the founder reviews the actual PDF in the KB folder before sending). Always cite each kb_doc_id you quote in the letter body.",
  input_schema: {
    type: "object" as const,
    properties: {
      denial_id: {
        type: "string",
        description: "The denial id this packet appeals (e.g. DEMO-DEN-01).",
      },
      payer: {
        type: "string",
        description: "Payer name (e.g. 'Kite Sample Plan', 'Juniper Sample Plan').",
      },
      patient_ref: {
        type: "string",
        description: "Patient reference id (de-identified).",
      },
      amount_usd: {
        type: "number",
        description: "Disputed dollar amount.",
      },
      reason_code: {
        type: "string",
        description: "Denial reason code (e.g. 'CO-50', 'CO-197').",
      },
      appeal_letter_markdown: {
        type: "string",
        description:
          "The full body of the appeal letter in markdown. Should already cite the KB docs by title where they're quoted.",
      },
      kb_doc_ids: {
        type: "array",
        items: { type: "string" },
        description:
          "doc_ids of the KB documents this packet cites. Order matters — they appear as numbered references in the cover page and references section.",
      },
      reason: {
        type: "string",
        description:
          "1–2 sentence rationale for the founder reviewing the packet (why this denial is appealable, what guideline anchors the argument).",
      },
    },
    required: [
      "denial_id",
      "payer",
      "amount_usd",
      "reason_code",
      "appeal_letter_markdown",
      "kb_doc_ids",
      "reason",
    ],
  },
};

let _io: SocketIOServer | null = null;
export function setIO(io: SocketIOServer) {
  _io = io;
}

interface PacketInput extends Record<string, unknown> {
  denial_id: string;
  payer: string;
  patient_ref?: string;
  amount_usd: number;
  reason_code: string;
  appeal_letter_markdown: string;
  kb_doc_ids: string[];
  reason: string;
}

function escMd(s: string): string {
  return s.replace(/\|/g, "\\|");
}

function buildPacketMarkdown(input: PacketInput): {
  markdown: string;
  missing: string[];
  cited_count: number;
} {
  const lines: string[] = [];
  const missing: string[] = [];
  const cited: { title: string; source_url?: string; byte_size: number; doc_id: string; type: string }[] = [];

  // Cover page
  lines.push(`# Appeals Packet — ${input.denial_id}`);
  lines.push("");
  lines.push(`| Field | Value |`);
  lines.push(`| --- | --- |`);
  lines.push(`| Denial ID | ${escMd(input.denial_id)} |`);
  lines.push(`| Payer | ${escMd(input.payer)} |`);
  if (input.patient_ref) lines.push(`| Patient ref | ${escMd(input.patient_ref)} |`);
  lines.push(`| Amount in dispute | $${input.amount_usd.toFixed(2)} |`);
  lines.push(`| Reason code | ${escMd(input.reason_code)} |`);
  lines.push(`| Assembled at | ${new Date().toISOString()} |`);
  lines.push("");
  lines.push(`**Why this is appealable:** ${input.reason.trim()}`);
  lines.push("");

  // References summary table
  lines.push(`## Cited references`);
  lines.push("");
  if (input.kb_doc_ids.length === 0) {
    lines.push("_(No KB references attached. Consider citing a guideline or RCT.)_");
  } else {
    lines.push(`| # | Title | Type | Source |`);
    lines.push(`| --- | --- | --- | --- |`);
    input.kb_doc_ids.forEach((id, i) => {
      const doc = getDoc(id);
      if (!doc) {
        missing.push(id);
        lines.push(`| ${i + 1} | _missing: ${escMd(id)}_ | — | — |`);
        return;
      }
      cited.push({
        title: doc.title,
        source_url: doc.source_url,
        byte_size: doc.byte_size,
        doc_id: doc.doc_id,
        type: doc.content_type,
      });
      const src = doc.source_url ? `[link](${doc.source_url})` : "uploaded";
      lines.push(`| ${i + 1} | ${escMd(doc.title)} | ${doc.content_type} | ${src} |`);
    });
  }
  lines.push("");

  // Letter body
  lines.push(`## Appeal letter`);
  lines.push("");
  lines.push(input.appeal_letter_markdown.trim());
  lines.push("");

  // Reference bodies (inlined for text/markdown, link-only for PDF)
  if (input.kb_doc_ids.length > 0) {
    lines.push(`## Reference bodies`);
    lines.push("");
    input.kb_doc_ids.forEach((id, i) => {
      const doc = getDoc(id);
      if (!doc) return;
      lines.push(`### ${i + 1}. ${doc.title}`);
      if (doc.source_url) lines.push(`Source: ${doc.source_url}`);
      lines.push(`File: \`${doc.filename}\` · ${doc.byte_size.toLocaleString()} bytes · tags: ${doc.tags.join(", ") || "—"}`);
      lines.push("");
      if (doc.summary) {
        lines.push(`**Summary (founder-written):** ${doc.summary}`);
        lines.push("");
      }
      if (doc.content_type === "pdf") {
        lines.push(
          `_PDF reference — review and attach \`${doc.filename}\` from the KB folder before sending._`
        );
      } else {
        const text = doc.content ?? "";
        const excerpt = text.length > 6_000 ? text.slice(0, 6_000) + "\n\n_(truncated)_" : text;
        lines.push("```");
        lines.push(excerpt);
        lines.push("```");
      }
      lines.push("");
    });
  }

  return { markdown: lines.join("\n"), missing, cited_count: cited.length };
}

function isPacketInput(input: Record<string, unknown>): input is PacketInput {
  return ["denial_id", "payer", "reason_code", "appeal_letter_markdown", "reason"]
    .every(key => typeof input[key] === "string" && input[key].trim().length > 0)
    && typeof input.amount_usd === "number" && Number.isFinite(input.amount_usd)
    && (input.patient_ref === undefined || typeof input.patient_ref === "string")
    && Array.isArray(input.kb_doc_ids) && input.kb_doc_ids.length <= 50
    && input.kb_doc_ids.every(id => typeof id === "string");
}

export async function handler(input: Record<string, unknown>) {
  if (!isPacketInput(input)) return { error: "Invalid appeal packet fields or citations" };

  const known = new Set(listDocs().map((d) => d.doc_id));
  const missingPreflight = input.kb_doc_ids.filter((id) => !known.has(id));

  const { markdown, missing, cited_count } = buildPacketMarkdown(input);

  // Auto-respond mode: if a Slack thread context is open (set by the
  // inbound PDF orchestrator), post the packet directly into that
  // thread and skip the Action Center approval gate. The biller team
  // is already in the thread; founder's review of every appeal is
  // unnecessary friction for this ingress path.
  const threadCtx = getSlackThreadContext();
  if (threadCtx) {
    if (threadCtx.denial_id !== input.denial_id) return { error: "Packet does not match the denial in this thread" };
    return autoRespondToThread(input, markdown, cited_count, missing, threadCtx);
  }

  // Founder-approval mode: standard dispatchAction → Action Center
  // path used by the dashboard "Build appeals packet" workflow.
  if (!_io) {
    return { error: "Socket.io not initialized. Cannot propose actions." };
  }

  // Render the PDF version up-front so the founder's approval (later)
  // already has it staged. We stash the base64 on the action metadata
  // so appealsDelivery can upload it alongside the .md to #billing-ops
  // without re-parsing the markdown. PDF errors are non-fatal — the
  // .md path still works.
  let pdfBase64: string | undefined;
  let pdfError: string | undefined;
  try {
    const pdfBuf = await renderMarkdownToPdf(markdown, {
      page_header: `Appeals packet — ${input.denial_id}`,
      page_footer: `${input.payer} · $${input.amount_usd.toFixed(2)} · ${input.reason_code}`,
    });
    pdfBase64 = pdfBuf.toString("base64");
  } catch (err) {
    pdfError = (err as Error).message;
  }

  const dispatch = await dispatchAction(
    "draft_document",
    `Appeals packet for ${input.denial_id} (${input.payer}, $${input.amount_usd.toFixed(
      2
    )}, ${input.reason_code}). ${cited_count} reference${cited_count === 1 ? "" : "s"} cited. ${input.reason.trim()}`,
    {
      title: `Appeals packet — ${input.denial_id}`,
      filename: `appeals-packet-${input.denial_id}.md`,
      content_type: "text/markdown",
      body: markdown,
      patient_ref: input.patient_ref,
      denial_id: input.denial_id,
      payer: input.payer,
      reason_code: input.reason_code,
      amount_usd: input.amount_usd,
      kb_doc_ids: input.kb_doc_ids,
      // Pre-rendered PDF for the appeals-delivery listener to upload
      // alongside the .md when the founder approves. Strip on render
      // so the action preview text doesn't include the base64 blob.
      pdf_base64: pdfBase64,
      pdf_filename: `appeals-packet-${input.denial_id}.pdf`,
      pdf_error: pdfError,
    },
    _io,
    "agent:denials-appeals"
  );

  // Record the case-log event + the action↔denial link so the bus
  // listener can emit packet_approved / packet_rejected later.
  if (dispatch.action_id) {
    try {
      linkActionToDenial(dispatch.action_id, input.denial_id, {
        summary: `Appeals packet for ${input.denial_id}`,
        payer: input.payer,
        amount_usd: input.amount_usd,
        reason_code: input.reason_code,
      });
      appendEvent({
        denial_id: input.denial_id,
        type: "packet_drafted",
        agent_id: "denials-appeals",
        action_id: dispatch.action_id,
        summary: `Drafted appeals packet (${cited_count} citation${cited_count === 1 ? "" : "s"}). Awaiting founder approval.`,
        metadata: {
          payer: input.payer,
          amount_usd: input.amount_usd,
          reason_code: input.reason_code,
          patient_ref: input.patient_ref,
          kb_doc_ids: input.kb_doc_ids,
          cited_count,
          missing_kb_doc_ids: missing.length > 0 ? missing : undefined,
        },
      });
    } catch (err) {
      // Case log is best-effort — don't fail the dispatch on log errors.
      console.warn("[denials-appeals] case log write failed:", (err as Error).message);
    }
  }

  return {
    ...dispatch,
    cited_count,
    missing_doc_ids: missing.length > 0 ? missing : undefined,
    missing_preflight:
      missingPreflight.length > 0 ? missingPreflight : undefined,
  };
}

/**
 * Auto-respond path for the inbound Slack-PDF flow. Posts a header
 * reply into the originating thread, uploads the packet markdown as a
 * file in the same thread, and writes both packet_drafted and
 * packet_sent events to the case log (since the auto-respond path
 * skips the founder-approval step, "drafted" and "sent" effectively
 * happen at the same instant).
 */
async function autoRespondToThread(
  input: PacketInput,
  markdown: string,
  cited_count: number,
  missing: string[],
  ctx: NonNullable<ReturnType<typeof getSlackThreadContext>>
) {
  const dollars = input.amount_usd.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const headerText =
    `📬 *Appeals packet drafted* — ${input.denial_id}\n` +
    `Payer: ${input.payer} · Amount: $${dollars} · Reason: ${input.reason_code}\n` +
    `Cited references: ${cited_count}${
      missing.length > 0 ? ` · ⚠️ missing: ${missing.join(", ")}` : ""
    }\n` +
    `Markdown attached below — review, convert to letterhead PDF, and submit.`;

  const headerSend = await postThreadReply(
    ctx.bot_token,
    ctx.channel_id,
    ctx.thread_ts,
    headerText
  );
  if (!headerSend.ok) {
    appendEvent({
      denial_id: input.denial_id,
      type: "note",
      agent_id: "denials-appeals",
      summary: `Auto-respond header post failed: ${headerSend.error ?? "unknown"}`,
      metadata: { slack_channel_id: ctx.channel_id, slack_thread_ts: ctx.thread_ts },
    });
    return {
      status: "error",
      action_id: "",
      summary: `Failed to post header to thread: ${headerSend.error}`,
      cited_count,
      missing_doc_ids: missing.length > 0 ? missing : undefined,
    };
  }

  const filename = `appeals-packet-${input.denial_id}.md`;
  const upload = await uploadFileToThread({
    token: ctx.bot_token,
    channel_id: ctx.channel_id,
    thread_ts: ctx.thread_ts,
    filename,
    bytes: Buffer.from(markdown, "utf-8"),
    contentType: "text/markdown",
    title: `Appeals packet — ${input.denial_id}`,
  });

  // Render a PDF version of the same packet and upload it as a sibling
  // file in the same thread. The biller team typically wants the PDF
  // for mailing/faxing to the payer; the .md stays as the editable
  // source of truth. PDF errors are non-fatal — we still flag the
  // success path on the .md upload above.
  let pdfUploadFileId: string | undefined;
  let pdfError: string | undefined;
  try {
    const pdfBuf = await renderMarkdownToPdf(markdown, {
      page_header: `Appeals packet — ${input.denial_id}`,
      page_footer: `${input.payer} · $${input.amount_usd.toFixed(2)} · ${input.reason_code}`,
    });
    const pdfFilename = `appeals-packet-${input.denial_id}.pdf`;
    const pdfUpload = await uploadFileToThread({
      token: ctx.bot_token,
      channel_id: ctx.channel_id,
      thread_ts: ctx.thread_ts,
      filename: pdfFilename,
      bytes: pdfBuf,
      contentType: "application/pdf",
      title: `Appeals packet (PDF) — ${input.denial_id}`,
    });
    if (pdfUpload.ok) {
      pdfUploadFileId = pdfUpload.file_id;
    } else {
      pdfError = pdfUpload.error;
    }
  } catch (err) {
    pdfError = (err as Error).message;
  }

  // Mirror the Action Center path's case-log shape so the dashboard's
  // status pill works the same regardless of ingress.
  const baseMeta = {
    payer: input.payer,
    amount_usd: input.amount_usd,
    reason_code: input.reason_code,
    patient_ref: input.patient_ref,
    kb_doc_ids: input.kb_doc_ids,
    cited_count,
    missing_kb_doc_ids: missing.length > 0 ? missing : undefined,
    slack_channel_id: ctx.channel_id,
    slack_thread_ts: ctx.thread_ts,
    source_file_id: ctx.source_file_id,
    source_user_id: ctx.source_user_id,
    auto_respond: true,
    pdf_file_id: pdfUploadFileId,
    pdf_error: pdfError,
  };
  appendEvent({
    denial_id: input.denial_id,
    type: "packet_drafted",
    agent_id: "denials-appeals",
    summary: `Drafted appeals packet (${cited_count} citation${
      cited_count === 1 ? "" : "s"
    }) via inbound PDF auto-respond.`,
    metadata: baseMeta,
  });

  if (upload.ok) {
    const pdfNote = pdfUploadFileId
      ? " PDF version uploaded alongside."
      : pdfError
        ? ` (PDF render failed: ${pdfError})`
        : "";
    appendEvent({
      denial_id: input.denial_id,
      type: "packet_sent",
      agent_id: "denials-appeals",
      summary:
        `Posted to Slack thread (${ctx.channel_id} · ${ctx.thread_ts}).` +
        pdfNote +
        " Awaiting biller submission to payer.",
      metadata: {
        ...baseMeta,
        slack_file_id: upload.file_id,
      },
    });
    return {
      status: "auto_responded",
      action_id: "",
      summary: `Posted appeals packet to Slack thread for ${input.denial_id}.`,
      cited_count,
      missing_doc_ids: missing.length > 0 ? missing : undefined,
      slack_channel_id: ctx.channel_id,
      slack_thread_ts: ctx.thread_ts,
      slack_file_id: upload.file_id,
      pdf_file_id: pdfUploadFileId,
      pdf_error: pdfError,
    };
  }

  appendEvent({
    denial_id: input.denial_id,
    type: "note",
    agent_id: "denials-appeals",
    summary: `Header posted but packet upload failed: ${upload.error ?? "unknown"}`,
    metadata: baseMeta,
  });
  return {
    status: "partial",
    action_id: "",
    summary: `Posted header but packet upload failed: ${upload.error}`,
    cited_count,
    missing_doc_ids: missing.length > 0 ? missing : undefined,
  };
}
