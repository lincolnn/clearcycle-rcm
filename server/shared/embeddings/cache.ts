/**
 * Disk-backed embedding cache. Embeddings are deterministic per
 * (model, text), so we hash the input and store the vector under
 * .cache/<sha256>.json. Files are tiny (1024 floats ≈ 12KB).
 *
 * Cache invalidation: change the model env var. Different model →
 * different cache key → re-embed on next read.
 *
 * Why on-disk and not in-process: agents restart often (dev), and
 * canon/memory don't change frequently — recomputing every restart
 * would waste API calls.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "fs";
import { createHash } from "crypto";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { voyageEmbedBatch, voyageModelName } from "./voyage.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const CACHE_DIR = join(__dirname, ".cache");

interface CacheEntry {
  model: string;
  dims: number;
  vector: number[];
}

function ensureDir() {
  if (!existsSync(CACHE_DIR)) mkdirSync(CACHE_DIR, { recursive: true });
}

function cacheKey(model: string, text: string): string {
  return createHash("sha256")
    .update(`${model}\x00${text}`)
    .digest("hex");
}

function cachePath(key: string): string {
  return join(CACHE_DIR, `${key}.json`);
}

function readCached(model: string, text: string): number[] | null {
  const path = cachePath(cacheKey(model, text));
  if (!existsSync(path)) return null;
  try {
    const entry = JSON.parse(readFileSync(path, "utf-8")) as CacheEntry;
    if (entry.model !== model) return null; // stale across model swap
    return entry.vector;
  } catch {
    return null;
  }
}

function writeCached(model: string, text: string, vector: number[]) {
  ensureDir();
  const entry: CacheEntry = {
    model,
    dims: vector.length,
    vector,
  };
  writeFileSync(
    cachePath(cacheKey(model, text)),
    JSON.stringify(entry)
  );
}

/**
 * Embed a batch of texts, reading from disk cache where possible
 * and only calling Voyage for the misses. Returns null if Voyage is
 * unavailable AND the cache misses — caller should fall back to
 * keyword scoring.
 *
 * Returned array is the same length as the input, ordered identically.
 */
export async function embedBatch(
  texts: string[]
): Promise<number[][] | null> {
  if (texts.length === 0) return [];
  const model = voyageModelName();

  const out: (number[] | null)[] = new Array(texts.length).fill(null);
  const missingIdx: number[] = [];
  const missingTexts: string[] = [];

  for (let i = 0; i < texts.length; i++) {
    const cached = readCached(model, texts[i]);
    if (cached) {
      out[i] = cached;
    } else {
      missingIdx.push(i);
      missingTexts.push(texts[i]);
    }
  }

  if (missingIdx.length === 0) {
    return out as number[][];
  }

  const fresh = await voyageEmbedBatch(missingTexts);
  if (!fresh) {
    // Voyage unavailable. If we have ANY cached entries we still
    // can't return a complete batch — caller decides what to do.
    return null;
  }

  for (let i = 0; i < missingIdx.length; i++) {
    out[missingIdx[i]] = fresh[i];
    writeCached(model, missingTexts[i], fresh[i]);
  }

  return out as number[][];
}

export async function embedOne(text: string): Promise<number[] | null> {
  const r = await embedBatch([text]);
  return r ? r[0] : null;
}

/** Cosine similarity between two equal-length vectors. */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

/** Test-only: where the cache lives. */
export function cacheDir(): string {
  return CACHE_DIR;
}
