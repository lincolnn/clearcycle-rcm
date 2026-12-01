/**
 * Run with: tsx server/shared/skills/refineSkills.test.ts
 *
 * Uses a stub refiner so no Claude calls are made. Cleans up any
 * proposals it creates.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
  readFileSync,
} from "fs";
import { join } from "path";
import { getAgent } from "../delegation/registry.ts";
import {
  shouldRefine,
  refineAgentSkills,
  type RefineFn,
} from "./refineSkills.ts";
import {
  skillProposalsDir,
  type SkillShape,
} from "./proposals/index.ts";

const TEST_PREFIX = "skillprop-mb-"; // CFO library prefix in proposed/

after(() => {
  const dir = skillProposalsDir("medical-biller");
  if (!dir || !existsSync(dir)) return;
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

// --- gating ---

test("shouldRefine: skips inactive skills", () => {
  const skill = {
    status: "deprecated",
    uses: 100,
    avg_rating: 1.0,
  } as unknown as SkillShape;
  assert.equal(shouldRefine(skill), false);
});

test("shouldRefine: skips low-volume skills (uses < 10)", () => {
  const skill = {
    status: "active",
    uses: 5,
    avg_rating: 1.0,
  } as unknown as SkillShape;
  assert.equal(shouldRefine(skill), false);
});

test("shouldRefine: skips well-rated skills (avg_rating >= 3.5)", () => {
  const skill = {
    status: "active",
    uses: 100,
    avg_rating: 4.2,
  } as unknown as SkillShape;
  assert.equal(shouldRefine(skill), false);
});

test("shouldRefine: skips null avg_rating (no signal)", () => {
  const skill = {
    status: "active",
    uses: 100,
    avg_rating: null,
  } as unknown as SkillShape;
  assert.equal(shouldRefine(skill), false);
});

test("shouldRefine: skips recently refined (cooldown)", () => {
  const recent = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
  const skill = {
    status: "active",
    uses: 100,
    avg_rating: 1.0,
    last_refined: recent,
  } as unknown as SkillShape;
  assert.equal(shouldRefine(skill), false);
});

test("shouldRefine: refines underperforming skill outside cooldown", () => {
  const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const skill = {
    status: "active",
    uses: 100,
    avg_rating: 1.5,
    last_refined: old,
  } as unknown as SkillShape;
  assert.equal(shouldRefine(skill), true);
});

// --- refineAgentSkills with stub refiner ---

test("refineAgentSkills with dryRun reports would_refine without calling refiner", async () => {
  // Inject a refiner that throws — proves dryRun never reaches it.
  const exploder: RefineFn = async () => {
    throw new Error("dryRun should not call refiner");
  };
  // Most CFO seed skills have uses=0, so won't be eligible. Pick a
  // skill and temporarily mutate it so it's eligible. Restore after.
  const cfoLib = getAgent("medical-biller")?.skills_dir!;
  const target = join(cfoLib, "appeal-letter-format.json");
  const originalRaw = readFileSync(target, "utf-8");
  const original = JSON.parse(originalRaw) as SkillShape;
  const eligible = {
    ...original,
    uses: 50,
    avg_rating: 2.0,
    last_refined: null,
  };
  writeFileSync(target, JSON.stringify(eligible, null, 2));

  try {
    const results = await refineAgentSkills("medical-biller", {
      dryRun: true,
      refiner: exploder,
    });
    const ours = results.find((r) => r.skill_id === "appeal-letter-format");
    assert.ok(ours, "expected our test skill in results");
    assert.equal(ours!.action, "would_refine");
  } finally {
    writeFileSync(target, originalRaw);
  }
});

test("refineAgentSkills writes a SkillProposal when refiner succeeds", async () => {
  // Stub refiner returns a deterministic refined skill.
  const stub: RefineFn = async (_agent_id, skill) => ({
    ...skill,
    version: skill.version + 1,
    instruction: skill.instruction + " [refined]",
    created_by: "refined",
    refined_from: skill.id,
    uses: 0,
    ratings: [],
    avg_rating: null,
    last_used: null,
  });

  const cfoLib = getAgent("medical-biller")?.skills_dir!;
  const target = join(cfoLib, "prior-auth-triage.json");
  const originalRaw = readFileSync(target, "utf-8");
  const original = JSON.parse(originalRaw) as SkillShape;
  const eligible = {
    ...original,
    uses: 25,
    avg_rating: 1.8,
    last_refined: null,
  };
  writeFileSync(target, JSON.stringify(eligible, null, 2));

  try {
    const results = await refineAgentSkills("medical-biller", { refiner: stub });
    const ours = results.find(
      (r) => r.skill_id === "prior-auth-triage"
    );
    assert.ok(ours);
    assert.equal(ours!.action, "proposed");
    assert.ok(ours!.proposal_id);

    // Library file should be UNCHANGED — proposals don't auto-promote.
    const afterRaw = readFileSync(target, "utf-8");
    const afterParsed = JSON.parse(afterRaw) as SkillShape;
    assert.equal(afterParsed.version, eligible.version, "library version unchanged");
    assert.equal(afterParsed.instruction, eligible.instruction);

    // Proposal file should exist with the refined body.
    const dir = skillProposalsDir("medical-biller")!;
    const propPath = join(dir, `${ours!.proposal_id}.json`);
    assert.ok(existsSync(propPath));
    const proposal = JSON.parse(readFileSync(propPath, "utf-8"));
    assert.equal(proposal.status, "pending");
    assert.equal(proposal.target_skill_id, "prior-auth-triage");
    assert.match(proposal.proposed_skill.instruction, /\[refined\]/);
  } finally {
    writeFileSync(target, originalRaw);
  }
});

test("refineAgentSkills with stub error surfaces error action without writing proposal", async () => {
  const erroring: RefineFn = async () => ({ error: "stub explosion" });

  const cfoLib = getAgent("medical-biller")?.skills_dir!;
  const target = join(cfoLib, "appeal-letter-format.json");
  const originalRaw = readFileSync(target, "utf-8");
  const original = JSON.parse(originalRaw) as SkillShape;
  const eligible = {
    ...original,
    uses: 20,
    avg_rating: 1.5,
    last_refined: null,
  };
  writeFileSync(target, JSON.stringify(eligible, null, 2));

  try {
    const results = await refineAgentSkills("medical-biller", { refiner: erroring });
    const ours = results.find((r) => r.skill_id === "appeal-letter-format");
    assert.equal(ours!.action, "error");
    assert.match(ours!.reason ?? "", /stub explosion/);
  } finally {
    writeFileSync(target, originalRaw);
  }
});

test("refineAgentSkills returns skipped for non-eligible skills with reasons", async () => {
  const stub: RefineFn = async () => ({ error: "should not be called" });
  const results = await refineAgentSkills("medical-biller", { refiner: stub });
  // Most CFO skills are seed with uses=0 — should be skipped.
  const skipped = results.filter((r) => r.action === "skipped");
  assert.ok(skipped.length > 0);
  for (const r of skipped) {
    assert.ok(r.reason && r.reason.length > 0);
  }
});
