/**
 * Anthropic model pricing in USD per 1M tokens.
 * Update when prices change. Errors here overcount cost; not safety-critical.
 */

interface Price {
  input_per_mtok: number;
  output_per_mtok: number;
}

const PRICES: Record<string, Price> = {
  "claude-sonnet-4-20250514": { input_per_mtok: 3, output_per_mtok: 15 },
  "claude-opus-4-20250514": { input_per_mtok: 15, output_per_mtok: 75 },
  "claude-haiku-4-20250514": { input_per_mtok: 1, output_per_mtok: 5 },
};

const FALLBACK_PRICE: Price = { input_per_mtok: 3, output_per_mtok: 15 };

export interface CacheTokens {
  /** Tokens written to the cache on a miss. Billed at 1.25× input rate. */
  cache_creation?: number;
  /** Tokens read from the cache on a hit. Billed at 0.10× input rate. */
  cache_read?: number;
}

const CACHE_WRITE_MULT = 1.25;
const CACHE_READ_MULT = 0.1;

export function priceUsd(
  model: string,
  tokens_in: number,
  tokens_out: number,
  cache?: CacheTokens
): number {
  const p = PRICES[model] ?? FALLBACK_PRICE;
  let cost =
    (tokens_in / 1_000_000) * p.input_per_mtok +
    (tokens_out / 1_000_000) * p.output_per_mtok;
  if (cache?.cache_creation) {
    cost +=
      (cache.cache_creation / 1_000_000) * p.input_per_mtok * CACHE_WRITE_MULT;
  }
  if (cache?.cache_read) {
    cost += (cache.cache_read / 1_000_000) * p.input_per_mtok * CACHE_READ_MULT;
  }
  // Round to 6 decimals (µdollar precision) to keep JSON small.
  return Math.round(cost * 1_000_000) / 1_000_000;
}
