/**
 * Retrieval observability.
 *
 * Every time buildAgentContext picks memory entries to inject into an
 * agent's context block, we append one NDJSON event per entry to
 * entries/.retrievals.log. The log is the source of truth for
 * "which entries actually get used" — the signal that closes the loop
 * on rot detection (zero-retrieval entries become archive candidates)
 * and sharpens promotion (frequently retrieved entries graduate to
 * skills).
 *
 * Design choices:
 *
 *   - Append-only NDJSON. One write per turn. Atomic on POSIX for
 *     small line writes; no locking needed for our single-process
 *     server.
 *   - Never throws. Recording is a side-channel — if it fails we log
 *     to stderr and let the agent's actual response continue.
 *   - aggregate() folds the log on demand. At ~100 retrievals/day,
 *     even a year of history is <50k lines. Acceptable cost for the
 *     audit + consolidate paths that need this. Not called from the
 *     hot path.
 *   - applyToEntries() is opt-in decoration. loadAll() stays pure;
 *     callers that want retrieval data ask for it explicitly.
 *
 * Log shape (NDJSON):
 *   {"ts":"<iso>","agent":"<id>","entry_id":"<id>","source":"<src>","rank":0}
 *
 * Compaction: prune() rewrites the log dropping entries older than N
 * days (default 90). Run periodically. The aggregated summary lives
 * in memory (computed on demand) so we never lose long-term counts —
 * future work can persist the summary if read pressure grows.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "fs";
import { join, dirname } from "path";
import { entriesDir, type MemoryEntry } from "./index.ts";

export type RetrievalSource = "relevance" | "recency-fallback" | "manual";

export interface RetrievalEvent {
  ts: string;
  agent: string;
  entry_id: string;
  source: RetrievalSource;
  rank?: number;
}

export interface RetrievalSummary {
  entry_id: string;
  count: number;
  last_retrieved_at: string;
  by_agent: Record<string, number>;
}

const LOG_FILENAME = ".retrievals.log";
const DEFAULT_PRUNE_DAYS = 90;

/** Resolve the retrievals log path. Lives next to entries/ . */
export function retrievalsLogPath(): string {
  return join(entriesDir(), LOG_FILENAME);
}

function ensureParentDir(path: string) {
  const d = dirname(path);
  if (!existsSync(d)) mkdirSync(d, { recursive: true });
}

/**
 * Append one event per entry. Best-effort: never throws — a logging
 * failure must not break the agent's response path.
 */
export function recordRetrieval(input: {
  agent_id: string;
  entries: MemoryEntry[];
  source: RetrievalSource;
}): void {
  if (input.entries.length === 0) return;
  try {
    const path = retrievalsLogPath();
    ensureParentDir(path);
    const ts = new Date().toISOString();
    const lines = input.entries
      .map((e, rank) =>
        JSON.stringify({
          ts,
          agent: input.agent_id,
          entry_id: e.id,
          source: input.source,
          rank,
        } satisfies RetrievalEvent)
      )
      .join("\n");
    appendFileSync(path, lines + "\n");
  } catch (err) {
    // Never break the caller. Surface to stderr for ops visibility.
    // eslint-disable-next-line no-console
    console.warn(`[retrievals] failed to record: ${(err as Error).message}`);
  }
}

/**
 * Read and fold the log into per-entry summaries.
 *
 * `since` filters events older than the given date — useful for
 * "retrievals in the last 30 days" queries that drive rot detection.
 */
export function aggregate(opts: { since?: Date } = {}): Map<string, RetrievalSummary> {
  const path = retrievalsLogPath();
  const out = new Map<string, RetrievalSummary>();
  if (!existsSync(path)) return out;

  const sinceMs = opts.since ? opts.since.getTime() : 0;
  let raw: string;
  try {
    raw = readFileSync(path, "utf-8");
  } catch {
    return out;
  }

  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let ev: RetrievalEvent;
    try {
      ev = JSON.parse(line) as RetrievalEvent;
    } catch {
      continue; // skip malformed
    }
    if (!ev.entry_id || !ev.ts || !ev.agent) continue;
    if (sinceMs > 0) {
      const evMs = Date.parse(ev.ts);
      if (Number.isNaN(evMs) || evMs < sinceMs) continue;
    }
    const cur = out.get(ev.entry_id);
    if (!cur) {
      out.set(ev.entry_id, {
        entry_id: ev.entry_id,
        count: 1,
        last_retrieved_at: ev.ts,
        by_agent: { [ev.agent]: 1 },
      });
    } else {
      cur.count += 1;
      if (ev.ts > cur.last_retrieved_at) cur.last_retrieved_at = ev.ts;
      cur.by_agent[ev.agent] = (cur.by_agent[ev.agent] ?? 0) + 1;
    }
  }
  return out;
}

/**
 * Decorate entries with retrievals_total + last_retrieved_at from the
 * aggregated log. Returns new objects (does not mutate input).
 *
 * Pass `since` to scope the count to a window.
 */
export function applyToEntries(
  entries: MemoryEntry[],
  opts: { since?: Date } = {}
): MemoryEntry[] {
  const summary = aggregate(opts);
  return entries.map((e) => {
    const s = summary.get(e.id);
    if (!s) return { ...e, retrievals_total: 0 };
    return {
      ...e,
      retrievals_total: s.count,
      last_retrieved_at: s.last_retrieved_at,
    };
  });
}

export interface PruneResult {
  kept: number;
  removed: number;
}

/**
 * Drop log lines older than `olderThanDays` (default 90). Rewrites
 * the file atomically — temp + rename — so a crash mid-prune leaves
 * the original log intact.
 *
 * Pre-aggregate before pruning if you want to keep historical totals
 * — pruning loses raw event detail older than the cutoff.
 */
export function prune(opts: { olderThanDays?: number } = {}): PruneResult {
  const path = retrievalsLogPath();
  if (!existsSync(path)) return { kept: 0, removed: 0 };

  const days = opts.olderThanDays ?? DEFAULT_PRUNE_DAYS;
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  const raw = readFileSync(path, "utf-8");

  const kept: string[] = [];
  let removed = 0;
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let ev: RetrievalEvent;
    try {
      ev = JSON.parse(line) as RetrievalEvent;
    } catch {
      removed++;
      continue;
    }
    const ts = Date.parse(ev.ts);
    if (Number.isNaN(ts) || ts < cutoff) {
      removed++;
      continue;
    }
    kept.push(line);
  }

  const tmp = `${path}.tmp`;
  writeFileSync(tmp, kept.length > 0 ? kept.join("\n") + "\n" : "");
  // Rename is atomic on POSIX
  renameSync(tmp, path);
  return { kept: kept.length, removed };
}

/** Test-only: wipe the log. Not exported via the package shim. */
export function __clearLogForTests(): void {
  const path = retrievalsLogPath();
  if (existsSync(path)) {
    try {
      writeFileSync(path, "");
    } catch {
      // ignore
    }
  }
}
