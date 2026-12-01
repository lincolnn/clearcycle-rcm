/**
 * Memory budget audit. Answers two questions:
 *
 *   1. How much of an agent's prompt is its memory block consuming?
 *   2. Which entries are the heaviest per agent?
 *
 * Run via `npm run audit-memory` (CLI below) or import for tests.
 *
 * Token estimates use estimateTokens (≈1 token / 4 chars). Real
 * tokenizer would tighten the number ~10% but the audit is for
 * relative budgeting — exact counts aren't required.
 */
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import {
  loadAll,
  visibleTo,
  estimateTokens,
  renderMemoryBlock,
  type MemoryEntry,
} from "./index.ts";
import { applyToEntries } from "./retrievals.ts";

/** Default dead-weight window: zero retrievals in the last N days = candidate for archive. */
export const DEFAULT_DEAD_WEIGHT_DAYS = 30;

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export interface MemoryBudgetReport {
  agent_id: string;
  visible_count: number;
  total_chars: number;
  total_tokens: number;
  rendered_tokens_no_cap: number;
  /** Top-N entries by token cost — useful for spotting bloated entries. */
  top_entries: Array<{
    id: string;
    title: string;
    kind: string;
    tokens: number;
    chars: number;
  }>;
  /**
   * Effective entries / tokens *after* applying common rendering caps
   * (5 most recent, 10 by relevance, etc.). The numbers below assume
   * the most-recent-N pattern that buildMemoryBlock uses.
   */
  recency5_tokens: number;
  topk10_tokens: number;
  /**
   * Entries with zero retrievals inside the dead-weight window. Strong
   * candidates for archive/expiry. The window default is 30 days.
   */
  dead_weight: Array<{
    id: string;
    title: string;
    kind: string;
    age_days: number;
    retrievals_total: number;
  }>;
  /** Top-N most retrieved entries — strong candidates for skill promotion. */
  most_retrieved: Array<{
    id: string;
    title: string;
    kind: string;
    retrievals_total: number;
    last_retrieved_at?: string;
  }>;
}

export function auditMemoryBudget(
  agent_id: string,
  opts: { topN?: number; deadWeightDays?: number } = {}
): MemoryBudgetReport {
  const topN = opts.topN ?? 5;
  const deadWeightDays = opts.deadWeightDays ?? DEFAULT_DEAD_WEIGHT_DAYS;
  const visibleRaw = visibleTo(agent_id, loadAll());

  // Decorate with retrieval data scoped to the dead-weight window so
  // counts reflect "recent" use, not all-time.
  const since = new Date(Date.now() - deadWeightDays * 24 * 60 * 60 * 1000);
  const visible = applyToEntries(visibleRaw, { since });

  let totalChars = 0;
  const perEntry: Array<{ entry: MemoryEntry; tokens: number; chars: number }> = [];
  for (const e of visible) {
    const chars = e.title.length + e.body.length + e.tags.join(" ").length;
    totalChars += chars;
    perEntry.push({ entry: e, tokens: estimateTokens(e.title + " " + e.body), chars });
  }

  perEntry.sort((a, b) => b.tokens - a.tokens);

  const renderedNoCap = renderMemoryBlock(visible, `${visible.length} entries`) ?? "";
  const recency5 = renderMemoryBlock(visible.slice(0, 5)) ?? "";
  const topk10 = renderMemoryBlock(visible.slice(0, 10), "top 10 by relevance") ?? "";

  // Dead-weight: zero retrievals in the window AND old enough that we
  // had a real chance to retrieve them. Ignore brand-new entries.
  const nowMs = Date.now();
  const dead_weight = visible
    .filter((e) => {
      const ageDays = Math.floor((nowMs - Date.parse(e.created_at)) / (24 * 60 * 60 * 1000));
      return (e.retrievals_total ?? 0) === 0 && ageDays >= deadWeightDays;
    })
    .map((e) => ({
      id: e.id,
      title: e.title,
      kind: e.kind,
      age_days: Math.floor((nowMs - Date.parse(e.created_at)) / (24 * 60 * 60 * 1000)),
      retrievals_total: e.retrievals_total ?? 0,
    }));

  // Most retrieved: top-N by retrievals_total, only those actually used.
  const most_retrieved = [...visible]
    .filter((e) => (e.retrievals_total ?? 0) > 0)
    .sort((a, b) => (b.retrievals_total ?? 0) - (a.retrievals_total ?? 0))
    .slice(0, topN)
    .map((e) => ({
      id: e.id,
      title: e.title,
      kind: e.kind,
      retrievals_total: e.retrievals_total ?? 0,
      last_retrieved_at: e.last_retrieved_at,
    }));

  return {
    agent_id,
    visible_count: visible.length,
    total_chars: totalChars,
    total_tokens: estimateTokens(visible.map((e) => e.title + " " + e.body).join(" ")),
    rendered_tokens_no_cap: estimateTokens(renderedNoCap),
    top_entries: perEntry.slice(0, topN).map(({ entry, tokens, chars }) => ({
      id: entry.id,
      title: entry.title,
      kind: entry.kind,
      tokens,
      chars,
    })),
    recency5_tokens: estimateTokens(recency5),
    topk10_tokens: estimateTokens(topk10),
    dead_weight,
    most_retrieved,
  };
}

const isMain = process.argv[1]?.endsWith("audit.ts");
if (isMain) {
  const dotenv = await import("dotenv");
  dotenv.config({ path: join(__dirname, "..", "..", "..", ".env") });

  const agents = ["jennie", "cfo", "sales-manager", "medical-biller"];
  console.log("Memory budget audit\n===================\n");
  for (const a of agents) {
    const r = auditMemoryBudget(a);
    console.log(`${a.padEnd(16)}  visible=${r.visible_count.toString().padStart(3)}  totalTok=${r.total_tokens.toString().padStart(6)}  renderTok=${r.rendered_tokens_no_cap.toString().padStart(5)}  recency5=${r.recency5_tokens.toString().padStart(4)}  topk10=${r.topk10_tokens.toString().padStart(4)}`);
    if (r.top_entries.length > 0) {
      console.log(`  heaviest:`);
      for (const t of r.top_entries.slice(0, 3)) {
        console.log(`    ${t.tokens.toString().padStart(5)}t  (${t.kind})  ${t.title}`);
      }
    }
    if (r.most_retrieved.length > 0) {
      console.log(`  most retrieved (last 30d):`);
      for (const t of r.most_retrieved.slice(0, 3)) {
        console.log(`    ${t.retrievals_total.toString().padStart(5)}x  (${t.kind})  ${t.title}`);
      }
    }
    if (r.dead_weight.length > 0) {
      console.log(`  dead weight (0 retrievals in 30d):`);
      for (const t of r.dead_weight.slice(0, 3)) {
        console.log(`    ${t.age_days.toString().padStart(4)}d  (${t.kind})  ${t.title}`);
      }
    }
    console.log("");
  }
}
