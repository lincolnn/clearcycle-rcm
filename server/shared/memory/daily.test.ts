/**
 * Run with: tsx server/shared/memory/daily.test.ts
 *
 * Mutates the real memory pool — uses TEST_PREFIX in agent_id so
 * cleanup is precise.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, unlinkSync } from "fs";
import { join } from "path";
import { entriesDir, loadAll } from "./index.ts";
import { appendDailyNote, getDailyNote, dailyEntryId } from "./daily.ts";

const TEST_AGENT = "__daily-test-agent__";

function cleanupTestState() {
  const dir = entriesDir();
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    if (f.includes(TEST_AGENT)) {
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

test("dailyEntryId is deterministic for (agent, date)", () => {
  assert.equal(
    dailyEntryId("jennie", "2026-04-26"),
    "daily-jennie-2026-04-26"
  );
});

test("appendDailyNote creates an entry on first call", () => {
  const date = "2026-04-26";
  const e = appendDailyNote({
    agent_id: TEST_AGENT,
    text: "first note of the day",
    date,
  });
  assert.equal(e.id, dailyEntryId(TEST_AGENT, date));
  assert.equal(e.kind, "thread");
  assert.equal(e.scope, TEST_AGENT, "defaults to agent's own scope");
  assert.match(e.body, /first note of the day/);
  assert.ok(e.tags.includes("daily-rollup"));
});

test("appendDailyNote appends on subsequent calls within the same day", () => {
  const date = "2026-04-27";
  appendDailyNote({ agent_id: TEST_AGENT, text: "kicked off briefing", date });
  const second = appendDailyNote({
    agent_id: TEST_AGENT,
    text: "founder approved appeals draft",
    date,
  });
  // Both lines present, in order, with timestamp prefixes.
  assert.match(second.body, /kicked off briefing[\s\S]+founder approved appeals draft/);
  // Same id — upsert, not duplicate.
  assert.equal(second.id, dailyEntryId(TEST_AGENT, date));
});

test("appendDailyNote merges tags and related_agents across calls", () => {
  const date = "2026-04-28";
  appendDailyNote({
    agent_id: TEST_AGENT,
    text: "first",
    date,
    extra_tags: ["sales"],
    related_agents: ["cfo"],
  });
  const e = appendDailyNote({
    agent_id: TEST_AGENT,
    text: "second",
    date,
    extra_tags: ["briefing"],
    related_agents: ["jennie"],
  });
  assert.deepEqual(
    [...e.tags].sort(),
    ["briefing", "daily-rollup", "sales"],
    "tags accumulate, daily-rollup is always present"
  );
  assert.deepEqual(
    [...e.related_agents].sort(),
    ["cfo", "jennie"],
    "related_agents accumulate"
  );
});

test("appendDailyNote stamps each line with HH:MM:SS", () => {
  const date = "2026-04-29";
  const e = appendDailyNote({
    agent_id: TEST_AGENT,
    text: "stamped line",
    date,
  });
  assert.match(e.body, /^- \d{2}:\d{2}:\d{2} {2}stamped line$/);
});

test("getDailyNote returns the entry when it exists, undefined otherwise", () => {
  const date = "2026-04-30";
  assert.equal(getDailyNote(TEST_AGENT, date), undefined);
  appendDailyNote({ agent_id: TEST_AGENT, text: "ping", date });
  const e = getDailyNote(TEST_AGENT, date);
  assert.ok(e);
  assert.match(e!.body, /ping/);
});

test("daily entries appear in loadAll (so consolidation can see them)", () => {
  const date = "2026-05-01";
  appendDailyNote({ agent_id: TEST_AGENT, text: "visible", date });
  const all = loadAll();
  const found = all.find((e) => e.id === dailyEntryId(TEST_AGENT, date));
  assert.ok(found, "daily entry must show up in loadAll");
});

test("scope can be overridden to shared for cross-agent visibility", () => {
  const date = "2026-05-02";
  const e = appendDailyNote({
    agent_id: TEST_AGENT,
    text: "shared note",
    date,
    scope: "shared",
  });
  assert.equal(e.scope, "shared");
});
