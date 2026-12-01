/**
 * Run with: tsx server/shared/relevance.test.ts
 * Uses node:test (built-in, no dep). Exits non-zero on failure.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { score, rankDocs } from "./relevance.ts";

test("empty query scores zero", () => {
  assert.equal(score("", { body: "anything" }), 0);
  assert.equal(score("   ", { body: "anything" }), 0);
});

test("no overlap scores zero", () => {
  assert.equal(score("billing denial", { body: "the cat sat on the mat" }), 0);
});

test("body overlap is non-zero", () => {
  assert.ok(score("billing denial", { body: "we got a denial on a billing claim" }) > 0);
});

test("title hits weigh more than body hits", () => {
  const titleScore = score("denial", { title: "denial workflow", body: "x" });
  const bodyScore = score("denial", { title: "x", body: "denial workflow" });
  assert.ok(titleScore > bodyScore, `title ${titleScore} should beat body ${bodyScore}`);
});

test("tag hits weigh more than body hits", () => {
  const tagScore = score("revenue", { body: "x", tags: ["revenue"] });
  const bodyScore = score("revenue", { body: "revenue", tags: [] });
  assert.ok(tagScore > bodyScore, `tag ${tagScore} should beat body ${bodyScore}`);
});

test("recency boost favors newer docs with equal lexical match", () => {
  const recent = new Date().toISOString();
  const old = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString();
  const recentScore = score("denial", { body: "denial", updated_at: recent });
  const oldScore = score("denial", { body: "denial", updated_at: old });
  assert.ok(recentScore > oldScore, `recent ${recentScore} should beat old ${oldScore}`);
});

test("missing updated_at is treated as neutral, not penalized", () => {
  const recent = new Date().toISOString();
  const withTs = score("denial", { body: "denial", updated_at: recent });
  const noTs = score("denial", { body: "denial" });
  // Within ~1% of each other (recency boost on a fresh doc is essentially 1.0).
  assert.ok(Math.abs(withTs - noTs) < 0.05);
});

test("punctuation and case are normalized", () => {
  const a = score("Denial!", { body: "denial." });
  const b = score("denial", { body: "denial" });
  assert.equal(a, b);
});

test("very short tokens (1 char) are dropped", () => {
  // "a" is too short — query becomes empty — score zero.
  assert.equal(score("a", { body: "a a a" }), 0);
});

test("rankDocs sorts descending and drops zero-score entries", () => {
  const docs = [
    { title: "kept-low", body: "denial appears once" },
    { title: "dropped", body: "totally unrelated content" },
    { title: "kept-high denial denial", body: "denial denial denial" },
  ];
  const ranked = rankDocs("denial", docs);
  assert.equal(ranked.length, 2, "zero-score doc dropped");
  assert.equal(ranked[0].doc.title, "kept-high denial denial");
  assert.equal(ranked[1].doc.title, "kept-low");
});

test("rankDocs with no matches returns empty list, not error", () => {
  const ranked = rankDocs("nothingmatches", [
    { body: "abc" },
    { body: "def" },
  ]);
  assert.deepEqual(ranked, []);
});
