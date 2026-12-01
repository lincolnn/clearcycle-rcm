/**
 * Run with: tsx server/shared/memory/retrievals.test.ts
 *
 * Tests the append-only retrieval log: record, aggregate,
 * applyToEntries, prune. Each test wipes the log to keep
 * assertions isolated.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, unlinkSync, readdirSync } from "fs";
import { join } from "path";
import { writeEntry, entriesDir } from "./index.ts";
import {
  recordRetrieval,
  aggregate,
  applyToEntries,
  prune,
  retrievalsLogPath,
  __clearLogForTests,
} from "./retrievals.ts";

const TEST_PREFIX = "__retrievals-test__";

function cleanupTestState() {
  __clearLogForTests();
  const dir = entriesDir();
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    if (f.includes(TEST_PREFIX)) {
      try {
        unlinkSync(join(dir, f));
      } catch {
        // ignore
      }
    }
  }
}

cleanupTestState();
after(cleanupTestState);

function seedEntry(suffix: string) {
  return writeEntry({
    id: `${TEST_PREFIX}${suffix}`,
    kind: "fact",
    title: `retrievals test ${suffix}`,
    body: `body for ${suffix}`,
    tags: [],
    scope: "shared",
  });
}

test("recordRetrieval is a no-op when entries is empty", () => {
  cleanupTestState();
  recordRetrieval({ agent_id: "jennie", entries: [], source: "relevance" });
  const summary = aggregate();
  assert.equal(summary.size, 0);
});

test("recordRetrieval appends one event per entry", () => {
  cleanupTestState();
  const a = seedEntry("a");
  const b = seedEntry("b");
  recordRetrieval({
    agent_id: "jennie",
    entries: [a, b],
    source: "relevance",
  });
  const raw = readFileSync(retrievalsLogPath(), "utf-8").trim().split("\n");
  assert.equal(raw.length, 2);
  for (const line of raw) {
    const ev = JSON.parse(line);
    assert.equal(ev.agent, "jennie");
    assert.ok([a.id, b.id].includes(ev.entry_id));
    assert.equal(ev.source, "relevance");
    assert.ok(typeof ev.rank === "number");
  }
});

test("aggregate folds counts and last_retrieved_at across multiple turns", () => {
  cleanupTestState();
  const a = seedEntry("agg-a");
  const b = seedEntry("agg-b");

  recordRetrieval({ agent_id: "jennie", entries: [a, b], source: "relevance" });
  recordRetrieval({ agent_id: "cfo", entries: [a], source: "recency-fallback" });
  recordRetrieval({ agent_id: "jennie", entries: [a], source: "relevance" });

  const sum = aggregate();
  const sa = sum.get(a.id)!;
  const sb = sum.get(b.id)!;
  assert.ok(sa);
  assert.ok(sb);
  assert.equal(sa.count, 3, "a retrieved 3 times total");
  assert.equal(sb.count, 1);
  assert.equal(sa.by_agent.jennie, 2);
  assert.equal(sa.by_agent.cfo, 1);
});

test("aggregate honors the `since` filter", () => {
  cleanupTestState();
  const a = seedEntry("since-a");
  // Manually inject an old + a new event to bypass the "now" stamping.
  const old = JSON.stringify({
    ts: "2024-01-01T00:00:00.000Z",
    agent: "jennie",
    entry_id: a.id,
    source: "relevance",
    rank: 0,
  });
  const fresh = JSON.stringify({
    ts: new Date().toISOString(),
    agent: "jennie",
    entry_id: a.id,
    source: "relevance",
    rank: 0,
  });
  writeFileSync(retrievalsLogPath(), `${old}\n${fresh}\n`);

  const allTime = aggregate();
  assert.equal(allTime.get(a.id)?.count, 2);

  const recent = aggregate({ since: new Date("2025-01-01") });
  assert.equal(recent.get(a.id)?.count, 1, "old event excluded by `since`");
});

test("applyToEntries decorates with retrievals_total + last_retrieved_at", () => {
  cleanupTestState();
  const a = seedEntry("apply-a");
  const b = seedEntry("apply-b");
  recordRetrieval({ agent_id: "jennie", entries: [a, a, b], source: "relevance" });
  // ^ a appears twice in one event batch — counts as 2 retrievals.

  const decorated = applyToEntries([a, b]);
  const da = decorated.find((e) => e.id === a.id)!;
  const db = decorated.find((e) => e.id === b.id)!;
  assert.equal(da.retrievals_total, 2);
  assert.ok(da.last_retrieved_at);
  assert.equal(db.retrievals_total, 1);
});

test("applyToEntries returns 0 for entries that have never been retrieved", () => {
  cleanupTestState();
  const a = seedEntry("zero");
  const decorated = applyToEntries([a]);
  assert.equal(decorated[0].retrievals_total, 0);
  assert.equal(decorated[0].last_retrieved_at, undefined);
});

test("applyToEntries does not mutate the input array", () => {
  cleanupTestState();
  const a = seedEntry("immut");
  recordRetrieval({ agent_id: "jennie", entries: [a], source: "relevance" });
  const before = { ...a };
  applyToEntries([a]);
  assert.equal(a.retrievals_total, before.retrievals_total);
});

test("prune drops events older than the cutoff and preserves recent ones", () => {
  cleanupTestState();
  const a = seedEntry("prune");
  const old = JSON.stringify({
    ts: new Date(Date.now() - 200 * 24 * 60 * 60 * 1000).toISOString(),
    agent: "jennie",
    entry_id: a.id,
    source: "relevance",
    rank: 0,
  });
  const fresh = JSON.stringify({
    ts: new Date().toISOString(),
    agent: "jennie",
    entry_id: a.id,
    source: "relevance",
    rank: 0,
  });
  writeFileSync(retrievalsLogPath(), `${old}\n${fresh}\n`);

  const r = prune({ olderThanDays: 90 });
  assert.equal(r.removed, 1);
  assert.equal(r.kept, 1);

  const remaining = readFileSync(retrievalsLogPath(), "utf-8").trim();
  // Only the fresh event survives.
  assert.match(remaining, new RegExp(a.id));
  assert.equal(remaining.split("\n").length, 1);
});

test("prune is a no-op when the log doesn't exist", () => {
  cleanupTestState();
  // Delete the log entirely.
  if (existsSync(retrievalsLogPath())) {
    unlinkSync(retrievalsLogPath());
  }
  const r = prune();
  assert.equal(r.kept, 0);
  assert.equal(r.removed, 0);
});

test("recordRetrieval never throws on bad input — silently warns", () => {
  cleanupTestState();
  // Pass a malformed entry-like object; should not throw.
  const fakeEntry = { id: "no-such-entry" } as Parameters<typeof recordRetrieval>[0]["entries"][number];
  assert.doesNotThrow(() => {
    recordRetrieval({
      agent_id: "jennie",
      entries: [fakeEntry],
      source: "relevance",
    });
  });
});

test("aggregate skips malformed log lines", () => {
  cleanupTestState();
  const a = seedEntry("malformed");
  const valid = JSON.stringify({
    ts: new Date().toISOString(),
    agent: "jennie",
    entry_id: a.id,
    source: "relevance",
    rank: 0,
  });
  writeFileSync(retrievalsLogPath(), `not json\n${valid}\n{partial:\n`);
  const sum = aggregate();
  assert.equal(sum.size, 1);
  assert.equal(sum.get(a.id)?.count, 1);
});
