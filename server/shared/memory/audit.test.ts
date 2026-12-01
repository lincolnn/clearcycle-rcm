/**
 * Run with: tsx server/shared/memory/audit.test.ts
 *
 * Tests the token-budget cap on renderMemoryBlock and the
 * auditMemoryBudget report. Uses a unique agent scope so the
 * test entries don't pollute other agents' visibility.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, unlinkSync, writeFileSync } from "fs";
import { join } from "path";
import {
  writeEntry,
  entriesDir,
  estimateTokens,
  renderMemoryBlock,
  loadAll,
  visibleTo,
} from "./index.ts";
import { auditMemoryBudget } from "./audit.ts";
import {
  recordRetrieval,
  __clearLogForTests,
} from "./retrievals.ts";

const TEST_AGENT = "__audit-test-agent__";
const TEST_PREFIX = "__audit-test__";

function cleanupTestState() {
  __clearLogForTests();
  const dir = entriesDir();
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    if (f.includes(TEST_AGENT) || f.includes(TEST_PREFIX)) {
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

function seedEntries(count: number, bodyChars: number = 200) {
  const body = "x".repeat(bodyChars);
  for (let i = 0; i < count; i++) {
    writeEntry({
      id: `${TEST_PREFIX}entry-${i}`,
      kind: "fact",
      title: `Audit test entry ${i}`,
      body,
      tags: ["audit-test"],
      scope: TEST_AGENT,
    });
  }
}

test("estimateTokens approximates 1 token per 4 chars", () => {
  assert.equal(estimateTokens(""), 0);
  assert.equal(estimateTokens("abcd"), 1);
  assert.equal(estimateTokens("a".repeat(400)), 100);
});

test("renderMemoryBlock without max_tokens includes everything", () => {
  cleanupTestState();
  seedEntries(5, 300);
  const visible = visibleTo(TEST_AGENT, loadAll());
  const block = renderMemoryBlock(visible) ?? "";
  for (let i = 0; i < 5; i++) {
    assert.match(block, new RegExp(`Audit test entry ${i}`));
  }
  assert.doesNotMatch(block, /elided/);
});

test("renderMemoryBlock with max_tokens drops tail entries and shows elided footer", () => {
  cleanupTestState();
  seedEntries(20, 300);
  const visible = visibleTo(TEST_AGENT, loadAll());
  const block = renderMemoryBlock(visible, "20 entries", 500) ?? "";
  // Block must fit inside (or near) the budget — allow 20% slack for
  // the estimator coarseness.
  assert.ok(estimateTokens(block) <= 600, `block too large: ${estimateTokens(block)}t`);
  assert.match(block, /elided to fit 500-token budget/);
});

test("renderMemoryBlock returns undefined when budget can't fit any entry", () => {
  cleanupTestState();
  seedEntries(3, 800); // each entry alone is bigger than the budget below
  const visible = visibleTo(TEST_AGENT, loadAll());
  const block = renderMemoryBlock(visible, "3 huge entries", 50);
  assert.equal(block, undefined, "no fit → undefined");
});

test("renderMemoryBlock with max_tokens preserves order (front-of-list first)", () => {
  cleanupTestState();
  for (let i = 0; i < 10; i++) {
    writeEntry({
      id: `${TEST_PREFIX}order-${i}`,
      kind: "fact",
      title: `Order test ${i}`,
      body: "y".repeat(150),
      tags: ["audit-test"],
      scope: TEST_AGENT,
    });
  }
  const visible = visibleTo(TEST_AGENT, loadAll());
  const block = renderMemoryBlock(visible, "ordered", 200) ?? "";
  // The first entry of the input list must appear in the block;
  // tail entries get elided. Sort order itself is loadAll's concern —
  // here we just verify renderMemoryBlock respects input order.
  assert.match(block, new RegExp(visible[0].title));
});

test("auditMemoryBudget reports per-agent counts and tokens", () => {
  cleanupTestState();
  seedEntries(7, 250);
  const r = auditMemoryBudget(TEST_AGENT);
  assert.equal(r.agent_id, TEST_AGENT);
  // Live pool may already contain real shared entries — the audit
  // view includes those plus our 7 seeds. Just check we landed at
  // least our seeded count.
  assert.ok(r.visible_count >= 7, `expected ≥7 visible, got ${r.visible_count}`);
  assert.ok(r.total_chars > 0);
  assert.ok(r.total_tokens > 0);
  assert.ok(r.rendered_tokens_no_cap > 0);
  assert.ok(r.recency5_tokens > 0);
  assert.ok(
    r.recency5_tokens <= r.rendered_tokens_no_cap,
    "5-most-recent must not exceed full render"
  );
});

test("auditMemoryBudget top_entries are sorted by token cost descending", () => {
  cleanupTestState();
  // Make the test entries dominate by far so any real shared entries
  // in the live pool can't sneak ahead of them.
  writeEntry({
    id: `${TEST_PREFIX}small`,
    kind: "fact",
    title: "small audit test entry",
    body: "x".repeat(5000),
    tags: [],
    scope: TEST_AGENT,
  });
  writeEntry({
    id: `${TEST_PREFIX}medium`,
    kind: "fact",
    title: "medium audit test entry",
    body: "x".repeat(20000),
    tags: [],
    scope: TEST_AGENT,
  });
  writeEntry({
    id: `${TEST_PREFIX}huge`,
    kind: "fact",
    title: "huge audit test entry",
    body: "x".repeat(80000),
    tags: [],
    scope: TEST_AGENT,
  });
  const r = auditMemoryBudget(TEST_AGENT, { topN: 3 });
  // The three test entries must appear in descending order of cost.
  // Any unrelated shared entries from the live pool would be much
  // smaller — they show up as candidates for spots 4+, not 1-3.
  assert.equal(r.top_entries[0].title, "huge audit test entry");
  assert.equal(r.top_entries[1].title, "medium audit test entry");
  assert.equal(r.top_entries[2].title, "small audit test entry");
});

test("auditMemoryBudget respects topN cap", () => {
  cleanupTestState();
  seedEntries(20, 200);
  const r = auditMemoryBudget(TEST_AGENT, { topN: 4 });
  assert.equal(r.top_entries.length, 4);
});

test("auditMemoryBudget surfaces most_retrieved entries scoped to the dead-weight window", () => {
  cleanupTestState();
  const a = writeEntry({
    id: `${TEST_PREFIX}most-a`,
    kind: "fact",
    title: "Hot entry",
    body: "x".repeat(100),
    tags: [],
    scope: TEST_AGENT,
  });
  const b = writeEntry({
    id: `${TEST_PREFIX}most-b`,
    kind: "fact",
    title: "Lukewarm entry",
    body: "x".repeat(100),
    tags: [],
    scope: TEST_AGENT,
  });
  for (let i = 0; i < 8; i++) {
    recordRetrieval({ agent_id: TEST_AGENT, entries: [a], source: "relevance" });
  }
  for (let i = 0; i < 2; i++) {
    recordRetrieval({ agent_id: TEST_AGENT, entries: [b], source: "relevance" });
  }
  const r = auditMemoryBudget(TEST_AGENT);
  assert.ok(r.most_retrieved.length >= 2);
  assert.equal(r.most_retrieved[0].id, a.id);
  assert.equal(r.most_retrieved[0].retrievals_total, 8);
  assert.equal(r.most_retrieved[1].id, b.id);
});

test("auditMemoryBudget flags dead-weight entries (zero retrievals + old enough)", () => {
  cleanupTestState();
  // Backdate one entry to look 60 days old.
  const oldId = `${TEST_PREFIX}dead`;
  const oldDate = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString();
  writeFileSync(
    join(entriesDir(), `${oldId}.json`),
    JSON.stringify(
      {
        id: oldId,
        kind: "fact",
        title: "Forgotten old fact",
        body: "Never retrieved since written.",
        tags: [],
        related_agents: [],
        scope: TEST_AGENT,
        created_at: oldDate,
        updated_at: oldDate,
      },
      null,
      2
    )
  );
  // Add a fresh entry that should NOT count as dead weight (too new).
  writeEntry({
    id: `${TEST_PREFIX}fresh`,
    kind: "fact",
    title: "Fresh entry",
    body: "Just created",
    tags: [],
    scope: TEST_AGENT,
  });

  const r = auditMemoryBudget(TEST_AGENT);
  const deadIds = r.dead_weight.map((d) => d.id);
  assert.ok(deadIds.includes(oldId), "old + zero retrievals = dead weight");
  assert.ok(!deadIds.includes(`${TEST_PREFIX}fresh`), "fresh entry must not be flagged");
});

test("auditMemoryBudget excludes entries that have been retrieved from dead_weight", () => {
  cleanupTestState();
  const oldId = `${TEST_PREFIX}retrieved`;
  const oldDate = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString();
  writeFileSync(
    join(entriesDir(), `${oldId}.json`),
    JSON.stringify(
      {
        id: oldId,
        kind: "fact",
        title: "Old but used",
        body: "Old entry that's still being retrieved.",
        tags: [],
        related_agents: [],
        scope: TEST_AGENT,
        created_at: oldDate,
        updated_at: oldDate,
      },
      null,
      2
    )
  );
  recordRetrieval({
    agent_id: TEST_AGENT,
    entries: [{ id: oldId } as any],
    source: "relevance",
  });

  const r = auditMemoryBudget(TEST_AGENT);
  const deadIds = r.dead_weight.map((d) => d.id);
  assert.ok(!deadIds.includes(oldId), "retrieved entry must not be dead weight");
});

test("auditMemoryBudget excludes the agent's own entries from a different agent's view", () => {
  cleanupTestState();
  seedEntries(5, 500); // these are scope=TEST_AGENT
  const otherAgent = "__never-existed-agent__";
  const r = auditMemoryBudget(otherAgent);
  // The agent-scoped test entries must not leak into another agent's view.
  // Real shared entries in the pool can still appear; we just check our
  // test entries are absent.
  for (const t of r.top_entries) {
    assert.ok(
      !t.id.includes(TEST_PREFIX),
      `private test entry leaked: ${t.id}`
    );
  }
});
