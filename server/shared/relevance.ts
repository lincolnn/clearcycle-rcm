/**
 * Single relevance scorer used to filter every context source
 * (canon, memory, history) before it lands in an agent's prompt.
 *
 * Two modes share this file:
 *   - Synchronous keyword path (`score`, `rankDocs`) — pure, no I/O.
 *     Used as a fallback and for unit-testable scoring.
 *   - Async semantic path (`rankDocsAsync`) — embedding-based via
 *     Voyage when VOYAGE_API_KEY is set, hybrid with keyword for
 *     tie-breaking. Falls through to keyword when embeddings are
 *     unavailable, so callers don't need to branch.
 */
import {
  embedBatch,
  cosineSimilarity,
  voyageEnabled,
} from "./embeddings/index.ts";

export interface ScoreableDoc {
  title?: string;
  body: string;
  tags?: string[];
  /** ISO timestamp. Recency boost applies if present. */
  updated_at?: string;
}

export interface ScoreOptions {
  /**
   * Half-life in days for recency decay. Default 30: a doc updated
   * 30 days ago contributes ~50% of its base score from recency.
   */
  recencyHalfLifeDays?: number;
  /** Multiplier for matches in the title vs. body. Default 3. */
  titleWeight?: number;
  /** Multiplier for matches in tags. Default 2. */
  tagWeight?: number;
}

const DEFAULTS: Required<ScoreOptions> = {
  recencyHalfLifeDays: 30,
  titleWeight: 3,
  tagWeight: 2,
};

/** Normalize and tokenize. Drops punctuation and very short tokens. */
function tokenize(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

/** Count how many query tokens appear at least once in the haystack. */
function overlapCount(queryTokens: string[], haystack: string): number {
  if (queryTokens.length === 0 || haystack.length === 0) return 0;
  const hay = haystack.toLowerCase();
  let hits = 0;
  for (const t of queryTokens) {
    if (hay.includes(t)) hits += 1;
  }
  return hits;
}

function recencyBoost(updated_at: string | undefined, halfLifeDays: number): number {
  if (!updated_at) return 1;
  const t = Date.parse(updated_at);
  if (Number.isNaN(t)) return 1;
  const ageDays = (Date.now() - t) / (1000 * 60 * 60 * 24);
  if (ageDays <= 0) return 1;
  // Exponential decay: 0.5 ** (age / halfLife). Floor at 0.25 so old
  // docs aren't entirely starved when the query genuinely matches them.
  const decayed = Math.pow(0.5, ageDays / halfLifeDays);
  return Math.max(decayed, 0.25);
}

/**
 * Score a doc against a query. Higher = more relevant. Zero means no
 * lexical overlap at all — caller should treat zero as "drop unless
 * doc is on the always-include list."
 */
export function score(
  query: string,
  doc: ScoreableDoc,
  opts: ScoreOptions = {}
): number {
  const cfg = { ...DEFAULTS, ...opts };
  const qTokens = tokenize(query);
  if (qTokens.length === 0) return 0;

  const titleHits = doc.title ? overlapCount(qTokens, doc.title) : 0;
  const bodyHits = overlapCount(qTokens, doc.body);
  const tagHits = doc.tags ? overlapCount(qTokens, doc.tags.join(" ")) : 0;

  const lexical =
    titleHits * cfg.titleWeight +
    bodyHits +
    tagHits * cfg.tagWeight;

  if (lexical === 0) return 0;

  return lexical * recencyBoost(doc.updated_at, cfg.recencyHalfLifeDays);
}

/**
 * Convenience: score a list of docs and return them sorted descending,
 * dropping zero-score entries. Caller decides top-K and always-include.
 */
export function rankDocs<T extends ScoreableDoc>(
  query: string,
  docs: T[],
  opts: ScoreOptions = {}
): Array<{ doc: T; score: number }> {
  const ranked = docs
    .map((doc) => ({ doc, score: score(query, doc, opts) }))
    .filter((r) => r.score > 0);
  ranked.sort((a, b) => b.score - a.score);
  return ranked;
}

// ---------- Semantic (embedding-based) scoring ----------

export interface SemanticOptions extends ScoreOptions {
  /**
   * How much to weight semantic similarity vs keyword overlap when
   * blending scores. 0 = keyword only, 1 = embedding only. Default
   * 0.7 — semantic dominates but keyword still helps disambiguate
   * exact-term matches that embeddings can wash out.
   */
  semanticWeight?: number;
  /**
   * Drop docs below this cosine similarity to the query. Default 0
   * (keep everything that has any positive blended score). Raise to
   * filter out semantically irrelevant docs even if they have a
   * keyword match.
   */
  minSimilarity?: number;
}

/**
 * Build the text we feed into the embedder for a given doc. We
 * concatenate title + tags + body with separators so the embedding
 * captures all signal in one vector.
 */
function docEmbedText(doc: ScoreableDoc): string {
  const parts: string[] = [];
  if (doc.title) parts.push(doc.title);
  if (doc.tags && doc.tags.length > 0) parts.push(doc.tags.join(" "));
  parts.push(doc.body);
  return parts.join(" \n ");
}

/**
 * Async ranker. When embeddings are available, blends cosine
 * similarity with keyword score and recency. Falls back to the
 * keyword `rankDocs` whenever embeddings can't be computed (no API
 * key, network error, malformed response) — so callers can switch to
 * this without any conditional plumbing.
 */
export async function rankDocsAsync<T extends ScoreableDoc>(
  query: string,
  docs: T[],
  opts: SemanticOptions = {}
): Promise<Array<{ doc: T; score: number; similarity?: number }>> {
  if (!voyageEnabled() || docs.length === 0 || !query.trim()) {
    return rankDocs(query, docs, opts).map((r) => ({ ...r }));
  }

  const cfg = {
    semanticWeight: 0.7,
    minSimilarity: 0,
    ...opts,
  };

  // Embed the query and every doc. embedBatch hits the disk cache
  // first, so doc embeddings only compute once per content hash.
  const queryEmb = await embedBatch([query]);
  if (!queryEmb || !queryEmb[0]) {
    return rankDocs(query, docs, opts).map((r) => ({ ...r }));
  }
  const docTexts = docs.map(docEmbedText);
  const docEmbs = await embedBatch(docTexts);
  if (!docEmbs) {
    return rankDocs(query, docs, opts).map((r) => ({ ...r }));
  }

  const ranked = docs
    .map((doc, i) => {
      const similarity = cosineSimilarity(queryEmb[0], docEmbs[i]);
      const keyword = score(query, doc, opts);
      // Normalize keyword to roughly 0..1 by capping at a reasonable
      // upper bound (3 title hits with default weights = 9). Above
      // that, treat as saturated.
      const keywordNorm = Math.min(keyword / 9, 1);
      const blended =
        cfg.semanticWeight * similarity +
        (1 - cfg.semanticWeight) * keywordNorm;
      const recency = recencyBoost(
        doc.updated_at,
        opts.recencyHalfLifeDays ?? 30
      );
      return {
        doc,
        score: blended * recency,
        similarity,
      };
    })
    .filter((r) => r.similarity >= cfg.minSimilarity && r.score > 0);

  ranked.sort((a, b) => b.score - a.score);
  return ranked;
}
