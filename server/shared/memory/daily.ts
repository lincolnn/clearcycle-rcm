import { isFileId } from "../fileId.ts";
/**
 * Daily rollup notes — the OpenClaw "running log" pattern.
 *
 * Each (agent, date) gets a single memory entry with kind:"thread"
 * and id daily-<agent>-<YYYY-MM-DD>. Agents append timestamped lines
 * to it throughout the day. The entry sits in the regular pool, so
 * recall, embeddings, and consolidate.ts all see it for free.
 *
 * Why a separate module instead of just calling writeEntry directly:
 *
 *   - Deterministic id keeps the upsert atomic (no racey duplicate
 *     entries when two tools fire on the same day).
 *   - Append semantics are different from overwrite — the daily body
 *     accumulates, never replaces.
 *   - Promotion detector benefits: a day's worth of decisions all
 *     hanging off one entry creates the recurring-pattern signal that
 *     consolidate's promotion pass needs.
 */
import { readFileSync, existsSync } from "fs";
import { join } from "path";
import {
  writeEntry,
  entriesDir,
  type MemoryEntry,
  type MemoryScope,
} from "./index.ts";

/** YYYY-MM-DD in UTC. Stable across server timezones. */
function toIsoDate(d: Date = new Date()): string {
  return d.toISOString().slice(0, 10);
}

/** Deterministic id for the (agent, date) rollup. */
export function dailyEntryId(agent_id: string, date: string): string {
  const id = `daily-${agent_id}-${date}`;
  if (!isFileId(id)) throw new Error("Invalid daily note id");
  return id;
}

/**
 * Append a line to today's (or any specific date's) rollup for an
 * agent. Creates the entry on first call, appends on every subsequent
 * call. Each line is timestamped with the call wall-clock time so the
 * rollup reads as a chronological log.
 *
 * Returns the updated entry. Caller should not mutate it.
 */
export function appendDailyNote(input: {
  agent_id: string;
  text: string;
  /** Optional override (for backfill / tests). Defaults to today UTC. */
  date?: string;
  /** Defaults to the agent's own scope so daily rollups stay private. */
  scope?: MemoryScope;
  /** Tags merged with the standard ["daily-rollup"] tag. */
  extra_tags?: string[];
  /** Optional related_agents — useful when the rollup mentions cross-agent work. */
  related_agents?: string[];
}): MemoryEntry {
  const date = input.date ?? toIsoDate();
  const id = dailyEntryId(input.agent_id, date);
  const filePath = join(entriesDir(), `${id}.json`);

  const stamp = new Date().toISOString().slice(11, 19); // HH:MM:SS
  const newLine = `- ${stamp}  ${input.text.trim()}`;

  let body = newLine;
  let prevTags: string[] = [];
  let prevRelated: string[] = [];
  if (existsSync(filePath)) {
    try {
      const existing: MemoryEntry = JSON.parse(readFileSync(filePath, "utf-8"));
      body = `${existing.body.trim()}\n${newLine}`;
      prevTags = existing.tags ?? [];
      prevRelated = existing.related_agents ?? [];
    } catch {
      // corrupt file — start fresh; the new write replaces it
    }
  }

  const tags = Array.from(
    new Set(["daily-rollup", ...prevTags, ...(input.extra_tags ?? [])])
  );
  const related = Array.from(
    new Set([...prevRelated, ...(input.related_agents ?? [])])
  );

  return writeEntry({
    id,
    kind: "thread",
    title: `Daily rollup ${date} (${input.agent_id})`,
    body,
    tags,
    related_agents: related,
    scope: input.scope ?? input.agent_id,
  });
}

/** Fetch the rollup for a specific (agent, date), or undefined. */
export function getDailyNote(
  agent_id: string,
  date?: string
): MemoryEntry | undefined {
  const d = date ?? toIsoDate();
  const filePath = join(entriesDir(), `${dailyEntryId(agent_id, d)}.json`);
  if (!existsSync(filePath)) return undefined;
  try {
    return JSON.parse(readFileSync(filePath, "utf-8")) as MemoryEntry;
  } catch {
    return undefined;
  }
}
