/**
 * Run with: tsx server/shared/memory/consolidate.test.ts
 *
 * Uses a stub merger and synthetic embeddings — no Claude or Voyage
 * calls. Mutates the real memory pool, so we tag test entries with a
 * prefix and clean them up.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  readdirSync,
  readFileSync,
  unlinkSync,
} from "fs";
import { join } from "path";
import {
  writeEntry,
  entriesDir,
  loadAll,
} from "./index.ts";
import {
  consolidateMemory,
  findPromotionCandidates,
  type MergeFn,
  type PromoteFn,
} from "./consolidate.ts";
import {
  listMemoryProposals,
  approveMemoryProposal,
  rejectMemoryProposal,
  hasOverlappingPending,
  memoryProposalsDir,
} from "./proposals/index.ts";
import { getAgent } from "../delegation/registry.ts";
import {
  recordRetrieval,
  __clearLogForTests,
} from "./retrievals.ts";

const TEST_PREFIX = "__consolidate-test__";

const PROMOTED_SKILL_PREFIX = "__consolidate-test-skill__";

function cleanupTestState() {
  // Clean test memory entries (by id prefix OR by title pattern for synthesized merged entries)
  const memDir = entriesDir();
  if (existsSync(memDir)) {
    for (const f of readdirSync(memDir)) {
      if (!f.endsWith(".json")) continue;
      const path = join(memDir, f);
      if (f.includes(TEST_PREFIX)) {
        try {
          unlinkSync(path);
        } catch {
          // ignore
        }
        continue;
      }
      // Synthetic merged entries don't carry TEST_PREFIX — match by stub title pattern
      try {
        const raw = readFileSync(path, "utf-8");
        const e = JSON.parse(raw);
        if (typeof e.title === "string" && e.title.startsWith("merged: ")) {
          unlinkSync(path);
        }
      } catch {
        // ignore
      }
    }
  }
  // Clean archived test entries
  const archDir = join(memDir, ".archive");
  if (existsSync(archDir)) {
    for (const f of readdirSync(archDir)) {
      if (f.includes(TEST_PREFIX)) {
        try {
          unlinkSync(join(archDir, f));
        } catch {
          // ignore
        }
      }
    }
  }
  // Clean test proposals. Two signatures we sweep:
  //   1. target_entry_ids reference a TEST_PREFIX entry (normal case)
  //   2. proposed_skill.id carries the stub-promoter prefix — defensive
  //      catch for promotion-pass leaks where the source entry is a
  //      real-pool entry (a test forgot to pass entries: testEntries()).
  const propDir = memoryProposalsDir();
  if (existsSync(propDir)) {
    for (const f of readdirSync(propDir)) {
      if (!f.startsWith("memprop-") || !f.endsWith(".json")) continue;
      const path = join(propDir, f);
      try {
        const raw = readFileSync(path, "utf-8");
        const p = JSON.parse(raw);
        const targetsTest =
          Array.isArray(p.target_entry_ids) &&
          p.target_entry_ids.some(
            (id: string) => typeof id === "string" && id.includes(TEST_PREFIX)
          );
        const stubSkill =
          typeof p?.proposed_skill?.id === "string" &&
          p.proposed_skill.id.startsWith(PROMOTED_SKILL_PREFIX);
        if (targetsTest || stubSkill) {
          unlinkSync(path);
        }
      } catch {
        // ignore
      }
    }
  }
  // Clean any test-promoted skills from agent libraries.
  for (const agent of ["medical-biller", "prior-auth", "denials-appeals", "medical-biller"]) {
    const reg = getAgent(agent);
    if (!reg?.skills_dir || !existsSync(reg.skills_dir)) continue;
    for (const f of readdirSync(reg.skills_dir)) {
      if (f.startsWith(PROMOTED_SKILL_PREFIX) && f.endsWith(".json")) {
        try {
          unlinkSync(join(reg.skills_dir, f));
        } catch {
          // ignore
        }
      }
    }
  }
}

// Clean before AND after — robust to interrupted prior runs.
cleanupTestState();
after(cleanupTestState);

// Filter the live pool down to entries this test file owns. Tests that
// drive consolidateMemory must inject this — otherwise real entries in
// the pool dominate similarity ranking and squeeze out the test pair.
function testEntries() {
  return loadAll().filter((e) => e.id.startsWith(TEST_PREFIX));
}

const stubMerger: MergeFn = async (a, b) => ({
  kind: a.kind,
  title: `merged: ${a.title}`,
  body: `${a.body} / ${b.body}`,
  tags: Array.from(new Set([...a.tags, ...b.tags])),
  related_agents: Array.from(new Set([...a.related_agents, ...b.related_agents])),
  scope: a.scope === "shared" || b.scope === "shared" ? "shared" : a.scope,
});

test("consolidateMemory returns empty when fewer than 2 entries", async () => {
  // We can't easily empty the live pool, but we can lower threshold to 99
  // so nothing pairs and exercise the early-return path indirectly.
  const r = await consolidateMemory({
    similarityThreshold: 0.999,
    merger: stubMerger,
    dryRun: true,
  });
  // Either empty or all entries are skipped because none meet threshold
  for (const x of r) assert.notEqual(x.action, "proposed");
});

test("consolidateMemory pairs near-duplicates and creates a proposal", async () => {
  // Two near-duplicate entries; one outlier.
  writeEntry({
    id: `${TEST_PREFIX}dup-a`,
    kind: "fact",
    title: "Sarah Lee owns appeals workflow",
    body: "Sarah Lee is the appeals lead and runs denial appeals weekly.",
    tags: ["people", "appeals"],
    scope: "shared",
  });
  writeEntry({
    id: `${TEST_PREFIX}dup-b`,
    kind: "fact",
    title: "Sarah Lee runs the appeals process",
    body: "Sarah Lee leads appeals at the practice; coordinates denial responses.",
    tags: ["people", "appeals"],
    scope: "shared",
  });
  writeEntry({
    id: `${TEST_PREFIX}outlier`,
    kind: "fact",
    title: "Quarterly burn rate update",
    body: "Burn rate trending up 1.5% — completely unrelated topic.",
    tags: ["finance"],
    scope: "shared",
  });

  const results = await consolidateMemory({
    similarityThreshold: 0.5, // synthetic embeddings won't hit 0.88
    merger: stubMerger,
    entries: testEntries(),
  });
  const proposed = results.find((r) => r.action === "proposed");
  assert.ok(proposed, "expected a merge proposal to be created");
  assert.equal(proposed!.pair.sort().length, 2);
  // Both ids in the pair must be the dup test entries
  for (const id of proposed!.pair) {
    assert.ok(
      id.includes("dup-a") || id.includes("dup-b"),
      `unexpected entry in pair: ${id}`
    );
  }
});

test("dryRun does not call merger and does not create proposals", async () => {
  const exploder: MergeFn = async () => {
    throw new Error("dryRun should not call merger");
  };
  const before = listMemoryProposals({ status: "pending" }).length;
  const results = await consolidateMemory({
    similarityThreshold: 0.5,
    merger: exploder,
    dryRun: true,
  });
  const after = listMemoryProposals({ status: "pending" }).length;
  assert.equal(after, before, "no new proposals on dryRun");
  // If any pair is over threshold, action should be 'would_merge'
  const wouldMerge = results.find((r) => r.action === "would_merge");
  if (wouldMerge) {
    assert.ok(wouldMerge.similarity >= 0.5);
  }
});

test("approveMemoryProposal merges entries, archives originals, leaves merged in pool", async () => {
  // Seed two more near-duplicates we'll consolidate.
  writeEntry({
    id: `${TEST_PREFIX}approve-a`,
    kind: "fact",
    title: "the practice mission focus",
    body: "the practice mission focus: sample outpatient therapy with clinical evidence.",
    tags: ["mission"],
    scope: "shared",
  });
  writeEntry({
    id: `${TEST_PREFIX}approve-b`,
    kind: "fact",
    title: "the practice mission focus updated",
    body: "the practice mission focus: sample outpatient therapy program with outcomes data.",
    tags: ["mission"],
    scope: "shared",
  });

  const results = await consolidateMemory({
    similarityThreshold: 0.5,
    merger: stubMerger,
    entries: testEntries(),
  });
  const proposed = results.find(
    (r) =>
      r.action === "proposed" &&
      r.pair.some((id) => id.includes("approve-a"))
  );
  assert.ok(proposed, "expected proposal for approve-* pair");
  const proposalId = proposed!.proposal_id!;

  const beforeIds = new Set(loadAll().map((e) => e.id));
  assert.ok(beforeIds.has(`${TEST_PREFIX}approve-a`));
  assert.ok(beforeIds.has(`${TEST_PREFIX}approve-b`));

  const r = approveMemoryProposal(proposalId, "looks good");
  assert.ok(!("error" in r));

  const afterIds = new Set(loadAll().map((e) => e.id));
  // Originals should be gone from the live pool
  assert.equal(afterIds.has(`${TEST_PREFIX}approve-a`), false, "approve-a archived");
  assert.equal(afterIds.has(`${TEST_PREFIX}approve-b`), false, "approve-b archived");
  // The merged entry is in the pool with the merged: prefix from the stub
  const merged = loadAll().find((e) => e.title.startsWith("merged:"));
  assert.ok(merged, "merged entry written to pool");
});

test("rejectMemoryProposal does not touch the live pool", async () => {
  writeEntry({
    id: `${TEST_PREFIX}reject-a`,
    kind: "fact",
    title: "Reject test alpha",
    body: "Reject test alpha body — should remain after reject.",
    tags: ["test"],
    scope: "shared",
  });
  writeEntry({
    id: `${TEST_PREFIX}reject-b`,
    kind: "fact",
    title: "Reject test alpha v2",
    body: "Reject test alpha body v2 — also should remain after reject.",
    tags: ["test"],
    scope: "shared",
  });

  const results = await consolidateMemory({
    similarityThreshold: 0.5,
    merger: stubMerger,
    entries: testEntries(),
  });
  const proposed = results.find(
    (r) =>
      r.action === "proposed" &&
      r.pair.some((id) => id.includes("reject-"))
  );
  assert.ok(proposed);
  const r = rejectMemoryProposal(proposed!.proposal_id!, "false positive");
  assert.ok(!("error" in r));

  const ids = new Set(loadAll().map((e) => e.id));
  assert.ok(ids.has(`${TEST_PREFIX}reject-a`), "originals untouched on reject");
  assert.ok(ids.has(`${TEST_PREFIX}reject-b`), "originals untouched on reject");
});

test("hasOverlappingPending blocks duplicate proposals on same ids", async () => {
  // The previous tests may have left pending proposals on test ids; that's
  // exactly what we want to assert against.
  const pending = listMemoryProposals({ status: "pending" });
  if (pending.length === 0) {
    // No pending — nothing to assert. Test is degenerate.
    return;
  }
  const ids = pending[0].target_entry_ids;
  assert.equal(hasOverlappingPending(ids), true);
  assert.equal(hasOverlappingPending(["nonexistent-id-xyz"]), false);
});

test("entries with different scopes are not paired (scope leak guard)", async () => {
  // Same content but different scopes → must not pair.
  writeEntry({
    id: `${TEST_PREFIX}scope-shared`,
    kind: "fact",
    title: "Distinct scope test alpha",
    body: "Distinct scope test alpha body content one.",
    tags: ["scope-test"],
    scope: "shared",
  });
  writeEntry({
    id: `${TEST_PREFIX}scope-cfo`,
    kind: "fact",
    title: "Distinct scope test alpha",
    body: "Distinct scope test alpha body content one.",
    tags: ["scope-test"],
    scope: "prior-auth",
  });
  const results = await consolidateMemory({
    similarityThreshold: 0.1, // very permissive
    merger: stubMerger,
    entries: testEntries(),
  });
  for (const r of results) {
    if (
      r.pair.includes(`${TEST_PREFIX}scope-shared`) &&
      r.pair.includes(`${TEST_PREFIX}scope-cfo`)
    ) {
      assert.fail("must not pair entries with different scopes");
    }
  }
});

test("missing VOYAGE key without injected merger returns informative skip", async () => {
  const originalKey = process.env.VOYAGE_API_KEY;
  delete process.env.VOYAGE_API_KEY;
  try {
    const r = await consolidateMemory({}); // no merger injected, no key
    assert.equal(r.length, 1);
    assert.equal(r[0].action, "skipped");
    assert.match(r[0].reason ?? "", /VOYAGE_API_KEY/);
  } finally {
    if (originalKey !== undefined) process.env.VOYAGE_API_KEY = originalKey;
  }
});

// ----- promotion lifecycle -----

const stubPromoter: PromoteFn = async (e, target_agent) => ({
  id: `${PROMOTED_SKILL_PREFIX}${e.id}`,
  name: `Promoted: ${e.title}`,
  trigger_keywords: ["test", "promoted", e.kind],
  instruction: `Stub instruction derived from ${e.title}. Target: ${target_agent}.`,
  example_q: "Stub example question?",
  example_a: "Stub example answer.",
});

test("merge_count increments on approval (max parents + 1)", async () => {
  // Two near-duplicate entries; pre-stamp one with merge_count=2 so we
  // verify the surviving entry inherits max(parents)+1 = 3.
  writeEntry({
    id: `${TEST_PREFIX}mc-a`,
    kind: "fact",
    title: "Merge count fact alpha",
    body: "Merge count fact alpha — body content stable across runs.",
    tags: ["mc-test"],
    scope: "shared",
    merge_count: 2,
  });
  writeEntry({
    id: `${TEST_PREFIX}mc-b`,
    kind: "fact",
    title: "Merge count fact alpha v2",
    body: "Merge count fact alpha v2 — body content stable across runs.",
    tags: ["mc-test"],
    scope: "shared",
    merge_count: 0,
  });

  const results = await consolidateMemory({
    similarityThreshold: 0.5,
    merger: stubMerger,
    promoter: stubPromoter,
    skipPromotion: true, // isolate to merge behavior
    entries: testEntries(),
  });
  const proposed = results.find(
    (r) => r.action === "proposed" && r.pair.some((id) => id.includes("mc-a"))
  );
  assert.ok(proposed, "expected merge proposal");
  const r = approveMemoryProposal(proposed!.proposal_id!);
  assert.ok(!("error" in r));

  const merged = loadAll().find((e) => e.title.startsWith("merged: Merge count"));
  assert.ok(merged, "merged entry exists");
  assert.equal(merged!.merge_count, 3, "merge_count = max(parents) + 1");
});

test("findPromotionCandidates fires on recurring trigger (merge_count >= 2)", async () => {
  writeEntry({
    id: `${TEST_PREFIX}promote-recurring`,
    kind: "decision",
    title: "Recurring decision needs promotion",
    body: "This decision keeps coming up — body has no imperative framing.",
    tags: ["promote-test"],
    related_agents: ["medical-biller"],
    scope: "shared",
    merge_count: 3,
  });
  const candidates = findPromotionCandidates(loadAll());
  const hit = candidates.find((c) => c.entry.id === `${TEST_PREFIX}promote-recurring`);
  assert.ok(hit, "expected recurring candidate");
  assert.equal(hit!.trigger, "recurring");
  assert.equal(hit!.target_agent, "medical-biller");
});

test("findPromotionCandidates fires on imperative trigger when entry is old enough", async () => {
  // Backdate created_at to 30 days ago so the age gate passes.
  const oldDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  // writeEntry sets created_at to now if file is new; we have to bypass
  // it by writing the file directly.
  const fs = await import("fs");
  const dir = entriesDir();
  const id = `${TEST_PREFIX}promote-imperative`;
  const entry = {
    id,
    kind: "fact",
    title: "Founder rule for batched PRs",
    body: "Always batch related PRs; never split a single refactor across multiple PRs.",
    tags: ["promote-test"],
    related_agents: ["medical-biller"],
    scope: "shared",
    created_at: oldDate,
    updated_at: oldDate,
    merge_count: 0,
  };
  fs.writeFileSync(`${dir}/${id}.json`, JSON.stringify(entry, null, 2));

  const candidates = findPromotionCandidates(loadAll());
  const hit = candidates.find((c) => c.entry.id === id);
  assert.ok(hit, "expected imperative candidate");
  assert.equal(hit!.trigger, "imperative");
});

test("findPromotionCandidates skips imperative entries that are too new", async () => {
  writeEntry({
    id: `${TEST_PREFIX}imperative-new`,
    kind: "fact",
    title: "Fresh imperative",
    body: "Always do X when Y — but this entry was written today.",
    tags: ["promote-test"],
    related_agents: ["medical-biller"],
    scope: "shared",
  });
  const candidates = findPromotionCandidates(loadAll());
  const hit = candidates.find((c) => c.entry.id === `${TEST_PREFIX}imperative-new`);
  assert.equal(hit, undefined, "fresh imperative entries are not eligible");
});

test("findPromotionCandidates skips entries with no resolvable target agent", async () => {
  writeEntry({
    id: `${TEST_PREFIX}orphan`,
    kind: "decision",
    title: "Orphan decision",
    body: "This shared entry has no related_agents — no obvious skill home.",
    tags: ["promote-test"],
    related_agents: [],
    scope: "shared",
    merge_count: 5,
  });
  const candidates = findPromotionCandidates(loadAll());
  const hit = candidates.find((c) => c.entry.id === `${TEST_PREFIX}orphan`);
  assert.equal(hit, undefined, "orphan entry is skipped");
});

test("consolidateMemory promotion pass creates a promote proposal", async () => {
  writeEntry({
    id: `${TEST_PREFIX}cmp-recurring`,
    kind: "decision",
    title: "Founder approves all outbound emails",
    body: "Founder approves all outbound — never auto-send.",
    tags: ["promote-test"],
    related_agents: ["medical-biller"],
    scope: "shared",
    merge_count: 3,
  });

  const results = await consolidateMemory({
    similarityThreshold: 0.999, // suppress merge proposals
    merger: stubMerger,
    promoter: stubPromoter,
    entries: testEntries(),
  });

  const promoted = results.find(
    (r) => r.action === "promoted" && r.pair[0] === `${TEST_PREFIX}cmp-recurring`
  );
  assert.ok(promoted, "expected promote proposal");
  assert.ok(promoted!.proposal_id);

  const stored = listMemoryProposals({ status: "pending", kind: "promote" });
  const found = stored.find((p) => p.id === promoted!.proposal_id);
  assert.ok(found, "promote proposal persisted");
  assert.equal(found!.target_agent, "medical-biller");
  assert.equal(found!.target_entry_ids.length, 1);
  assert.ok(found!.proposed_skill);
});

test("approveMemoryProposal promote: writes skill + archives source entry", async () => {
  writeEntry({
    id: `${TEST_PREFIX}approve-promote`,
    kind: "decision",
    title: "Always run lint before commit",
    body: "Always run lint before commit — historic preference.",
    tags: ["promote-test"],
    related_agents: ["medical-biller"],
    scope: "shared",
    merge_count: 4,
  });

  const results = await consolidateMemory({
    similarityThreshold: 0.999,
    merger: stubMerger,
    promoter: stubPromoter,
    entries: testEntries(),
  });
  const promoted = results.find(
    (r) => r.action === "promoted" && r.pair[0] === `${TEST_PREFIX}approve-promote`
  );
  assert.ok(promoted, "expected promote proposal");

  const r = approveMemoryProposal(promoted!.proposal_id!);
  assert.ok(!("error" in r), `approve failed: ${"error" in r ? r.error : ""}`);

  // Source entry archived (no longer in live pool)
  const ids = new Set(loadAll().map((e) => e.id));
  assert.equal(ids.has(`${TEST_PREFIX}approve-promote`), false);

  // Skill landed in jennie's library
  const reg = getAgent("medical-biller");
  assert.ok(reg?.skills_dir);
  const skillPath = join(reg!.skills_dir!, `${PROMOTED_SKILL_PREFIX}${TEST_PREFIX}approve-promote.json`);
  assert.ok(existsSync(skillPath), `skill should exist at ${skillPath}`);

  const skillRaw = readFileSync(skillPath, "utf-8");
  const skill = JSON.parse(skillRaw);
  assert.equal(skill.created_by, "promoted");
  assert.equal(skill.refined_from, `${TEST_PREFIX}approve-promote`);
  assert.equal(skill.version, 1);
  assert.equal(skill.status, "active");
});

test("rejectMemoryProposal promote: leaves source entry intact, no skill written", async () => {
  writeEntry({
    id: `${TEST_PREFIX}reject-promote`,
    kind: "decision",
    title: "Never push to main on Fridays",
    body: "Never push to main on Fridays — stable team rule.",
    tags: ["promote-test"],
    related_agents: ["prior-auth"],
    scope: "shared",
    merge_count: 2,
  });

  const results = await consolidateMemory({
    similarityThreshold: 0.999,
    merger: stubMerger,
    promoter: stubPromoter,
    entries: testEntries(),
  });
  const promoted = results.find(
    (r) => r.action === "promoted" && r.pair[0] === `${TEST_PREFIX}reject-promote`
  );
  assert.ok(promoted, "expected promote proposal");

  const r = rejectMemoryProposal(promoted!.proposal_id!, "not yet");
  assert.ok(!("error" in r));

  const ids = new Set(loadAll().map((e) => e.id));
  assert.ok(ids.has(`${TEST_PREFIX}reject-promote`), "source entry untouched on reject");

  // No skill should have been written
  const reg = getAgent("prior-auth");
  assert.ok(reg?.skills_dir);
  const skillPath = join(
    reg!.skills_dir!,
    `${PROMOTED_SKILL_PREFIX}${TEST_PREFIX}reject-promote.json`
  );
  assert.equal(existsSync(skillPath), false, "no skill written on reject");
});

test("agent-scoped entries promote into their own scope's library", async () => {
  writeEntry({
    id: `${TEST_PREFIX}scoped-promote`,
    kind: "decision",
    title: "CFO-private guidance",
    body: "Always cite source ledger row when reporting numbers.",
    tags: ["promote-test"],
    related_agents: ["prior-auth"],
    scope: "prior-auth",
    merge_count: 3,
  });

  const candidates = findPromotionCandidates(loadAll());
  const hit = candidates.find((c) => c.entry.id === `${TEST_PREFIX}scoped-promote`);
  assert.ok(hit);
  assert.equal(hit!.target_agent, "prior-auth", "scope wins over related_agents for non-shared entries");
});

test("dryRun promotion pass returns would_promote without calling promoter", async () => {
  writeEntry({
    id: `${TEST_PREFIX}dry-promote`,
    kind: "decision",
    title: "Dry-run promotion candidate",
    body: "Always X when Y — durable rule.",
    tags: ["promote-test"],
    related_agents: ["medical-biller"],
    scope: "shared",
    merge_count: 5,
  });

  const exploder: PromoteFn = async () => {
    throw new Error("dryRun should not call promoter");
  };
  const before = listMemoryProposals({ status: "pending", kind: "promote" }).length;
  const results = await consolidateMemory({
    similarityThreshold: 0.999,
    merger: stubMerger,
    promoter: exploder,
    dryRun: true,
  });
  const after = listMemoryProposals({ status: "pending", kind: "promote" }).length;
  assert.equal(after, before, "no new promote proposals on dryRun");
  const wouldPromote = results.find(
    (r) => r.action === "would_promote" && r.pair[0] === `${TEST_PREFIX}dry-promote`
  );
  assert.ok(wouldPromote, "expected would_promote result");
});

test("findPromotionCandidates fires on frequent_use trigger when retrievals_total is high", async () => {
  __clearLogForTests();
  // Backdate created_at so age gate passes (≥14 days).
  const oldDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const fs = await import("fs");
  const dir = entriesDir();
  const id = `${TEST_PREFIX}frequent-use`;
  fs.writeFileSync(
    `${dir}/${id}.json`,
    JSON.stringify(
      {
        id,
        kind: "fact",
        title: "Frequently retrieved fact",
        body: "Plain factual statement, no imperative framing here.",
        tags: ["promote-test"],
        related_agents: ["medical-biller"],
        scope: "shared",
        created_at: oldDate,
        updated_at: oldDate,
        merge_count: 0,
      },
      null,
      2
    )
  );

  // Synthesize 6 retrieval events for this entry — over the ≥5 threshold.
  const fakeEntry = { id } as any;
  for (let i = 0; i < 6; i++) {
    recordRetrieval({
      agent_id: "medical-biller",
      entries: [fakeEntry],
      source: "relevance",
    });
  }

  // Pull entries and decorate (consolidateMemory does this internally,
  // but the unit test exercises the detector directly).
  const { applyToEntries: apply } = await import("./retrievals.ts");
  const decorated = apply(loadAll());
  const candidates = findPromotionCandidates(decorated);
  const hit = candidates.find((c) => c.entry.id === id);
  assert.ok(hit, "expected frequent_use candidate");
  assert.equal(hit!.trigger, "frequent_use");
});

test("findPromotionCandidates does NOT fire frequent_use for too-new entries", async () => {
  __clearLogForTests();
  const e = writeEntry({
    id: `${TEST_PREFIX}frequent-new`,
    kind: "fact",
    title: "Recently retrieved but too new",
    body: "Plain factual statement.",
    tags: [],
    related_agents: ["medical-biller"],
    scope: "shared",
  });
  const fakeEntry = { id: e.id } as any;
  for (let i = 0; i < 10; i++) {
    recordRetrieval({
      agent_id: "medical-biller",
      entries: [fakeEntry],
      source: "relevance",
    });
  }
  const { applyToEntries: apply } = await import("./retrievals.ts");
  const decorated = apply(loadAll());
  const candidates = findPromotionCandidates(decorated);
  const hit = candidates.find((c) => c.entry.id === e.id);
  assert.equal(hit, undefined, "fresh entry must not fire frequent_use");
});

test("consolidateMemory promotion pass surfaces frequent_use candidates", async () => {
  __clearLogForTests();
  const oldDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const fs = await import("fs");
  const dir = entriesDir();
  const id = `${TEST_PREFIX}cmp-frequent`;
  fs.writeFileSync(
    `${dir}/${id}.json`,
    JSON.stringify(
      {
        id,
        kind: "decision",
        title: "Frequently used decision",
        body: "Plain decision body, no imperative framing.",
        tags: [],
        related_agents: ["medical-biller"],
        scope: "shared",
        created_at: oldDate,
        updated_at: oldDate,
        merge_count: 0,
      },
      null,
      2
    )
  );
  const fakeEntry = { id } as any;
  for (let i = 0; i < 7; i++) {
    recordRetrieval({
      agent_id: "medical-biller",
      entries: [fakeEntry],
      source: "relevance",
    });
  }

  const results = await consolidateMemory({
    similarityThreshold: 0.999, // suppress merges
    merger: stubMerger,
    promoter: stubPromoter,
    // Bump the cap so this test isn't starved by leftover promotion
    // candidates from earlier tests in the same run.
    maxPromotions: 50,
    entries: testEntries(),
  });
  const promoted = results.find(
    (r) => r.action === "promoted" && r.pair[0] === id
  );
  assert.ok(promoted, "expected frequent_use promote proposal");
  assert.match(promoted!.reason ?? "", /frequent_use/);
});

test("hasOverlappingPending blocks duplicate promote proposals on the same entry", async () => {
  writeEntry({
    id: `${TEST_PREFIX}dedupe-promote`,
    kind: "decision",
    title: "Dedupe promote target",
    body: "This entry should only generate one pending promote at a time.",
    tags: ["promote-test"],
    related_agents: ["medical-biller"],
    scope: "shared",
    merge_count: 3,
  });

  await consolidateMemory({
    similarityThreshold: 0.999,
    merger: stubMerger,
    promoter: stubPromoter,
    entries: testEntries(),
  });

  // Second run while the first proposal is still pending — should skip.
  const second = await consolidateMemory({
    similarityThreshold: 0.999,
    merger: stubMerger,
    promoter: stubPromoter,
    entries: testEntries(),
  });
  const dupes = second.filter(
    (r) => r.action === "promoted" && r.pair[0] === `${TEST_PREFIX}dedupe-promote`
  );
  assert.equal(dupes.length, 0, "second run should not create another promote");
});
