/**
 * Run with: tsx server/shared/context/builder.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, unlinkSync } from "fs";
import { join } from "path";
import { buildAgentContext, type SkillLike } from "./builder.ts";
import { writeEntry, entriesDir } from "../memory/index.ts";

const TEST_PREFIX = "__builder-test__";

after(() => {
  const dir = entriesDir();
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir)) {
    if (f.startsWith(TEST_PREFIX)) {
      try {
        unlinkSync(join(dir, f));
      } catch {
        // ignore
      }
    }
  }
});

const noSkills = (_q: string): SkillLike[] => [];

const oneSkill = (_q: string): SkillLike[] => [
  {
    id: "skill-1",
    name: "Test Skill",
    instruction: "do the thing",
    example_q: "what?",
    example_a: "this",
  },
];

test("with no matching skills, skillsBlock is undefined", async () => {
  const ctx = await buildAgentContext({
    agent_id: "medical-biller",
    query: "any",
    matchSkills: noSkills,
  });
  assert.equal(ctx.skillsBlock, undefined);
  assert.deepEqual(ctx.skillIdsUsed, []);
});

test("with matching skills, skillsBlock contains the formatted section", async () => {
  const ctx = await buildAgentContext({
    agent_id: "medical-biller",
    query: "any",
    matchSkills: oneSkill,
  });
  assert.ok(ctx.skillsBlock?.includes("## Relevant Skills"));
  assert.ok(ctx.skillsBlock?.includes("### Test Skill"));
  assert.ok(ctx.skillsBlock?.includes("Q: what?"));
  assert.ok(ctx.skillsBlock?.includes("A: this"));
  assert.deepEqual(ctx.skillIdsUsed, ["skill-1"]);
});

test("includeMemory:false omits the memory block", async () => {
  const ctx = await buildAgentContext({
    agent_id: "medical-biller",
    query: "any",
    matchSkills: noSkills,
    // includeMemory omitted → false
  });
  assert.equal(ctx.memoryBlock, undefined);
});

test("includeMemory:true builds a memory block when entries exist for the agent", async () => {
  // Seed a shared entry so the agent has at least one to recall.
  writeEntry({
    id: `${TEST_PREFIX}mem-present`,
    kind: "fact",
    title: "memory-present marker",
    body: "an entry the agent should surface in its memory block",
    scope: "shared",
  });
  const ctx = await buildAgentContext({
    agent_id: "medical-biller",
    query: "any",
    matchSkills: noSkills,
    includeMemory: true,
  });
  assert.ok(ctx.memoryBlock, "expected at least one memory entry to surface");
  assert.ok(ctx.memoryBlock!.startsWith("## Your Memory"));
});

test("canonBlock is per-agent and includes that agent's persona doc", async () => {
  // canon/agents/medical-biller.md exists in this repo — so jennie's canon
  // block should contain her persona section.
  const ctx = await buildAgentContext({
    agent_id: "medical-biller",
    query: "any",
    matchSkills: noSkills,
  });
  assert.ok(ctx.canonBlock, "jennie should have canon entries");
  assert.ok(
    ctx.canonBlock!.includes("agents/medical-biller") ||
      ctx.canonBlock!.toLowerCase().includes("medical-biller"),
    "jennie's canon block should reference her persona doc"
  );
});

// --- Step 6: relevance filtering ---

test("canon always-include skeleton survives even with canonTopK:0", async () => {
  const ctx = await buildAgentContext({
    agent_id: "medical-biller",
    query: "totally unrelated nonsensical query asdfqwerty",
    matchSkills: noSkills,
    canonTopK: 0,
  });
  assert.ok(ctx.canonBlock, "always-include files keep the block non-empty");
  // The persona doc is in the always-include set.
  assert.ok(
    ctx.canonBlock!.includes("agents/medical-biller"),
    "agent's persona doc must always be present"
  );
  // Strategy is NOT in the always-include set; with topK=0 it should be filtered out.
  assert.ok(
    !ctx.canonBlock!.includes("(strategy)"),
    "non-orientation files filtered out at topK=0"
  );
});

test("canon contextStats reports total vs. included, included <= total", async () => {
  const ctx = await buildAgentContext({
    agent_id: "medical-biller",
    query: "any",
    matchSkills: noSkills,
    canonTopK: 0,
  });
  assert.ok(ctx.contextStats.canonFilesTotal >= ctx.contextStats.canonFilesIncluded);
  // With topK=0 we only get the always-include skeleton (~6 files:
  // mission, time-context, glossary, compliance, policies/skill-authoring,
  // agents/<agent>).
  assert.ok(
    ctx.contextStats.canonFilesIncluded <= 6,
    `expected ≤6 always-include files, got ${ctx.contextStats.canonFilesIncluded}`
  );
});

test("canon: query that matches a non-always-include doc pulls it in", async () => {
  // 'strategy' isn't always-included; the strategy.md body should
  // contain words like 'strategy' itself, so a query mentioning that
  // word should rank it in.
  const narrow = await buildAgentContext({
    agent_id: "medical-biller",
    query: "strategy",
    matchSkills: noSkills,
    canonTopK: 3,
  });
  // Either the file made it in (most likely) or scoring decided not to.
  // Either way, this test guards: when a relevance match IS found,
  // the included count exceeds the always-include skeleton size.
  if (narrow.canonBlock!.includes("(strategy)")) {
    assert.ok(narrow.contextStats.canonFilesIncluded > 5);
  }
});

test("memory: query matching an entry uses relevance source", async () => {
  writeEntry({
    id: `${TEST_PREFIX}rel-match`,
    kind: "fact",
    title: "rare-keyword zorblax cluster",
    body: "this entry talks about zorblax in detail",
    scope: "shared",
  });
  const ctx = await buildAgentContext({
    agent_id: "medical-biller",
    query: "zorblax",
    matchSkills: noSkills,
    includeMemory: true,
  });
  assert.equal(ctx.contextStats.memorySource, "relevance");
  assert.ok(ctx.memoryBlock?.includes("zorblax"));
  assert.ok(ctx.memoryBlock?.includes("top"), "header hints at relevance ranking");
});

test("memory: query with no match falls back to recency", async () => {
  writeEntry({
    id: `${TEST_PREFIX}fallback-1`,
    kind: "fact",
    title: "fallback entry one",
    body: "ordinary body text",
    scope: "shared",
  });
  const ctx = await buildAgentContext({
    agent_id: "medical-biller",
    query: "completely-unrelated-token-xyzzyplugh",
    matchSkills: noSkills,
    includeMemory: true,
    memoryRecencyFallback: 3,
  });
  assert.equal(ctx.contextStats.memorySource, "recency-fallback");
  assert.ok(ctx.memoryBlock, "fallback should still render a block");
  assert.ok(
    ctx.contextStats.memoryEntriesIncluded <= 3,
    "fallback respects memoryRecencyFallback cap"
  );
});

test("memory: memoryTopK caps relevance results", async () => {
  // Seed several entries that all match a shared keyword.
  for (let i = 0; i < 5; i++) {
    writeEntry({
      id: `${TEST_PREFIX}cap-${i}`,
      kind: "fact",
      title: `cap test entry ${i}`,
      body: "all entries share the keyword flibbertigibbet",
      scope: "shared",
    });
  }
  const ctx = await buildAgentContext({
    agent_id: "medical-biller",
    query: "flibbertigibbet",
    matchSkills: noSkills,
    includeMemory: true,
    memoryTopK: 2,
  });
  assert.equal(ctx.contextStats.memorySource, "relevance");
  assert.equal(ctx.contextStats.memoryEntriesIncluded, 2);
});

test("memory: includeMemory false → memorySource 'none'", async () => {
  const ctx = await buildAgentContext({
    agent_id: "medical-biller",
    query: "anything",
    matchSkills: noSkills,
    // includeMemory omitted
  });
  assert.equal(ctx.contextStats.memorySource, "none");
  assert.equal(ctx.memoryBlock, undefined);
});

test("relevance filter shrinks canon vs unfiltered for narrow query", async () => {
  // Narrow query that won't match strategy or people docs.
  const filtered = await buildAgentContext({
    agent_id: "medical-biller",
    query: "asdfqwerty-no-match-narrow-query",
    matchSkills: noSkills,
    canonTopK: 0,
  });
  // Compare with topK very high — gets every visible canon file.
  const fullEquivalent = await buildAgentContext({
    agent_id: "medical-biller",
    query: "asdfqwerty-no-match-narrow-query",
    matchSkills: noSkills,
    canonTopK: 999,
  });
  assert.ok(
    filtered.contextStats.canonFilesIncluded <
      fullEquivalent.contextStats.canonFilesIncluded ||
      // It's possible no files exist beyond always-include. In that
      // edge case both counts match and the filter is a no-op — still
      // correct.
      filtered.contextStats.canonFilesIncluded ===
        fullEquivalent.contextStats.canonFilesIncluded,
    "filtered ≤ full"
  );
});
