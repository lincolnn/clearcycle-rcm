/**
 * Per-denial case log — append-only JSONL.
 *
 * One file per denial id at server/denials_appeals/case_log/<denial_id>.jsonl,
 * one event per line. Never truncate or overwrite — every state
 * transition is preserved for audit. The current "status" of a case is
 * derived from the latest event (see deriveStatus).
 *
 * action_id → denial_id mapping lives in case_log/_actions.json so the
 * action bus listener can correlate an approve/reject back to its
 * denial without depending on the in-memory pendingActions map.
 */

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const CASE_LOG_DIR = join(__dirname, "..", "case_log");
const ACTION_INDEX_PATH = join(CASE_LOG_DIR, "_actions.json");

export type DenialEventType =
  | "source_received"
  | "review_handoff"
  | "review_draft"
  | "discovered"
  | "triaged"
  | "kb_doc_attached"
  | "letter_drafted"
  | "packet_drafted"
  | "packet_approved"
  | "packet_rejected"
  | "packet_sent"
  | "payer_response_received"
  | "appeal_outcome"
  | "note";

export type CaseStatus =
  | "discovered"
  | "drafting"
  | "awaiting_approval"
  | "rejected"
  | "approved"
  | "sent"
  | "awaiting_payer"
  | "won"
  | "lost"
  | "withdrawn";

export interface DenialEvent {
  ts: string;
  denial_id: string;
  type: DenialEventType;
  summary: string;
  agent_id?: string;
  action_id?: string;
  message_id?: string;
  metadata?: Record<string, unknown>;
}

export interface CaseSummary {
  denial_id: string;
  status: CaseStatus;
  event_count: number;
  first_event_ts: string;
  last_event_ts: string;
  payer?: string;
  amount_usd?: number;
  reason_code?: string;
  patient_ref?: string;
  last_summary: string;
}

export interface CaseDetail {
  denial_id: string;
  status: CaseStatus;
  events: DenialEvent[];
}

function ensureDir() {
  if (!existsSync(CASE_LOG_DIR)) mkdirSync(CASE_LOG_DIR, { recursive: true });
}

function safeId(denial_id: string): string {
  // Defense against path traversal — only allow word/dot/dash chars.
  return denial_id.replace(/[^A-Za-z0-9._-]/g, "_");
}

function casePath(denial_id: string): string {
  return join(CASE_LOG_DIR, `${safeId(denial_id)}.jsonl`);
}

export function appendEvent(
  ev: Omit<DenialEvent, "ts"> & { ts?: string }
): DenialEvent {
  ensureDir();
  if (!ev.denial_id) throw new Error("denial_id is required");
  if (!ev.type) throw new Error("type is required");
  const stamped: DenialEvent = {
    ts: ev.ts ?? new Date().toISOString(),
    denial_id: ev.denial_id,
    type: ev.type,
    summary: ev.summary ?? "",
    agent_id: ev.agent_id,
    action_id: ev.action_id,
    message_id: ev.message_id,
    metadata: ev.metadata,
  };
  appendFileSync(casePath(ev.denial_id), JSON.stringify(stamped) + "\n", "utf-8");
  return stamped;
}

function readEventsForFile(filename: string): DenialEvent[] {
  const path = join(CASE_LOG_DIR, filename);
  let raw: string;
  try {
    raw = readFileSync(path, "utf-8");
  } catch {
    return [];
  }
  const out: DenialEvent[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as DenialEvent);
    } catch {
      // skip malformed lines
    }
  }
  return out;
}

export function readEvents(denial_id: string): DenialEvent[] {
  const filename = `${safeId(denial_id)}.jsonl`;
  return readEventsForFile(filename);
}

export function deriveStatus(events: DenialEvent[]): CaseStatus {
  // Walk events in order — later events override earlier ones, but
  // certain terminal states (won/lost/withdrawn) latch.
  let status: CaseStatus = "discovered";
  for (const e of events) {
    switch (e.type) {
      case "discovered":
        if (status === "discovered") status = "discovered";
        break;
      case "triaged":
        if (status === "discovered") status = "drafting";
        break;
      case "review_draft": status = "awaiting_approval"; break;
      case "review_handoff": status = "drafting"; break;
      case "letter_drafted":
        if (status === "discovered" || status === "drafting") status = "drafting";
        break;
      case "packet_drafted":
        status = "awaiting_approval";
        break;
      case "packet_rejected":
        status = "rejected";
        break;
      case "packet_approved":
        status = "approved";
        break;
      case "packet_sent":
        status = "sent";
        break;
      case "payer_response_received":
        if (status === "sent" || status === "awaiting_payer") {
          status = "awaiting_payer";
        }
        break;
      case "appeal_outcome": {
        const outcome = String(e.metadata?.outcome ?? "").toLowerCase();
        if (outcome === "won") status = "won";
        else if (outcome === "lost") status = "lost";
        else if (outcome === "withdrawn") status = "withdrawn";
        break;
      }
      // kb_doc_attached / note do not change status
    }
  }
  return status;
}

function buildSummary(events: DenialEvent[]): CaseSummary | null {
  if (events.length === 0) return null;
  const first = events[0];
  const last = events[events.length - 1];
  // Pull the most-recent denial fields from any event metadata that
  // carries them — agents may include payer/amount/reason on first
  // discovery and again on packet drafted.
  let payer: string | undefined;
  let amount_usd: number | undefined;
  let reason_code: string | undefined;
  let patient_ref: string | undefined;
  for (const e of events) {
    const m = e.metadata ?? {};
    if (typeof m.payer === "string") payer = m.payer;
    if (typeof m.amount_usd === "number") amount_usd = m.amount_usd;
    if (typeof m.reason_code === "string") reason_code = m.reason_code;
    if (typeof m.patient_ref === "string") patient_ref = m.patient_ref;
  }
  return {
    denial_id: first.denial_id,
    status: deriveStatus(events),
    event_count: events.length,
    first_event_ts: first.ts,
    last_event_ts: last.ts,
    payer,
    amount_usd,
    reason_code,
    patient_ref,
    last_summary: last.summary,
  };
}

export function listCases(): CaseSummary[] {
  ensureDir();
  const out: CaseSummary[] = [];
  for (const f of readdirSync(CASE_LOG_DIR)) {
    if (!f.endsWith(".jsonl")) continue;
    const events = readEventsForFile(f);
    const summary = buildSummary(events);
    if (summary) out.push(summary);
  }
  // Most recent activity first.
  out.sort((a, b) => b.last_event_ts.localeCompare(a.last_event_ts));
  return out;
}

export function getCase(denial_id: string): CaseDetail | null {
  const events = readEvents(denial_id);
  if (events.length === 0) return null;
  return {
    denial_id,
    status: deriveStatus(events),
    events,
  };
}

// --- Action ↔ denial index ---------------------------------------------------
// Used by the action-bus listener to map an approved/rejected action_id
// back to its denial_id so the right case file gets the event.

interface ActionIndex {
  [action_id: string]: {
    denial_id: string;
    summary?: string;
    payer?: string;
    amount_usd?: number;
    reason_code?: string;
  };
}

function loadActionIndex(): ActionIndex {
  ensureDir();
  if (!existsSync(ACTION_INDEX_PATH)) return {};
  try {
    return JSON.parse(readFileSync(ACTION_INDEX_PATH, "utf-8")) as ActionIndex;
  } catch {
    return {};
  }
}

function saveActionIndex(idx: ActionIndex) {
  ensureDir();
  writeFileSync(ACTION_INDEX_PATH, JSON.stringify(idx, null, 2), "utf-8");
}

export function linkActionToDenial(
  action_id: string,
  denial_id: string,
  meta?: { summary?: string; payer?: string; amount_usd?: number; reason_code?: string }
) {
  const idx = loadActionIndex();
  idx[action_id] = { denial_id, ...(meta ?? {}) };
  saveActionIndex(idx);
}

export function getDenialForAction(
  action_id: string
): ActionIndex[string] | null {
  const idx = loadActionIndex();
  return idx[action_id] ?? null;
}
