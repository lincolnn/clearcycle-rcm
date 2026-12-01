/**
 * Run with: tsx server/shared/embeddings/index.test.ts
 *
 * Exercises cosine math, cache fallback semantics, and rankDocsAsync
 * graceful degradation. Network tests stub global.fetch so we don't
 * actually call Voyage.
 */
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, unlinkSync } from "fs";
import { join } from "path";
import { cosineSimilarity, cacheDir, embedBatch } from "./cache.ts";
import { voyageEnabled } from "./voyage.ts";
import { rankDocsAsync } from "../relevance.ts";

// Snapshot+restore VOYAGE_API_KEY since tests flip it.
const ORIGINAL_KEY = process.env.VOYAGE_API_KEY;
const ORIGINAL_FETCH = globalThis.fetch;
const ORIGINAL_MODEL = process.env.VOYAGE_MODEL;

before(() => {
  // Use a distinct test model so writes don't pollute production cache keys.
  process.env.VOYAGE_MODEL = "voyage-test-model";
});

after(() => {
  if (ORIGINAL_KEY === undefined) delete process.env.VOYAGE_API_KEY;
  else process.env.VOYAGE_API_KEY = ORIGINAL_KEY;
  globalThis.fetch = ORIGINAL_FETCH;
  if (ORIGINAL_MODEL === undefined) delete process.env.VOYAGE_MODEL;
  else process.env.VOYAGE_MODEL = ORIGINAL_MODEL;

  // Clean any cache files we wrote (test model only — production
  // model files use different keys so they survive).
  const dir = cacheDir();
  if (existsSync(dir)) {
    for (const f of readdirSync(dir)) {
      if (f.endsWith(".json")) {
        try {
          const path = join(dir, f);
          const raw = JSON.parse(
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            require("fs").readFileSync(path, "utf-8")
          );
          if (raw.model === "voyage-test-model") unlinkSync(path);
        } catch {
          // ignore
        }
      }
    }
  }
});

beforeEach(() => {
  delete process.env.VOYAGE_API_KEY;
  globalThis.fetch = ORIGINAL_FETCH;
});

// --- cosine math ---

test("cosineSimilarity: identical vectors score 1", () => {
  assert.ok(Math.abs(cosineSimilarity([1, 2, 3], [1, 2, 3]) - 1) < 1e-9);
});

test("cosineSimilarity: orthogonal vectors score 0", () => {
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
});

test("cosineSimilarity: opposite vectors score -1", () => {
  assert.ok(Math.abs(cosineSimilarity([1, 2], [-1, -2]) + 1) < 1e-9);
});

test("cosineSimilarity: zero vector returns 0 (not NaN)", () => {
  assert.equal(cosineSimilarity([0, 0, 0], [1, 2, 3]), 0);
});

test("cosineSimilarity: mismatched lengths return 0", () => {
  assert.equal(cosineSimilarity([1, 2], [1, 2, 3]), 0);
});

// --- voyageEnabled ---

test("voyageEnabled: false when key unset", () => {
  delete process.env.VOYAGE_API_KEY;
  assert.equal(voyageEnabled(), false);
});

test("voyageEnabled: true when key set", () => {
  process.env.VOYAGE_API_KEY = "test-key";
  assert.equal(voyageEnabled(), true);
});

// --- embedBatch ---

test("embedBatch returns null when key unset and cache misses", async () => {
  delete process.env.VOYAGE_API_KEY;
  const r = await embedBatch(["unique-test-text-no-cache-hit-xyz123"]);
  assert.equal(r, null);
});

test("embedBatch fetches uncached entries and writes them", async () => {
  process.env.VOYAGE_API_KEY = "test-key";

  let fetchCallCount = 0;
  globalThis.fetch = async (url: string | URL | Request, init?: RequestInit) => {
    fetchCallCount += 1;
    const body = JSON.parse(String(init?.body ?? "{}"));
    const data = body.input.map((_t: string, i: number) => ({
      embedding: [i + 1, i + 2, i + 3, i + 4],
      index: i,
    }));
    return new Response(
      JSON.stringify({ data, model: "voyage-test-model" }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };

  const r = await embedBatch([
    `unique-cache-test-${Date.now()}-a`,
    `unique-cache-test-${Date.now()}-b`,
  ]);
  assert.ok(r);
  assert.equal(r!.length, 2);
  assert.deepEqual(r![0], [1, 2, 3, 4]);
  assert.equal(fetchCallCount, 1);
});

test("embedBatch second call hits cache, no fetch", async () => {
  process.env.VOYAGE_API_KEY = "test-key";
  const sharedText = `cache-hit-text-${Date.now()}`;

  let fetchCallCount = 0;
  globalThis.fetch = async (url: string | URL | Request, init?: RequestInit) => {
    fetchCallCount += 1;
    const body = JSON.parse(String(init?.body ?? "{}"));
    return new Response(
      JSON.stringify({
        data: body.input.map((_t: string, i: number) => ({
          embedding: [9, 9, 9, 9],
          index: i,
        })),
        model: "voyage-test-model",
      }),
      { status: 200 }
    );
  };

  await embedBatch([sharedText]); // cache miss → 1 fetch
  await embedBatch([sharedText]); // cache hit → 0 fetches
  assert.equal(fetchCallCount, 1);
});

test("embedBatch returns null when API errors", async () => {
  process.env.VOYAGE_API_KEY = "test-key";
  globalThis.fetch = async () =>
    new Response("rate limited", { status: 429 });
  const r = await embedBatch([`error-test-${Date.now()}`]);
  assert.equal(r, null);
});

// --- rankDocsAsync graceful fallback ---

test("rankDocsAsync falls back to keyword scoring when key is unset", async () => {
  delete process.env.VOYAGE_API_KEY;
  const docs = [
    { title: "alpha", body: "the quick brown fox" },
    { title: "beta", body: "lazy dog sleeps" },
    { title: "gamma", body: "fox stalks the rabbit" },
  ];
  const ranked = await rankDocsAsync("fox", docs);
  // Should use keyword path: docs with "fox" rise to top
  assert.ok(ranked.length >= 2);
  assert.ok(ranked.every((r) => r.doc.body.includes("fox") || r.doc.title === "alpha"));
});

test("rankDocsAsync uses semantic blending when fetch returns embeddings", async () => {
  process.env.VOYAGE_API_KEY = "test-key";

  // Stubbed embeddings: docs that mention 'fox' get vector [1,0],
  // others get vector [0,1]. Query embeds to [1,0]. Semantic
  // similarity then perfectly separates the two groups.
  globalThis.fetch = async (url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    const data = body.input.map((text: string, i: number) => ({
      embedding: text.toLowerCase().includes("fox") ? [1, 0] : [0, 1],
      index: i,
    }));
    return new Response(
      JSON.stringify({ data, model: "voyage-test-model" }),
      { status: 200 }
    );
  };

  const docs = [
    { title: "no match", body: "lazy dog sleeps" },
    { title: "exact match", body: "the quick brown fox" },
    { title: "synonym", body: "vulpine creature stalks rabbit" }, // no 'fox' keyword
  ];
  const ranked = await rankDocsAsync("fox", docs, { semanticWeight: 1 });
  // With semanticWeight=1 we get pure semantic. Top doc has 'fox' →
  // similarity 1; non-fox docs → similarity 0.
  assert.equal(ranked[0].doc.title, "exact match");
  // Verify similarity is being computed and surfaced
  assert.ok(ranked[0].similarity !== undefined);
  assert.ok(ranked[0].similarity! > 0.99);
});

test("rankDocsAsync falls back when query is empty", async () => {
  process.env.VOYAGE_API_KEY = "test-key";
  let fetchCalled = false;
  globalThis.fetch = async () => {
    fetchCalled = true;
    return new Response("[]", { status: 200 });
  };

  const ranked = await rankDocsAsync("", [{ body: "anything" }]);
  // Empty query → fallback to keyword path → returns empty (no overlap)
  assert.equal(ranked.length, 0);
  assert.equal(fetchCalled, false, "no API call when query is empty");
});
