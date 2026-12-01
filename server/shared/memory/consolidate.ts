/**
 * Memory consolidation job.
 *
 * Walks the shared memory pool, finds pairs with cosine similarity
 * above a threshold, asks Claude to merge each pair into a single
 * canonical entry, and lands the result as a pending proposal.
 *
 * Run via `npm run consolidate-memory` (CLI) or wire to the scheduler.
 * Use --dry-run to see what *would* be merged without calling Claude.
 *
 * Cost shape:
 *   - Embedding pass is free if entries are already cached. First run
 *     embeds every entry (one Voyage call, batched, ~$0.0001 / entry).
 *   - O(N²) similarity scan is in-process (cheap dot products).
 *   - Each merge proposal is one Sonnet call (~1.5K in / 500 out, ~$0.012).
 *
 * Hard requirement: VOYAGE_API_KEY must be set. Keyword-based dup
 * detection is too noisy for this use case — we'd rather skip than
 * propose bad merges.
 */
import Anthropic from "@anthropic-ai/sdk";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { loadAll as loadAllMemory, type MemoryEntry } from "./index.ts";
import {
  embedBatch,
  cosineSimilarity,
  voyageEnabled,
} from "../embeddings/index.ts";
import {
  createMemoryProposal,
  hasOverlappingPending,
} from "./proposals/index.ts";
import { getAgent } from "../delegation/registry.ts";
import type { SkillShape } from "../skills/proposals/index.ts";
import { applyToEntries as applyRetrievalsToEntries } from "./retrievals.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const MERGE_MODEL = "claude-sonnet-4-20250514";
const MERGE_MAX_TOKENS = 1024;
const PROMOTE_MODEL = "claude-sonnet-4-20250514";
const PROMOTE_MAX_TOKENS = 1500;

/** Default similarity threshold above which two entries are merge candidates. */
export const DEFAULT_SIMILARITY_THRESHOLD = 0.88;

/** Minimum days between an entry's creation and promotion eligibility (imperative + frequent-use triggers). */
export const PROMOTION_AGE_DAYS = 14;
/** merge_count threshold for the recurring-pattern promotion trigger. */
export const PROMOTION_MERGE_COUNT_MIN = 2;
/** Retrieval-count threshold for the frequent-use promotion trigger. */
export const PROMOTION_RETRIEVALS_MIN = 5;
/** Imperative framing detector — matches procedural rule language. */
const IMPERATIVE_REGEX =
  /\b(always|never|must|should|prefer\b.*\bover|when\b.*\bthen|use\b.*\bwhen|use\b.*\bfor|do not|don'?t)\b/i;

/**
 * Pluggable merger — given two entries, return what the merged
 * version should look like. Tests inject a deterministic stub;
 * production uses Claude.
 */
export type MergeFn = (
  a: MemoryEntry,
  b: MemoryEntry
) =>
  | Promise<{
      kind: MemoryEntry["kind"];
      title: string;
      body: string;
      tags: string[];
      related_agents: string[];
      scope: string;
    }>
  | Promise<{ error: string }>;

let _client: Anthropic | null = null;
function getClient(): Anthropic {
  if (!_client) {
    _client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  }
  return _client;
}

/** Build the input we feed to the embedder for a memory entry. */
function entryEmbedText(e: MemoryEntry): string {
  const tagPart = e.tags.length > 0 ? e.tags.join(" ") : "";
  return [e.title, tagPart, e.body].filter(Boolean).join(" \n ");
}

export const defaultMerger: MergeFn = async (a, b) => {
  const client = getClient();
  const prompt = `Two memory entries appear to be about the same topic. Merge them into a single canonical entry.

Entry A (id: ${a.id}, scope: ${a.scope}, kind: ${a.kind}, updated: ${a.updated_at}):
Title: ${a.title}
Body: ${a.body}
Tags: ${a.tags.join(", ")}
Related agents: ${a.related_agents.join(", ")}

Entry B (id: ${b.id}, scope: ${b.scope}, kind: ${b.kind}, updated: ${b.updated_at}):
Title: ${b.title}
Body: ${b.body}
Tags: ${b.tags.join(", ")}
Related agents: ${b.related_agents.join(", ")}

Return ONLY valid JSON with this exact shape:
{
  "kind": one of "decision" | "thread" | "fact" | "person" | "commitment" | "observation",
  "title": string (under 80 chars),
  "body": string (one concise paragraph; if A and B disagree, prefer the more recently updated one and note the change),
  "tags": string[] (union of A and B tags, deduplicated),
  "related_agents": string[] (union, deduplicated),
  "scope": string (use "shared" if either is shared, else use the more permissive scope)
}

Do NOT include any other text. Output JSON only.`;

  let response;
  try {
    response = await client.messages.create({
      model: MERGE_MODEL,
      max_tokens: MERGE_MAX_TOKENS,
      messages: [{ role: "user", content: prompt }],
    });
  } catch (err) {
    return { error: `Claude API error: ${(err as Error).message}` };
  }

  const text = response.content
    .filter((b) => b.type === "text")
    .map((b) => (b.type === "text" ? b.text : ""))
    .join("");

  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return { error: "No JSON found in merge response" };

  try {
    const parsed = JSON.parse(match[0]) as {
      kind: MemoryEntry["kind"];
      title: string;
      body: string;
      tags: string[];
      related_agents: string[];
      scope: string;
    };
    for (const field of ["kind", "title", "body", "tags", "related_agents", "scope"] as const) {
      if (!(field in parsed)) {
        return { error: `merge response missing field: ${field}` };
      }
    }
    return parsed;
  } catch (err) {
    return { error: `merge JSON parse failed: ${(err as Error).message}` };
  }
};

/**
 * Pluggable promoter — given a memory entry that survived the
 * promotion detector, return a drafted skill (the user-facing fields
 * only; the proposal layer stamps the bookkeeping fields).
 */
export type PromoteFn = (
  e: MemoryEntry,
  target_agent: string
) =>
  | Promise<{
      id: string;
      name: string;
      trigger_keywords: string[];
      instruction: string;
      example_q: string;
      example_a: string;
    }>
  | Promise<{ error: string }>;

export const defaultPromoter: PromoteFn = async (e, target_agent) => {
  const client = getClient();
  const prompt = `A memory entry has proven durable enough to graduate into a reusable skill in agent "${target_agent}"'s skill library. Draft the skill record.

Source memory entry:
  Title: ${e.title}
  Body:  ${e.body}
  Tags:  ${e.tags.join(", ")}
  Kind:  ${e.kind}

Return ONLY valid JSON with this exact shape:
{
  "id": string (kebab-case, ≤60 chars, distinctive — e.g. "founder-prefers-batched-prs"),
  "name": string (human-readable, ≤80 chars),
  "trigger_keywords": string[] (3-10 lowercase words/phrases that should activate this skill),
  "instruction": string (one-paragraph procedural rule the agent will follow when the keywords match — concrete, imperative, ≤500 words),
  "example_q": string (a plausible Founder question this skill answers),
  "example_a": string (the agent's response demonstrating the rule in action — 2-4 sentences)
}

Do NOT include any other text. Output JSON only.`;

  let response;
  try {
    response = await client.messages.create({
      model: PROMOTE_MODEL,
      max_tokens: PROMOTE_MAX_TOKENS,
      messages: [{ role: "user", content: prompt }],
    });
  } catch (err) {
    return { error: `Claude API error: ${(err as Error).message}` };
  }

  const text = response.content
    .filter((b) => b.type === "text")
    .map((b) => (b.type === "text" ? b.text : ""))
    .join("");

  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return { error: "No JSON found in promote response" };

  try {
    const parsed = JSON.parse(match[0]) as {
      id: string;
      name: string;
      trigger_keywords: string[];
      instruction: string;
      example_q: string;
      example_a: string;
    };
    for (const field of [
      "id",
      "name",
      "trigger_keywords",
      "instruction",
      "example_q",
      "example_a",
    ] as const) {
      if (!(field in parsed)) {
        return { error: `promote response missing field: ${field}` };
      }
    }
    return parsed;
  } catch (err) {
    return { error: `promote JSON parse failed: ${(err as Error).message}` };
  }
};

/** Resolve which agent's library a memory entry should promote into. */
function resolveTargetAgent(e: MemoryEntry): string | null {
  // Agent-scoped entries promote into that agent's library.
  if (e.scope !== "shared") {
    return getAgent(e.scope) ? e.scope : null;
  }
  // Shared entries promote into the first valid related_agent.
  for (const a of e.related_agents) {
    if (getAgent(a)) return a;
  }
  return null;
}

export interface PromotionCandidate {
  entry: MemoryEntry;
  target_agent: string;
  trigger: "recurring" | "imperative" | "frequent_use";
}

/**
 * Find entries ripe for promotion. Three triggers, checked in order:
 *
 *   - recurring:    merge_count >= PROMOTION_MERGE_COUNT_MIN
 *                   (consolidation has merged this lineage repeatedly
 *                   — clearly a stable, recurring pattern)
 *   - frequent_use: retrievals_total >= PROMOTION_RETRIEVALS_MIN AND
 *                   age >= PROMOTION_AGE_DAYS (agents keep pulling it
 *                   into context across distinct sessions — graduate)
 *   - imperative:   body matches imperative framing AND age >=
 *                   PROMOTION_AGE_DAYS (stable rule already)
 *
 * Skips entries that are already touched by a pending proposal (so a
 * merged-just-now entry doesn't double-fire merge + promote in one run).
 *
 * IMPORTANT: callers must pass entries already decorated with
 * retrieval data via applyRetrievalsToEntries(); raw entries from
 * loadAll() will never trigger frequent_use because retrievals_total
 * is undefined.
 */
export function findPromotionCandidates(
  entries: MemoryEntry[],
  now: Date = new Date()
): PromotionCandidate[] {
  const out: PromotionCandidate[] = [];
  const ageCutoff = now.getTime() - PROMOTION_AGE_DAYS * 24 * 60 * 60 * 1000;

  for (const e of entries) {
    if (e.kind !== "decision" && e.kind !== "fact") continue;
    if (hasOverlappingPending([e.id])) continue;

    const target = resolveTargetAgent(e);
    if (!target) continue;

    const mergeCount = e.merge_count ?? 0;
    if (mergeCount >= PROMOTION_MERGE_COUNT_MIN) {
      out.push({ entry: e, target_agent: target, trigger: "recurring" });
      continue;
    }

    const created = Date.parse(e.created_at);
    if (Number.isNaN(created) || created > ageCutoff) continue;

    const retrievals = e.retrievals_total ?? 0;
    if (retrievals >= PROMOTION_RETRIEVALS_MIN) {
      out.push({ entry: e, target_agent: target, trigger: "frequent_use" });
      continue;
    }

    if (IMPERATIVE_REGEX.test(e.body)) {
      out.push({ entry: e, target_agent: target, trigger: "imperative" });
    }
  }
  return out;
}

export interface ConsolidateResult {
  pair: [string, string];
  similarity: number;
  action:
    | "would_merge"
    | "would_promote"
    | "proposed"
    | "promoted"
    | "skipped"
    | "error";
  proposal_id?: string;
  reason?: string;
}

/**
 * Find candidate pairs above the similarity threshold. Each entry
 * appears in at most one pair per run — once an entry is paired we
 * skip further pairings for it to keep proposals atomic.
 */
function findCandidatePairs(
  entries: MemoryEntry[],
  embeddings: number[][],
  threshold: number
): Array<{ a: MemoryEntry; b: MemoryEntry; similarity: number }> {
  const pairs: Array<{ a: MemoryEntry; b: MemoryEntry; similarity: number }> = [];
  const taken = new Set<string>();

  // Compute all pair similarities, then sort desc and greedy-pick.
  const candidates: Array<{ ai: number; bi: number; sim: number }> = [];
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      // Don't pair entries with different scopes — we don't auto-merge
      // private entries from different agents (that would leak scope).
      if (entries[i].scope !== entries[j].scope) continue;
      const sim = cosineSimilarity(embeddings[i], embeddings[j]);
      if (sim >= threshold) candidates.push({ ai: i, bi: j, sim });
    }
  }
  candidates.sort((a, b) => b.sim - a.sim);

  for (const c of candidates) {
    const a = entries[c.ai];
    const b = entries[c.bi];
    if (taken.has(a.id) || taken.has(b.id)) continue;
    taken.add(a.id);
    taken.add(b.id);
    pairs.push({ a, b, similarity: c.sim });
  }
  return pairs;
}

export async function consolidateMemory(
  opts: {
    dryRun?: boolean;
    similarityThreshold?: number;
    merger?: MergeFn;
    promoter?: PromoteFn;
    /** Cap how many merge proposals to create in one run. Default 5. */
    maxProposals?: number;
    /** Cap how many promote proposals to create in one run. Default 3. */
    maxPromotions?: number;
    /** Skip the promotion pass entirely (default: run it). */
    skipPromotion?: boolean;
    /**
     * Entries to consider. Defaults to loadAllMemory(). Tests inject a
     * filtered slice so they don't pair against (and leak proposals
     * onto) the real memory pool — the live pool grows over time and
     * its real pairs eventually outrank synthetic test pairs.
     */
    entries?: MemoryEntry[];
  } = {}
): Promise<ConsolidateResult[]> {
  if (!voyageEnabled() && !opts.merger) {
    return [
      {
        pair: ["", ""],
        similarity: 0,
        action: "skipped",
        reason:
          "VOYAGE_API_KEY not set. Memory consolidation requires embeddings — keyword similarity is too noisy. Set the key or pass a stub merger (tests).",
      },
    ];
  }

  const threshold = opts.similarityThreshold ?? DEFAULT_SIMILARITY_THRESHOLD;
  const maxProposals = opts.maxProposals ?? 5;
  const maxPromotions = opts.maxPromotions ?? 3;
  const merger = opts.merger ?? defaultMerger;
  const promoter = opts.promoter ?? defaultPromoter;

  const entries = opts.entries ?? loadAllMemory();
  if (entries.length < 2) {
    return [];
  }

  // Embed all entries. If Voyage is missing AND we got here via test
  // injection, we use a deterministic synthetic embedding from text
  // hashing — the merger stub is what tests really exercise.
  let embeddings: number[][] | null = null;
  if (voyageEnabled()) {
    embeddings = await embedBatch(entries.map(entryEmbedText));
  }
  if (!embeddings) {
    // Test path: synthesize 2-d embeddings from a token-overlap hint
    // so deterministic similarities are possible without network.
    embeddings = entries.map((e) => syntheticEmbed(entryEmbedText(e)));
  }

  const pairs = findCandidatePairs(entries, embeddings, threshold);
  const results: ConsolidateResult[] = [];

  for (const { a, b, similarity } of pairs.slice(0, maxProposals)) {
    if (hasOverlappingPending([a.id, b.id])) {
      results.push({
        pair: [a.id, b.id],
        similarity,
        action: "skipped",
        reason: "another pending proposal already references one of these ids",
      });
      continue;
    }

    if (opts.dryRun) {
      results.push({
        pair: [a.id, b.id],
        similarity,
        action: "would_merge",
        reason: `similarity=${similarity.toFixed(3)}`,
      });
      continue;
    }

    const merged = await merger(a, b);
    if ("error" in merged) {
      results.push({
        pair: [a.id, b.id],
        similarity,
        action: "error",
        reason: merged.error,
      });
      continue;
    }

    const proposal = createMemoryProposal({
      kind: "merge",
      target_entry_ids: [a.id, b.id],
      proposed_entry: merged,
      rationale: `cosine similarity ${similarity.toFixed(3)} between entries about the same topic`,
      evidence: { similarity, notes: `merged ${a.id} + ${b.id}` },
    });
    if ("error" in proposal) {
      results.push({
        pair: [a.id, b.id],
        similarity,
        action: "error",
        reason: proposal.error,
      });
      continue;
    }
    results.push({
      pair: [a.id, b.id],
      similarity,
      action: "proposed",
      proposal_id: proposal.id,
    });
  }

  if (!opts.skipPromotion) {
    // Decorate with retrieval data so the frequent_use trigger can fire.
    const decorated = applyRetrievalsToEntries(entries);
    const promotionResults = await runPromotionPass(
      decorated,
      promoter,
      maxPromotions,
      opts.dryRun ?? false
    );
    results.push(...promotionResults);
  }

  return results;
}

/**
 * Promotion pass. Finds entries ripe for promotion to a skill, calls
 * the promoter to draft the skill body, lands a "promote" proposal.
 * Reuses the existing entries snapshot — fresh merges from this run
 * are still pending (not yet approved), so their parents' merge_count
 * values are unchanged. The pass operates on stable state only.
 */
async function runPromotionPass(
  entries: MemoryEntry[],
  promoter: PromoteFn,
  maxPromotions: number,
  dryRun: boolean
): Promise<ConsolidateResult[]> {
  const candidates = findPromotionCandidates(entries);
  const results: ConsolidateResult[] = [];

  for (const c of candidates.slice(0, maxPromotions)) {
    if (dryRun) {
      results.push({
        pair: [c.entry.id, ""],
        similarity: 0,
        action: "would_promote",
        reason: `trigger=${c.trigger}, target_agent=${c.target_agent}, merge_count=${c.entry.merge_count ?? 0}`,
      });
      continue;
    }

    const drafted = await promoter(c.entry, c.target_agent);
    if ("error" in drafted) {
      results.push({
        pair: [c.entry.id, ""],
        similarity: 0,
        action: "error",
        reason: `promote: ${drafted.error}`,
      });
      continue;
    }

    const skill: SkillShape = {
      id: drafted.id,
      name: drafted.name,
      version: 1,
      status: "active",
      trigger_keywords: drafted.trigger_keywords,
      instruction: drafted.instruction,
      example_q: drafted.example_q,
      example_a: drafted.example_a,
      created_at: new Date().toISOString(),
      created_by: "promoted",
      refined_from: null, // approveMemoryProposal stamps the source entry id
      uses: 0,
      ratings: [],
      avg_rating: null,
      last_used: null,
      last_refined: null,
    };

    const proposal = createMemoryProposal({
      kind: "promote",
      target_entry_ids: [c.entry.id],
      proposed_skill: skill,
      target_agent: c.target_agent,
      rationale: `entry trigger=${c.trigger}; promoting to ${c.target_agent}'s skill library`,
      evidence: {
        merge_count: c.entry.merge_count ?? 0,
        retrievals_total: c.entry.retrievals_total ?? 0,
        trigger: c.trigger,
        notes: `source entry id: ${c.entry.id}`,
      },
    });
    if ("error" in proposal) {
      results.push({
        pair: [c.entry.id, ""],
        similarity: 0,
        action: "error",
        reason: `promote: ${proposal.error}`,
      });
      continue;
    }
    results.push({
      pair: [c.entry.id, ""],
      similarity: 0,
      action: "promoted",
      proposal_id: proposal.id,
      reason: `trigger=${c.trigger}, target_agent=${c.target_agent}`,
    });
  }
  return results;
}

/**
 * Test-only: deterministic 2-d "embedding" from a string. Two strings
 * with similar token sets get similar vectors. Not useful for real
 * retrieval — exists so tests can simulate similarity without network.
 */
function syntheticEmbed(text: string): number[] {
  const tokens = text
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  // Hash each token into a small bucket; vector dim 32.
  const vec = new Array(32).fill(0);
  for (const t of tokens) {
    let h = 0;
    for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) % 32;
    vec[h] += 1;
  }
  return vec;
}

/** Exported for tests so they can produce reproducible vectors. */
export const __testSyntheticEmbed = syntheticEmbed;

const isMain = process.argv[1]?.endsWith("consolidate.ts");
if (isMain) {
  const dotenv = await import("dotenv");
  dotenv.config({ path: join(__dirname, "..", "..", "..", ".env") });

  const dryRun = process.argv.includes("--dry-run");
  const thresholdIdx = process.argv.indexOf("--threshold");
  const threshold =
    thresholdIdx >= 0
      ? parseFloat(process.argv[thresholdIdx + 1])
      : DEFAULT_SIMILARITY_THRESHOLD;

  console.log(
    `Running memory consolidation (dry-run: ${dryRun}, threshold: ${threshold})...`
  );
  const results = await consolidateMemory({
    dryRun,
    similarityThreshold: threshold,
  });
  console.log("\nResults:");
  for (const r of results) {
    const tag = r.proposal_id ? ` → ${r.proposal_id}` : "";
    const isPromote = r.action === "promoted" || r.action === "would_promote";
    const label = isPromote ? `[promote ${r.pair[0]}]` : `[${r.pair[0]} + ${r.pair[1]}] sim=${r.similarity.toFixed(3)}`;
    console.log(
      `  ${label}: ${r.action}${r.reason ? ` — ${r.reason}` : ""}${tag}`
    );
  }
  const merges = results.filter((r) => r.action === "proposed" || r.action === "would_merge").length;
  const promotes = results.filter((r) => r.action === "promoted" || r.action === "would_promote").length;
  console.log(`\nTotal: ${results.length} actions (${merges} merges, ${promotes} promotions)`);
}
