/**
 * End-to-end smoke test for the inbound denial-PDF pipeline.
 *
 * Three modes:
 *   --dry         (default)  Build the synthetic PDF in memory, verify
 *                            pdf-parse extracts the text, run
 *                            extractDenialFields and confirm all
 *                            required fields parse out. No Slack
 *                            upload, no LLM calls beyond the
 *                            extractor (Haiku).
 *   --post                    Upload the synthetic PDF into the
 *                            configured SLACK_APPEALS_REVIEWER_CHANNEL
 *                            and invoke processInboundPdf directly.
 *                            Tests every link in the chain except the
 *                            actual Slack file_shared event delivery
 *                            (Slack suppresses self-bot file events,
 *                            so the bot's own uploads don't trigger
 *                            file_shared on the same bot).
 *   --save-pdf [path]         Write the synthetic PDF to disk and exit.
 *                            Drop the file into #billing-ops yourself
 *                            (or have any non-bot user do it) to
 *                            validate the file_shared delivery path
 *                            in production. Path defaults to
 *                            /tmp/smoke-denial-<stamp>.pdf.
 *   --keep                    Leave the test case log file on disk
 *                            after a --post run. Default: cleaned up.
 *
 * Usage:
 *   npx tsx scripts/test-inbound-pdf.ts                  # dry parse-only
 *   npx tsx scripts/test-inbound-pdf.ts --post           # bot upload, direct invoke
 *   npx tsx scripts/test-inbound-pdf.ts --save-pdf       # write PDF, drop manually
 *
 * The PDF content is clearly labeled "[SMOKE TEST]" so anyone reading
 * #billing-ops can see it isn't a real denial. The bot's auto-respond
 * packet header will inherit that prefix because the agent quotes the
 * payer/claim id verbatim.
 */

import dotenv from "dotenv";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";
import { existsSync, rmSync, writeFileSync } from "fs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, "..");
dotenv.config({ path: join(REPO_ROOT, ".env"), override: true });

import { extractPdfText } from "../server/shared/pdf/extract.ts";
import { extractDenialFields } from "../server/denials_appeals/inbound/extractDenialFields.ts";
import { readEvents } from "../server/denials_appeals/cases/store.ts";
import { processInboundPdf } from "../server/denials_appeals/inbound/slackPdf.ts";

const argv = process.argv.slice(2);
const args = new Set(argv);
const POST = args.has("--post");
const KEEP = args.has("--keep");

// --save-pdf [path] — write the synthetic PDF to disk, print
// drag-and-drop instructions, and exit. Used to validate the actual
// Slack file_shared event delivery path (which can't be tested by the
// bot uploading to itself, since Slack suppresses self-bot events).
//
// Path resolution:
//   --save-pdf                    → /tmp/smoke-denial-<stamp>.pdf
//   --save-pdf /path/to/file.pdf  → exact path provided
function findSavePdfPath(): string | null {
  const flagIdx = argv.indexOf("--save-pdf");
  if (flagIdx === -1) return null;
  const next = argv[flagIdx + 1];
  // Treat as a path only if the next arg isn't another flag.
  if (next && !next.startsWith("--")) return next;
  return `/tmp/smoke-denial-${Date.now().toString(36).toUpperCase()}.pdf`;
}
const SAVE_PDF_PATH = findSavePdfPath();

const SLACK_API = "https://slack.com/api";
const STAMP = Date.now().toString(36).toUpperCase();
const TEST_CLAIM_ID = `SMOKE-CLAIM-${STAMP}`;
const TEST_PAYER = "Smoke Test Payer";
const TEST_AMOUNT = 1234.56;
const TEST_REASON = "CO-50";

const CASE_PATH = join(
  REPO_ROOT,
  "server",
  "denials_appeals",
  "case_log",
  `${TEST_CLAIM_ID}.jsonl`
);

// --- helpers ----------------------------------------------------------------

function header(label: string) {
  console.log(`\n=== ${label} ===`);
}
function ok(msg: string) {
  console.log(`  ✓ ${msg}`);
}
function fail(msg: string) {
  console.log(`  ✗ ${msg}`);
}
function info(msg: string) {
  console.log(`  · ${msg}`);
}

// --- minimal hand-crafted PDF generator ------------------------------------
// One page, Helvetica 11pt, plain text. No external deps. Produces a real
// valid PDF that pdf-parse extracts cleanly.

function escapePdfString(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function buildMinimalPdf(lines: string[]): Buffer {
  const x = 72;
  const yStart = 740;
  const lineHeight = 14;

  // Build the content stream byte string.
  let content = "BT\n/F1 11 Tf\n";
  content += `${x} ${yStart} Td\n`;
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) content += `0 -${lineHeight} Td\n`;
    content += `(${escapePdfString(lines[i])}) Tj\n`;
  }
  content += "ET";

  // Object bodies, in order — content stream computes its /Length from
  // the byte length of the stream.
  const contentBytes = Buffer.byteLength(content, "binary");
  const objs: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /Resources 4 0 R /MediaBox [0 0 612 792] /Contents 5 0 R >>",
    "<< /Font << /F1 6 0 R >> >>",
    `<< /Length ${contentBytes} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];

  // Assemble byte-by-byte tracking offsets for the xref table.
  let pdf = "%PDF-1.4\n%âãÏÓ\n";
  const offsets: number[] = [];
  for (let i = 0; i < objs.length; i++) {
    offsets.push(Buffer.byteLength(pdf, "binary"));
    pdf += `${i + 1} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xrefStart = Buffer.byteLength(pdf, "binary");
  pdf += "xref\n";
  pdf += `0 ${objs.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 0; i < objs.length; i++) {
    pdf += offsets[i].toString().padStart(10, "0") + " 00000 n \n";
  }
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\n`;
  pdf += `startxref\n${xrefStart}\n%%EOF\n`;

  return Buffer.from(pdf, "binary");
}

function buildSyntheticDenialPdf(): Buffer {
  return buildMinimalPdf([
    "[SMOKE TEST] DENIAL NOTICE",
    "",
    `Date: ${new Date().toISOString().split("T")[0]}`,
    `Payer: ${TEST_PAYER}`,
    `Claim ID: ${TEST_CLAIM_ID}`,
    `Patient ref: P-SMK-${STAMP}`,
    `Denied amount: $${TEST_AMOUNT.toFixed(2)}`,
    `Reason code: ${TEST_REASON}`,
    "Reason: Service not medically necessary per plan guidelines.",
    "",
    "Date of service: 2026-04-15",
    "Appeal deadline: 2026-06-15",
    "",
    "Fictional note: standing tolerance improved from 8 to 18 minutes.",
    "The sample therapy visit included supported balance practice.",
    "",
    "If you wish to appeal, you must submit within 60 days of this",
    "notice with supporting clinical documentation.",
    "",
    "This is an automated smoke test of the the practice inbound-PDF",
    "pipeline. Safe to ignore or delete from #billing-ops.",
  ]);
}

// --- mode: dry --------------------------------------------------------------

async function runDry(): Promise<number> {
  header("CONFIG");
  const token = process.env.SLACK_BOT_TOKEN;
  const channel = process.env.SLACK_APPEALS_REVIEWER_CHANNEL;
  if (POST && !token) {
    fail("SLACK_BOT_TOKEN required for --post");
    return 1;
  }
  if (POST && !channel) {
    fail("SLACK_APPEALS_REVIEWER_CHANNEL required for --post");
    return 1;
  }
  ok(`test claim id: ${TEST_CLAIM_ID}`);
  if (token) ok(`SLACK_BOT_TOKEN present (${token.slice(0, 5)}…)`);
  if (channel) ok(`SLACK_APPEALS_REVIEWER_CHANNEL = ${channel}`);

  header("PDF GENERATION");
  const pdf = buildSyntheticDenialPdf();
  ok(`built synthetic denial PDF (${pdf.byteLength} bytes)`);

  header("PDF PARSE");
  const ext = await extractPdfText(pdf);
  if (!ext.ok) {
    fail(`pdf-parse failed: ${ext.error}`);
    return 1;
  }
  if (!ext.text.includes(TEST_CLAIM_ID)) {
    fail(
      `extracted text doesn't contain ${TEST_CLAIM_ID} — pdf-parse may be broken`
    );
    info(`first 200 chars: ${ext.text.slice(0, 200)}`);
    return 1;
  }
  ok(`extracted ${ext.text.length} chars; ${TEST_CLAIM_ID} found in text`);

  header("DENIAL-FIELD EXTRACTION");
  const f = await extractDenialFields(ext.text);
  if (!f.ok || !f.fields) {
    fail(`extractDenialFields failed: ${f.error ?? "missing fields"}`);
    if (f.missing_required)
      info(`missing required: ${f.missing_required.join(", ")}`);
    return 1;
  }
  ok(`claim_id  → ${f.fields.claim_id}`);
  ok(`payer     → ${f.fields.payer}`);
  ok(`amount    → $${f.fields.denied_amount_usd}`);
  ok(`reason    → ${f.fields.reason_code}`);
  ok(`deadline  → ${f.fields.appeal_deadline}`);
  ok(`patient   → ${f.fields.patient_ref}`);
  if (f.fields.claim_id !== TEST_CLAIM_ID) {
    fail(
      `expected claim_id=${TEST_CLAIM_ID}, got ${f.fields.claim_id} — extractor may be hallucinating`
    );
    return 1;
  }
  if (Math.abs((f.fields.denied_amount_usd ?? 0) - TEST_AMOUNT) > 0.01) {
    fail(
      `expected amount=$${TEST_AMOUNT}, got $${f.fields.denied_amount_usd}`
    );
    return 1;
  }
  if (f.fields.reason_code !== TEST_REASON) {
    fail(`expected reason=${TEST_REASON}, got ${f.fields.reason_code}`);
    return 1;
  }

  console.log(
    "\nDry-run preflight passed. Re-run with --post to upload to Slack and verify the full chain."
  );
  return 0;
}

// --- mode: post -------------------------------------------------------------

interface UploadResult {
  ok: boolean;
  file_id?: string;
  channel_id?: string;
  thread_ts?: string;
  error?: string;
}

async function resolveChannelIdViaPostMessage(
  token: string,
  channel: string
): Promise<string | null> {
  // files.completeUploadExternal requires a real channel id (C…/G…),
  // not a #name. chat.postMessage accepts either and returns the
  // resolved id on its response — cheapest way to get it without
  // needing channels:read / groups:read scopes for conversations.list.
  const r = await fetch(`${SLACK_API}/chat.postMessage`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      channel,
      text: `🧪 _Uploading smoke-test denial PDF (${TEST_CLAIM_ID})…_`,
      mrkdwn: true,
    }),
  });
  const body = (await r.json()) as { ok: boolean; channel?: string };
  return body.ok && body.channel ? body.channel : null;
}

async function uploadPdfToSlack(
  token: string,
  channel: string,
  pdf: Buffer,
  filename: string
): Promise<UploadResult> {
  const channelId = await resolveChannelIdViaPostMessage(token, channel);
  if (!channelId) {
    return {
      ok: false,
      error: `Could not resolve channel ${channel} (chat.postMessage failed — confirm the bot is in the channel and chat:write is granted)`,
    };
  }
  // Carry the resolved id through to the result regardless of whether
  // the file's shares object has populated by the time
  // completeUploadExternal returns.
  const resolvedChannelId = channelId;

  // Step 1: get upload URL.
  const params = new URLSearchParams({
    filename,
    length: String(pdf.byteLength),
  });
  const r1 = await fetch(`${SLACK_API}/files.getUploadURLExternal?${params}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const body1 = (await r1.json()) as {
    ok: boolean;
    upload_url?: string;
    file_id?: string;
    error?: string;
  };
  if (!body1.ok || !body1.upload_url || !body1.file_id) {
    return { ok: false, error: body1.error ?? "no upload_url" };
  }

  // Step 2: POST bytes.
  const r2 = await fetch(body1.upload_url, {
    method: "POST",
    headers: { "Content-Type": "application/pdf" },
    body: pdf as unknown as BodyInit,
  });
  if (!r2.ok) {
    return { ok: false, error: `bytes POST returned HTTP ${r2.status}` };
  }

  // Step 3: complete + share into channel. Slack accepts a #name or id;
  // the response carries the resolved channel id and the message ts.
  const r3 = await fetch(`${SLACK_API}/files.completeUploadExternal`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      files: [{ id: body1.file_id, title: "[SMOKE TEST] denial.pdf" }],
      channel_id: channelId,
    }),
  });
  const body3 = (await r3.json()) as {
    ok: boolean;
    files?: Array<{
      id: string;
      shares?: {
        public?: Record<string, Array<{ ts: string; thread_ts?: string }>>;
        private?: Record<string, Array<{ ts: string; thread_ts?: string }>>;
      };
    }>;
    error?: string;
  };
  if (!body3.ok) return { ok: false, error: body3.error };

  // Pull the resolved channel id + share ts (which is what file_shared
  // delivers on the server side as the message that contains the file).
  const file = body3.files?.[0];
  let channel_id: string | undefined;
  let thread_ts: string | undefined;
  for (const bucket of [file?.shares?.public, file?.shares?.private]) {
    if (!bucket) continue;
    const entries = Object.entries(bucket);
    if (entries.length > 0) {
      const [cid, shares] = entries[0];
      channel_id = cid;
      thread_ts = shares[0]?.thread_ts ?? shares[0]?.ts;
      break;
    }
  }

  return {
    ok: true,
    file_id: body1.file_id,
    channel_id: channel_id ?? resolvedChannelId,
    thread_ts,
  };
}

async function runPost(): Promise<number> {
  const dryCode = await runDry();
  if (dryCode !== 0) return dryCode;

  header("LIVE UPLOAD");
  const token = process.env.SLACK_BOT_TOKEN!;
  const channel = process.env.SLACK_APPEALS_REVIEWER_CHANNEL!;
  const pdf = buildSyntheticDenialPdf();
  info(`uploading ${pdf.byteLength} bytes to ${channel}…`);

  const upload = await uploadPdfToSlack(
    token,
    channel,
    pdf,
    `smoke-denial-${STAMP}.pdf`
  );
  if (!upload.ok) {
    fail(`upload failed: ${upload.error}`);
    return 1;
  }
  ok(`uploaded file_id=${upload.file_id} channel=${upload.channel_id} ts=${upload.thread_ts ?? "(deferred)"}`);

  if (!upload.file_id || !upload.channel_id) {
    fail("upload response was missing file_id / channel_id");
    return 1;
  }
  // Slack's completeUploadExternal sometimes returns before shares is
  // populated. Wait a moment so the orchestrator's files.info call can
  // see where the file landed.
  await new Promise((r) => setTimeout(r, 1500));

  // Slack does NOT deliver file_shared events to a bot for files the
  // bot itself uploaded (self-loop suppression). So we invoke the
  // orchestrator directly here with the file_id from our upload —
  // tests every link in the chain except the Slack-side file_shared
  // delivery, which has to be validated by a human dropping a real PDF.
  header("INVOKING ORCHESTRATOR DIRECTLY");
  info(
    "Slack suppresses file_shared events for bot-uploaded files; calling processInboundPdf directly."
  );
  info(
    "Real biller PDF uploads (human, not bot) will trigger the file_shared path normally."
  );
  await processInboundPdf({
    bot_token: token,
    channel_id: upload.channel_id,
    file_id: upload.file_id,
    thread_ts: upload.thread_ts,
  });

  header("RESULT");
  const lastEvents = readEvents(TEST_CLAIM_ID);
  info(
    `case log has ${lastEvents.length} event(s): [${lastEvents.map((e) => e.type).join(", ")}]`
  );
  let exitCode = 0;
  const sent = lastEvents.find((e) => e.type === "packet_sent");
  const drafted = lastEvents.find((e) => e.type === "packet_drafted");
  const discovered = lastEvents.find((e) => e.type === "discovered");
  const note = lastEvents.find(
    (e) => e.type === "note" && e.metadata?.source_file_id === upload.file_id
  );

  if (sent) {
    ok("packet_sent landed in the case log");
    info(`summary: ${sent.summary}`);
    const md = sent.metadata ?? {};
    info(`channel: ${String(md.slack_channel_id ?? "")}`);
    info(`thread_ts: ${String(md.slack_thread_ts ?? "")}`);
    info(`source_file_id: ${String(md.source_file_id ?? "")}`);
    info(
      "→ check #billing-ops for the [SMOKE TEST] reply + uploaded packet .md in the upload thread"
    );
  } else if (drafted && !sent) {
    fail("packet_drafted landed but packet_sent didn't — Slack thread post likely failed");
    exitCode = 2;
  } else if (discovered && !drafted) {
    fail("discovered fired but packet_drafted didn't — agent run probably errored");
    exitCode = 2;
  } else if (note) {
    fail(`orchestrator wrote a note: ${note.summary}`);
    exitCode = 2;
  } else if (lastEvents.length === 0) {
    fail("orchestrator wrote no events — extraction probably failed");
    exitCode = 3;
  } else {
    fail("unexpected case-log state");
    exitCode = 4;
  }

  cleanup();
  return exitCode;
}

function cleanup() {
  if (KEEP) {
    info(`--keep set; case log retained at ${CASE_PATH}`);
    return;
  }
  if (existsSync(CASE_PATH)) {
    rmSync(CASE_PATH);
    info(`cleaned up ${CASE_PATH}`);
  }
}

function runSavePdf(path: string): number {
  console.log(`[inbound-pdf smoke] mode=save-pdf`);
  header("PDF GENERATION");
  const pdf = buildSyntheticDenialPdf();
  ok(`built synthetic denial PDF (${pdf.byteLength} bytes)`);
  try {
    writeFileSync(path, pdf);
    ok(`wrote ${path}`);
  } catch (err) {
    fail(`could not write ${path}: ${(err as Error).message}`);
    return 1;
  }

  header("WHAT TO DO NEXT");
  info(`The PDF claim id is ${TEST_CLAIM_ID} — the bot will key its case log off this.`);
  info("Drop this PDF into #billing-ops from your own Slack account (NOT the bot — Slack suppresses self-bot file_shared events).");
  info("");
  info("Within ~1 sec the bot should reply in the upload thread:");
  info("  🤖 Got it — reading <filename> and drafting an appeals packet.");
  info("");
  info("Within ~15 sec you'll see:");
  info("  📬 Appeals packet drafted — " + TEST_CLAIM_ID);
  info("  + an appeals-packet-" + TEST_CLAIM_ID + ".md file uploaded as a thread reply");
  info("");
  info("To watch the case log fill in real time, in another terminal run:");
  info(
    `  watch -n 1 'cat server/denials_appeals/case_log/${TEST_CLAIM_ID}.jsonl 2>/dev/null | jq -c .'`
  );
  info("");
  info("Or open the dashboard → Medical Biller → Denials & Appeals → Cases panel.");
  info(
    `The case row will appear with denial_id=${TEST_CLAIM_ID} and status pill cycling discovered → drafting → sent.`
  );
  return 0;
}

async function main(): Promise<number> {
  if (SAVE_PDF_PATH) return runSavePdf(SAVE_PDF_PATH);
  console.log(
    `[inbound-pdf smoke] mode=${POST ? "post" : "dry"} keep=${KEEP}`
  );
  if (POST) return runPost();
  return runDry();
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error("[inbound-pdf smoke] crashed:", err);
    process.exit(99);
  });
