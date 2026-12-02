import { Router } from "express";
import express from "express";
import { getActionById } from "../shared/actions/confirmationGate.ts";
import { renderMarkdownToPdf } from "../shared/pdf/render.ts";
import { runAgentAsk } from "../denials_appeals/agent.ts";
import { loadSkills } from "../denials_appeals/skills/index.ts";
import { isAuthorized, MAX_DELEGATION_DEPTH } from "../agents/authorization.ts";
import { setIO as setProposeIO } from "../denials_appeals/tools/proposeAction.ts";
import { setIO as setPacketIO } from "../denials_appeals/tools/assembleAppealsPacket.ts";
import {
  listDocs,
  getDoc,
  uploadDoc,
  deleteDoc,
  type KbContentType,
} from "../denials_appeals/kb/store.ts";
import {
  listCases,
  getCase,
  appendEvent,
  type DenialEventType,
} from "../denials_appeals/cases/store.ts";
import { startCaseLogListener } from "../denials_appeals/cases/busListener.ts";
import type { Server as SocketIOServer } from "socket.io";

const router = Router();

export function initDenialsAppeals(io: SocketIOServer) {
  setProposeIO(io);
  setPacketIO(io);
  // Bridge action-lifecycle events into the per-denial case log.
  startCaseLogListener();
}

const ALLOWED_DENIAL_EVENT_TYPES: DenialEventType[] = [
  "kb_doc_attached",
  "payer_response_received",
  "appeal_outcome",
  "note",
];

// KB uploads can be ~MBs (PDF base64). The global express.json() limit
// (100kb default) is too small. This local middleware bumps the limit
// only for the KB upload route.
const KB_BODY_LIMIT = process.env.KB_BODY_LIMIT ?? "12mb";
const kbUploadJson = express.json({ limit: KB_BODY_LIMIT });

// --- Health -----------------------------------------------------------------
router.get("/health", (_req, res) => {
  const skills = loadSkills();
  res.json({
    status: "ok",
    agent: "denials-appeals",
    role: "Denial classification + appeal-letter drafting — sub-agent of medical-biller",
    skills_loaded: skills.length,
    timestamp: new Date().toISOString(),
  });
});

// --- Skills -----------------------------------------------------------------
router.get("/skills", (_req, res) => {
  res.json({ skills: loadSkills() });
});

// --- Ask (internal) ---------------------------------------------------------
router.post("/ask", async (req, res) => {
  const { question, caller, correlation_id, depth } = req.body ?? {};

  if (!question || typeof question !== "string") {
    res.status(400).json({ error: "question is required" });
    return;
  }
  if (!caller || typeof caller !== "string") {
    res.status(400).json({ error: "caller is required" });
    return;
  }
  if (!isAuthorized("denials-appeals", caller)) {
    res
      .status(403)
      .json({ error: `Caller ${caller} not authorized to ask denials-appeals` });
    return;
  }
  const d = typeof depth === "number" ? depth : 1;
  if (d > MAX_DELEGATION_DEPTH) {
    res.status(409).json({ error: "Max delegation depth exceeded" });
    return;
  }

  try {
    const result = await runAgentAsk(question, {
      caller,
      correlation_id: String(correlation_id ?? `corr_${Date.now()}`),
      depth: d,
    });
    res.json(result);
  } catch (err) {
    console.error("Denials & Appeals ask error:", err);
    res.status(500).json({ error: "Agent request failed" });
  }
});

// --- Knowledge base CRUD ----------------------------------------------------
// All KB endpoints are read-write and unauthenticated within the loopback
// app gauntlet — the global Basic-auth guard upstream is the access control.
// Format: see server/denials_appeals/kb/store.ts.

// GET /kb — list metadata; optional ?tag=foo&tag=bar filter.
router.get("/kb", (req, res) => {
  const raw = req.query.tag;
  const tags = Array.isArray(raw)
    ? raw.map((t) => String(t).toLowerCase())
    : raw
      ? [String(raw).toLowerCase()]
      : undefined;
  res.json({ docs: listDocs(tags) });
});

// GET /kb/:doc_id — full doc including content (utf8 text or base64 pdf).
router.get("/kb/:doc_id", (req, res) => {
  const doc = getDoc(req.params.doc_id);
  if (!doc) {
    res.status(404).json({ error: "not found" });
    return;
  }
  res.json(doc);
});

// POST /kb — upload a new doc. Body shape:
//   { title, content_type: "markdown"|"text"|"pdf", filename,
//     source_url?, tags?: string[], summary?, content, encoding: "utf8"|"base64" }
router.post("/kb", kbUploadJson, (req, res) => {
  const body = (req.body ?? {}) as {
    title?: string;
    content_type?: KbContentType;
    filename?: string;
    source_url?: string;
    tags?: string[];
    summary?: string;
    content?: string;
    encoding?: "utf8" | "base64";
  };
  if (!body.title || typeof body.title !== "string") {
    res.status(400).json({ error: "title is required" });
    return;
  }
  if (
    body.content_type !== "markdown" &&
    body.content_type !== "text" &&
    body.content_type !== "pdf"
  ) {
    res
      .status(400)
      .json({ error: "content_type must be 'markdown', 'text', or 'pdf'" });
    return;
  }
  if (!body.content || typeof body.content !== "string") {
    res.status(400).json({ error: "content is required" });
    return;
  }
  if (body.encoding !== "utf8" && body.encoding !== "base64") {
    res.status(400).json({ error: "encoding must be 'utf8' or 'base64'" });
    return;
  }
  if (body.content_type === "pdf" && body.encoding !== "base64") {
    res.status(400).json({ error: "pdf uploads must use base64 encoding" });
    return;
  }
  if ([body.filename, body.source_url, body.summary].some(v => v != null && typeof v !== "string") ||
      (body.tags != null && (!Array.isArray(body.tags) || !body.tags.every(t => typeof t === "string")))) {
    res.status(400).json({ error: "Invalid document metadata" });
    return;
  }
  if (body.content_type === "pdf" && !body.summary?.trim()) {
    res.status(400).json({
      error:
        "summary is required for pdf uploads (server-side text extraction is unavailable; the agent needs a written summary to cite)",
    });
    return;
  }
  try {
    const meta = uploadDoc({
      title: body.title,
      content_type: body.content_type,
      filename: body.filename ?? body.title,
      source_url: body.source_url,
      tags: body.tags,
      summary: body.summary,
      content: body.content,
      encoding: body.encoding,
    });
    res.status(201).json(meta);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// DELETE /kb/:doc_id
router.delete("/kb/:doc_id", (req, res) => {
  const ok = deleteDoc(req.params.doc_id);
  if (!ok) {
    res.status(404).json({ error: "not found" });
    return;
  }
  res.json({ ok: true });
});

// Render the exact pending review snapshot, including packets restored after restart.
router.get("/packets/:action_id/pdf", async (req, res) => {
  const action = getActionById(req.params.action_id);
  const meta = action?.preview.metadata;
  if (action?.action_type !== "draft_document" || action.status !== "pending" ||
      typeof meta?.denial_id !== "string") {
    return res.sendStatus(404);
  }
  const pdf = await renderMarkdownToPdf(action.preview.content, {
    page_header: `Appeals packet — ${meta.denial_id}`,
  });
  const filenameId = meta.denial_id.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 150);
  res.attachment(`appeals-packet-${filenameId}.pdf`).send(pdf);
});

// --- Case log -------------------------------------------------------------
// One file per denial under server/denials_appeals/case_log/, append-only.
// Status is derived from the latest event — see store.ts/deriveStatus.

// GET /cases — list every denial we know about with current status.
router.get("/cases", (_req, res) => {
  res.json({ cases: listCases() });
});

// GET /cases/:denial_id — full timeline for one denial.
router.get("/cases/:denial_id", (req, res) => {
  const c = getCase(req.params.denial_id);
  if (!c) {
    res.status(404).json({ error: "not found" });
    return;
  }
  res.json(c);
});

// POST /cases/:denial_id/events — append a manual event (founder-only).
// Used to record payer_response_received or appeal_outcome from the UI.
router.post("/cases/:denial_id/events", (req, res) => {
  const denial_id = req.params.denial_id;
  const body = (req.body ?? {}) as {
    type?: string;
    summary?: string;
    metadata?: Record<string, unknown>;
  };
  if (
    !body.type ||
    !ALLOWED_DENIAL_EVENT_TYPES.includes(body.type as DenialEventType)
  ) {
    res.status(400).json({
      error: `type must be one of: ${ALLOWED_DENIAL_EVENT_TYPES.join(", ")}`,
    });
    return;
  }
  if (!body.summary || typeof body.summary !== "string") {
    res.status(400).json({ error: "summary is required" });
    return;
  }
  try {
    if (["payer_response_received","appeal_outcome"].includes(body.type) && getCase(denial_id)?.events.some(e => e.type === "notice_imported"))
      return res.status(409).json({ error: "Record the dated payer response on the imported denial in Claim Worklist." });
    const ev = appendEvent({
      denial_id,
      type: body.type as DenialEventType,
      summary: body.summary,
      agent_id: "founder",
      metadata: body.metadata,
    });
    res.status(201).json({ ok: true, event: ev });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

export default router;
