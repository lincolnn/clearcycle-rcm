/**
 * Shared agent memory.
 *
 * Every agent reads from one pool. An entry's `scope` decides who can
 * recall it:
 *   - "shared"           — readable by every agent
 *   - "<agent_id>"       — readable only by that agent
 *
 * New writes default to "shared" unless the caller pins a scope.
 *
 * Migration: on first load, if this dir is empty but Jennie's old
 * private memory has entries, they are copied here with scope:"jennie"
 * so Jennie's recall is unchanged. The original files stay where they
 * are until a future cleanup.
 */
import { isFileId } from "../fileId.ts";
import {
  readFileSync,
  readdirSync,
  writeFileSync,
  existsSync,
  mkdirSync,
} from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ENTRIES_DIR = join(__dirname, "entries");

// Path to Jennie's pre-existing per-agent memory. Used only for the
// one-time migration; reads do not fall back here.
const JENNIE_LEGACY_DIR = join(
  __dirname,
  "..",
  "..",
  "jennie",
  "memory",
  "entries"
);

export type MemoryKind =
  | "decision"
  | "thread"
  | "fact"
  | "person"
  | "commitment"
  | "observation";

/** "shared" or an agent id (e.g. "jennie", "cfo", "medical-biller"). */
export type MemoryScope = string;

export interface MemoryEntry {
  id: string;
  kind: MemoryKind;
  title: string;
  body: string;
  tags: string[];
  related_agents: string[];
  /** Who can recall this entry. "shared" = everyone. */
  scope: MemoryScope;
  created_at: string;
  updated_at: string;
  /**
   * How many times consolidate has merged this entry's lineage.
   * Bumped each time approveMemoryProposal merges; the surviving
   * entry inherits max(parents) + 1. Used by the promotion detector
   * as a "this pattern keeps recurring" signal.
   */
  merge_count?: number;
  /**
   * Decorated by retrievals.applyToEntries — never persisted to disk.
   * How many times this entry has been pulled into an agent's context
   * block. Source of truth is the retrievals log; this field is a
   * runtime view only.
   */
  retrievals_total?: number;
  /**
   * Decorated by retrievals.applyToEntries — never persisted to disk.
   * Most recent retrieval ISO timestamp.
   */
  last_retrieved_at?: string;
}

function ensureDir() {
  if (!existsSync(ENTRIES_DIR)) {
    mkdirSync(ENTRIES_DIR, { recursive: true });
  }
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
}

function generateId(title: string): string {
  const slug = slugify(title) || "entry";
  const ts = Date.now().toString(36);
  return `${slug}-${ts}`;
}

/**
 * Idempotent migration: copy Jennie's legacy entries into the shared
 * pool, stamping scope:"jennie". Runs only when ENTRIES_DIR is empty
 * AND the legacy dir has files. Safe to call on every load — bails
 * fast if there's nothing to do.
 */
let migrationAttempted = false;
function migrateLegacyJennieEntriesIfNeeded() {
  if (migrationAttempted) return;
  migrationAttempted = true;

  ensureDir();
  const existing = readdirSync(ENTRIES_DIR).filter((f) => f.endsWith(".json"));
  if (existing.length > 0) return;

  if (!existsSync(JENNIE_LEGACY_DIR)) return;
  let legacyFiles: string[];
  try {
    legacyFiles = readdirSync(JENNIE_LEGACY_DIR).filter((f) =>
      f.endsWith(".json")
    );
  } catch {
    return;
  }
  if (legacyFiles.length === 0) return;

  for (const f of legacyFiles) {
    try {
      const raw = readFileSync(join(JENNIE_LEGACY_DIR, f), "utf-8");
      const parsed = JSON.parse(raw) as Partial<MemoryEntry>;
      if (!isFileId(parsed.id) || !parsed.title || !parsed.body || !parsed.kind) continue;
      const stamped: MemoryEntry = {
        id: parsed.id,
        kind: parsed.kind as MemoryKind,
        title: parsed.title,
        body: parsed.body,
        tags: parsed.tags ?? [],
        related_agents: parsed.related_agents ?? [],
        scope: "jennie",
        created_at: parsed.created_at ?? new Date().toISOString(),
        updated_at: parsed.updated_at ?? new Date().toISOString(),
      };
      writeFileSync(
        join(ENTRIES_DIR, `${stamped.id}.json`),
        JSON.stringify(stamped, null, 2)
      );
    } catch {
      // skip bad files; migration is best-effort
    }
  }
}

export function writeEntry(input: {
  kind: MemoryKind;
  title: string;
  body: string;
  tags?: string[];
  related_agents?: string[];
  scope?: MemoryScope;
  id?: string;
  /** Optional explicit merge_count (used by approveMemoryProposal). */
  merge_count?: number;
}, writingAgent?: string): MemoryEntry {
  ensureDir();
  const now = new Date().toISOString();
  const id = input.id || generateId(input.title);
  if (!isFileId(id)) throw new Error("Invalid memory entry id");
  const filePath = join(ENTRIES_DIR, `${id}.json`);

  let created_at = now;
  let prevScope: MemoryScope | undefined;
  let prevMergeCount: number | undefined;
  if (existsSync(filePath)) {
    try {
      const existing: MemoryEntry = JSON.parse(readFileSync(filePath, "utf-8"));
      created_at = existing.created_at;
      prevScope = existing.scope ?? "shared";
      prevMergeCount = existing.merge_count;
    } catch {
      // treat as new
    }
  }

  if (writingAgent && existsSync(filePath) && prevScope !== "shared" && prevScope !== writingAgent) {
    throw new Error("Memory entry is outside this agent’s scope");
  }

  const entry: MemoryEntry = {
    id,
    kind: input.kind,
    title: input.title,
    body: input.body,
    tags: input.tags || [],
    related_agents: input.related_agents || [],
    scope: input.scope ?? prevScope ?? "shared",
    created_at,
    updated_at: now,
    merge_count: input.merge_count ?? prevMergeCount ?? 0,
  };

  writeFileSync(filePath, JSON.stringify(entry, null, 2));
  return entry;
}

/**
 * Load every entry on disk. Triggers the one-time legacy migration on
 * first call. Caller is responsible for filtering by scope.
 */
export function loadAll(): MemoryEntry[] {
  ensureDir();
  migrateLegacyJennieEntriesIfNeeded();

  let files: string[];
  try {
    files = readdirSync(ENTRIES_DIR).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }

  const entries: MemoryEntry[] = [];
  for (const f of files) {
    try {
      const raw = readFileSync(join(ENTRIES_DIR, f), "utf-8");
      const parsed = JSON.parse(raw) as MemoryEntry;
      // Backstop: any entry missing scope is treated as shared. Keeps
      // hand-edited or imported files from disappearing silently.
      if (!parsed.scope) parsed.scope = "shared";
      entries.push(parsed);
    } catch {
      // skip malformed
    }
  }
  entries.sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
  return entries;
}

/**
 * Filter entries to those a given agent is allowed to recall.
 * Pass scope_for: "founder" or omit it to bypass scoping (admin views).
 */
export function visibleTo(agent_id: string, all: MemoryEntry[]): MemoryEntry[] {
  return all.filter((e) => e.scope === "shared" || e.scope === agent_id);
}

export function search(input: {
  query?: string;
  kind?: MemoryKind;
  /** If set, restrict to entries this agent can see (shared + own). */
  scope_for?: string;
  /** Match only entries that list this agent in related_agents. */
  agent?: string;
  limit?: number;
}): MemoryEntry[] {
  const all = input.scope_for
    ? visibleTo(input.scope_for, loadAll())
    : loadAll();
  const tokens = (input.query || "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  let results = all.filter((e) => {
    if (input.kind && e.kind !== input.kind) return false;
    if (input.agent && !e.related_agents.includes(input.agent)) return false;
    if (tokens.length === 0) return true;
    const hay = `${e.title} ${e.body} ${e.tags.join(" ")}`.toLowerCase();
    return tokens.some((t) => hay.includes(t));
  });

  const limit = input.limit ?? 10;
  if (results.length > limit) results = results.slice(0, limit);
  return results;
}

/**
 * Coarse token estimator: 1 token ≈ 4 chars of English. Good enough
 * for budgeting; the actual tokenizer would add a hard dependency we
 * don't otherwise need.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Render an arbitrary list of memory entries into the standard
 * "## Your Memory" block. Caller picks which entries; this just
 * formats them. Returns undefined when the list is empty so the
 * caller can omit the block entirely.
 *
 * `header_hint` lets the caller indicate why these specific entries
 * were chosen — "5 most recent", "top 10 by relevance", etc.
 *
 * `max_tokens` caps the rendered block. When set, entries are taken
 * greedily from the front of the list; once adding the next entry
 * would exceed the budget, the block is truncated and a "(N more
 * elided to fit budget)" footer is added.
 */
export function renderMemoryBlock(
  entries: MemoryEntry[],
  header_hint: string = "5 most recent entries",
  max_tokens?: number
): string | undefined {
  if (entries.length === 0) return undefined;

  const lineFor = (e: MemoryEntry) => {
    const agents =
      e.related_agents.length > 0 ? ` [${e.related_agents.join(", ")}]` : "";
    const scopeTag = e.scope === "shared" ? "" : ` <${e.scope}-private>`;
    const summary = e.body.length > 180 ? e.body.slice(0, 180) + "…" : e.body;
    return `- (${e.kind}) ${e.title}${agents}${scopeTag}\n  ${summary}`;
  };

  const HEADER = `## Your Memory (${header_hint})
You wrote these in prior conversations. Use them to maintain continuity.
Call the recall tool for older entries or structured search.

`;

  if (max_tokens === undefined) {
    return HEADER + entries.map(lineFor).join("\n");
  }

  const headerTokens = estimateTokens(HEADER);
  let used = headerTokens;
  const picked: string[] = [];
  let elided = 0;
  for (const e of entries) {
    const line = lineFor(e);
    const cost = estimateTokens(line) + 1; // newline
    if (used + cost > max_tokens) {
      elided = entries.length - picked.length;
      break;
    }
    picked.push(line);
    used += cost;
  }

  if (picked.length === 0) {
    // Budget too small to fit even one entry — omit the block.
    return undefined;
  }
  const footer =
    elided > 0
      ? `\n\n_(${elided} more entries elided to fit ${max_tokens}-token budget — use recall for the rest.)_`
      : "";
  return HEADER + picked.join("\n") + footer;
}

/**
 * Compose a "## Your Memory" block with the 5 most recent entries
 * this agent can see. Used by the builder's fallback path when the
 * relevance filter finds no query matches.
 */
export function buildMemoryBlock(agent_id: string): string | undefined {
  const visible = visibleTo(agent_id, loadAll());
  return renderMemoryBlock(visible.slice(0, 5));
}

/** Test-only: reset the migration latch. Not exported through the shim. */
export function __resetMigrationLatchForTests() {
  migrationAttempted = false;
}

/** For tooling/UI that needs to know where entries live. */
export function entriesDir(): string {
  return ENTRIES_DIR;
}
