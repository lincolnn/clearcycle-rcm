/**
 * Verifies the agent actually USES uploaded KB content when drafting
 * an appeals packet — not just that the tools are wired.
 *
 * Flow:
 *   1. Upload a uniquely-titled KB doc via /api/denials-appeals/kb with
 *      a fictional payer clause for the agent to quote.
 *   2. Run processInboundPdf with a synthetic CO-50 denial that should
 *      pattern-match the KB doc's tags.
 *   3. From the resulting case_log packet_sent event, pull the
 *      slack_file_id, then fetch that file's contents via Slack's
 *      url_private endpoint.
 *   4. Search the packet markdown for:
 *        a) the KB doc's title (proves it's listed in references)
 *        b) the unique magic phrase from the doc's content (proves
 *           the agent actually quoted from the doc body, not just
 *           hallucinated a citation)
 *   5. Clean up: delete the KB doc + case-log file.
 *
 * Usage:
 *   npx tsx scripts/test-kb-citation.ts
 */

import dotenv from "dotenv";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";
import { existsSync, rmSync } from "fs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, "..");
dotenv.config({ path: join(REPO_ROOT, ".env"), override: true });

import { processInboundPdf } from "../server/denials_appeals/inbound/slackPdf.ts";
import { readEvents } from "../server/denials_appeals/cases/store.ts";
import { uploadDoc, deleteDoc } from "../server/denials_appeals/kb/store.ts";

const SLACK_API = "https://slack.com/api";
const STAMP = Date.now().toString(36).toUpperCase();
const TEST_CLAIM_ID = `KB-CITE-CLAIM-${STAMP}`;
const KB_DOC_ID = `kb-cite-test-${STAMP.toLowerCase()}`;
const KB_DOC_TITLE = `KB-CITE-TEST Fictional Payer Policy (${STAMP})`;
const KB_MAGIC_QUOTE = `KB-CITE-MAGIC-${STAMP}`;
const CASE_PATH = join(
  REPO_ROOT,
  "server",
  "denials_appeals",
  "case_log",
  `${TEST_CLAIM_ID}.jsonl`
);

function header(s: string) {
  console.log(`\n=== ${s} ===`);
}
function ok(s: string) {
  console.log(`  ✓ ${s}`);
}
function fail(s: string) {
  console.log(`  ✗ ${s}`);
}
function info(s: string) {
  console.log(`  · ${s}`);
}

// --- 1. Seed KB ------------------------------------------------------------

const KB_BODY = `# KB-Cite Test Payer — fictional policy

## Section 2 — Review of continued therapy

For this test case, the reviewer considers documented prior therapy and
the functional goal. Cite the following fictional clause when it applies:

> ${KB_MAGIC_QUOTE}: The appeal must identify the prior therapy and the
> functional goal for the requested course of treatment.
`;

// --- 2. Build a synthetic CO-50 denial PDF (in-memory) ---------------------

function escapePdfString(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}
function buildMinimalPdf(lines: string[]): Buffer {
  let content = "BT\n/F1 11 Tf\n72 740 Td\n";
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) content += `0 -14 Td\n`;
    content += `(${escapePdfString(lines[i])}) Tj\n`;
  }
  content += "ET";
  const contentBytes = Buffer.byteLength(content, "binary");
  const objs: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /Resources 4 0 R /MediaBox [0 0 612 792] /Contents 5 0 R >>",
    "<< /Font << /F1 6 0 R >> >>",
    `<< /Length ${contentBytes} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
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
    "[KB-CITATION TEST] DENIAL NOTICE",
    "",
    `Date: ${new Date().toISOString().split("T")[0]}`,
    `Payer: KB-Cite Test Payer`,
    `Claim ID: ${TEST_CLAIM_ID}`,
    `Patient ref: P-KBC-${STAMP}`,
    `Denied amount: $145.00`,
    `Reason code: CO-50`,
    "Reason: Service is not medically necessary per plan guidelines.",
    "Date of service: 2026-04-15",
    "Appeal deadline: 2026-06-15",
    "",
    "Fictional note: standing tolerance improved from 8 to 18 minutes.",
    "Functional goal: stand long enough to prepare a meal.",
    "",
    "[KB CITATION TEST PDF — verifies the agent pulls from KB.]",
  ]);
}

// --- 3. Upload PDF + invoke orchestrator ----------------------------------

interface UploadResult {
  ok: boolean;
  file_id?: string;
  channel_id?: string;
  error?: string;
}

async function resolveChannel(token: string, target: string): Promise<string | null> {
  const r = await fetch(`${SLACK_API}/chat.postMessage`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      channel: target,
      text: `🧪 _Uploading KB-citation-test denial PDF (${TEST_CLAIM_ID})…_`,
      mrkdwn: true,
    }),
  });
  const body = (await r.json()) as { ok: boolean; channel?: string };
  return body.ok && body.channel ? body.channel : null;
}

async function uploadPdf(
  token: string,
  channelId: string,
  pdf: Buffer,
  filename: string
): Promise<UploadResult> {
  const params = new URLSearchParams({
    filename,
    length: String(pdf.byteLength),
  });
  const r1 = await fetch(`${SLACK_API}/files.getUploadURLExternal?${params}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const b1 = (await r1.json()) as {
    ok: boolean;
    upload_url?: string;
    file_id?: string;
    error?: string;
  };
  if (!b1.ok || !b1.upload_url || !b1.file_id) {
    return { ok: false, error: b1.error };
  }
  const r2 = await fetch(b1.upload_url, {
    method: "POST",
    headers: { "Content-Type": "application/pdf" },
    body: pdf as unknown as BodyInit,
  });
  if (!r2.ok) return { ok: false, error: `bytes POST ${r2.status}` };
  const r3 = await fetch(`${SLACK_API}/files.completeUploadExternal`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      files: [{ id: b1.file_id, title: "[KB-CITATION TEST]" }],
      channel_id: channelId,
    }),
  });
  const b3 = (await r3.json()) as { ok: boolean; error?: string };
  if (!b3.ok) return { ok: false, error: b3.error };
  return { ok: true, file_id: b1.file_id, channel_id: channelId };
}

async function fetchSlackFileText(token: string, file_id: string): Promise<string | null> {
  const r = await fetch(`${SLACK_API}/files.info?file=${file_id}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const body = (await r.json()) as {
    ok: boolean;
    file?: { url_private?: string };
  };
  if (!body.ok || !body.file?.url_private) return null;
  const r2 = await fetch(body.file.url_private, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!r2.ok) return null;
  return await r2.text();
}

async function main(): Promise<number> {
  const token = process.env.SLACK_BOT_TOKEN;
  const channel = process.env.SLACK_APPEALS_REVIEWER_CHANNEL;
  if (!token || !channel) {
    fail("SLACK_BOT_TOKEN + SLACK_APPEALS_REVIEWER_CHANNEL required");
    return 1;
  }

  header("STEP 1 — SEED KB DOC");
  const meta = uploadDoc({
    title: KB_DOC_TITLE,
    content_type: "markdown",
    filename: `${KB_DOC_ID}.md`,
    tags: ["fictional-policy", "co-50", "chronic-pain", "vr", "kb-cite-test"],
    summary: "Fictional payer criteria for the synthetic continued-therapy appeal.",
    content: KB_BODY,
    encoding: "utf8",
  });
  ok(`uploaded ${meta.doc_id} (${meta.byte_size} bytes)`);
  if (meta.doc_id !== KB_DOC_ID) {
    info(`note: actual doc_id is "${meta.doc_id}" (slugifier collision avoidance)`);
  }
  const actualDocId = meta.doc_id;

  header("STEP 2 — UPLOAD SYNTHETIC DENIAL PDF");
  const channelId = await resolveChannel(token, channel);
  if (!channelId) {
    fail("could not resolve channel");
    deleteDoc(actualDocId);
    return 1;
  }
  ok(`resolved ${channel} → ${channelId}`);
  const pdf = buildSyntheticDenialPdf();
  const upload = await uploadPdf(token, channelId, pdf, `kb-cite-${STAMP}.pdf`);
  if (!upload.ok || !upload.file_id) {
    fail(`pdf upload failed: ${upload.error}`);
    deleteDoc(actualDocId);
    return 1;
  }
  ok(`uploaded denial PDF as ${upload.file_id}`);

  // Wait for Slack to settle the file's shares (sometimes
  // completeUploadExternal returns before shares is populated).
  await new Promise((r) => setTimeout(r, 4000));

  header("STEP 3 — INVOKE ORCHESTRATOR");
  await processInboundPdf({
    bot_token: token,
    channel_id: channelId,
    file_id: upload.file_id,
  });

  header("STEP 4 — POLL CASE LOG (Slack also delivers file_shared concurrently; either path can win)");
  let events = readEvents(TEST_CLAIM_ID);
  let sent = events.find((e) => e.type === "packet_sent");
  const start = Date.now();
  while (!sent && Date.now() - start < 60_000) {
    await new Promise((r) => setTimeout(r, 1500));
    events = readEvents(TEST_CLAIM_ID);
    sent = events.find((e) => e.type === "packet_sent");
  }
  info(`case events: [${events.map((e) => e.type).join(", ")}]`);
  // Detailed dump for debugging path selection (auto-respond vs Action Center).
  for (const ev of events) {
    const md = ev.metadata ?? {};
    const flags: string[] = [];
    if (md.auto_respond) flags.push("auto_respond");
    if (md.slack_file_id) flags.push("slack_file_id=" + md.slack_file_id);
    if (md.pdf_file_id) flags.push("pdf_file_id=" + md.pdf_file_id);
    if (md.packet_pdf_file_id) flags.push("packet_pdf=" + md.packet_pdf_file_id);
    info(`  ${ev.type}  ${flags.join(" · ") || "(no upload metadata)"}`);
  }
  if (!sent) {
    fail("no packet_sent event after 60s — orchestrator failed somewhere");
    cleanup(actualDocId);
    return 2;
  }
  const slack_file_id = (sent.metadata?.slack_file_id as string | undefined) ?? "";
  const pdf_file_id = (sent.metadata?.pdf_file_id as string | undefined) ?? "";
  const pdf_error = (sent.metadata?.pdf_error as string | undefined) ?? "";
  if (!slack_file_id) {
    fail("packet_sent event missing slack_file_id metadata");
    cleanup(actualDocId);
    return 2;
  }
  // packet_sent metadata can come from EITHER path:
  //   - auto-respond (slackPdf via thread context):  slack_file_id (.md) + pdf_file_id (.pdf)
  //   - dashboard / appealsDelivery:                 packet_filename (.md) + packet_pdf_file_id (.pdf)
  const packet_pdf_file_id = (sent.metadata?.packet_pdf_file_id as string | undefined) ?? "";
  if (slack_file_id) {
    ok(`packet_sent (auto-respond) → slack_file_id=${slack_file_id} (.md)`);
    if (pdf_file_id) {
      ok(`auto-respond pdf_file_id=${pdf_file_id} (.pdf rendered + uploaded alongside)`);
    } else if (pdf_error) {
      fail(`auto-respond PDF generation failed: ${pdf_error}`);
    } else {
      fail("auto-respond packet_sent has no pdf_file_id and no pdf_error — PDF path not wired");
    }
  } else if (packet_pdf_file_id || sent.metadata?.packet_filename) {
    ok(`packet_sent (appealsDelivery / dashboard flow) → md=${String(sent.metadata?.packet_filename ?? "?")}`);
    if (packet_pdf_file_id) {
      ok(`appealsDelivery PDF uploaded → ${packet_pdf_file_id}`);
    } else {
      fail("appealsDelivery delivered .md but no PDF — pdf_base64 not staged on the action");
    }
  } else {
    fail("packet_sent metadata has neither auto-respond nor appealsDelivery upload markers");
  }

  header("STEP 5 — FETCH PACKET FROM SLACK");
  const packet = await fetchSlackFileText(token, slack_file_id);
  if (!packet) {
    fail("could not fetch packet markdown back from Slack");
    cleanup(actualDocId);
    return 2;
  }
  info(`packet length: ${packet.length} chars`);

  // Also fetch the PDF file (binary) and verify it's a real PDF.
  const pdfFidToCheck =
    pdf_file_id ||
    ((sent.metadata?.packet_pdf_file_id as string | undefined) ?? "");
  if (pdfFidToCheck) {
    const pdfMeta = await fetch(`${SLACK_API}/files.info?file=${pdfFidToCheck}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const pdfBody = (await pdfMeta.json()) as {
      ok: boolean;
      file?: { url_private?: string; size?: number; mimetype?: string };
    };
    if (pdfBody.ok && pdfBody.file?.url_private) {
      const r = await fetch(pdfBody.file.url_private, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const buf = Buffer.from(await r.arrayBuffer());
      const head = buf.subarray(0, 8).toString("ascii");
      if (head.startsWith("%PDF-")) {
        ok(
          `PDF fetched and verified — magic header "${head}", size=${buf.byteLength} bytes, mimetype=${pdfBody.file.mimetype}`
        );
      } else {
        fail(
          `fetched "PDF" doesn't start with %PDF- magic header (got "${head}") — PDF is corrupt`
        );
      }
    } else {
      fail("could not fetch PDF binary back from Slack");
    }
  }

  header("STEP 6 — VERIFY KB CITATION");
  const titleHit = packet.includes(KB_DOC_TITLE);
  const magicHit = packet.includes(KB_MAGIC_QUOTE);
  const docIdHit = packet.includes(actualDocId);
  if (titleHit) ok(`KB title found in packet → "${KB_DOC_TITLE}"`);
  else fail(`KB title NOT found in packet → "${KB_DOC_TITLE}"`);
  if (docIdHit) ok(`KB doc_id found in packet → ${actualDocId}`);
  else fail(`KB doc_id NOT found in packet → ${actualDocId}`);
  if (magicHit)
    ok(`magic body quote found → agent pulled actual content, not just title`);
  else
    fail(
      `magic body quote NOT found — agent may not have actually read the KB body`
    );

  // Print the references section from the packet for inspection.
  const refsIdx = packet.indexOf("## Cited references");
  if (refsIdx >= 0) {
    const tail = packet.slice(refsIdx, refsIdx + 1500);
    console.log("\n--- packet references section (first 1500 chars) ---");
    console.log(tail);
    console.log("--- end ---");
  } else {
    info('packet did not include a "## Cited references" section');
  }

  cleanup(actualDocId);

  if (titleHit && magicHit) {
    console.log("\n✅ PASS: agent fully USED the uploaded KB content.");
    return 0;
  }
  if (titleHit && !magicHit) {
    console.log(
      "\n⚠️  PARTIAL: agent listed the KB doc by title but didn't quote from its body."
    );
    return 1;
  }
  console.log("\n❌ FAIL: agent did not cite the KB content.");
  return 2;
}

function cleanup(actualDocId: string) {
  try {
    deleteDoc(actualDocId);
    info(`cleaned up KB doc ${actualDocId}`);
  } catch {
    /* noop */
  }
  if (existsSync(CASE_PATH)) {
    rmSync(CASE_PATH);
    info(`cleaned up case log ${CASE_PATH}`);
  }
}

main()
  .then((c) => process.exit(c))
  .catch((err) => {
    console.error("crashed:", err);
    process.exit(99);
  });
