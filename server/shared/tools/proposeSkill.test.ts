/**
 * Run with: tsx server/shared/tools/proposeSkill.test.ts
 *
 * End-to-end tests: agent A proposes a skill for agent B. The
 * approval path actually writes a new file (or replaces an existing
 * one) in B's library, so we snapshot/restore CFO's library to keep
 * the repo clean.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  readFileSync,
  writeFileSync,
  existsSync,
  readdirSync,
  unlinkSync,
} from "fs";
import { join } from "path";
import { getAgent } from "../delegation/registry.ts";
import { createProposeSkillTool } from "./proposeSkill.ts";
import {
  approveSkillProposal,
  listSkillProposals,
  skillProposalsDir,
  type SkillShape,
} from "../skills/proposals/index.ts";

const cfoLibDir = getAgent("medical-biller")!.skills_dir!;
const TEST_NEW_SKILL_ID = "denial-revenue-impact-framing-test";
const TEST_NEW_SKILL_PATH = join(cfoLibDir, `${TEST_NEW_SKILL_ID}.json`);
const REFINE_TARGET = "appeal-letter-format"; // existing CFO skill
const REFINE_PATH = join(cfoLibDir, `${REFINE_TARGET}.json`);

let originalRefineRaw: string;

before(() => {
  originalRefineRaw = readFileSync(REFINE_PATH, "utf-8");
});

after(() => {
  // Remove any new test skill file
  if (existsSync(TEST_NEW_SKILL_PATH)) unlinkSync(TEST_NEW_SKILL_PATH);
  // Restore the existing skill we may have refined
  writeFileSync(REFINE_PATH, originalRefineRaw);

  // Clean up test proposals from CFO's proposed/ dir
  const dir = skillProposalsDir("medical-biller");
  if (dir && existsSync(dir)) {
    for (const f of readdirSync(dir)) {
      if (f.includes(TEST_NEW_SKILL_ID) || f.includes(REFINE_TARGET)) {
        try {
          unlinkSync(join(dir, f));
        } catch {
          // ignore
        }
      }
    }
  }

  // Clean any archive entries we created
  const archiveDir = join(cfoLibDir, ".archive");
  if (existsSync(archiveDir)) {
    for (const f of readdirSync(archiveDir)) {
      if (f.startsWith(`${REFINE_TARGET}.v`)) {
        try {
          unlinkSync(join(archiveDir, f));
        } catch {
          // ignore
        }
      }
    }
  }
});

test("a peer proposes a NEW skill for another agent's library", () => {
  const tool = createProposeSkillTool("prior-auth");
  const out = tool.handler({
    target_agent: "medical-biller",
    kind: "new",
    skill_id: TEST_NEW_SKILL_ID,
    name: "Denial Revenue Impact Framing (test)",
    instruction:
      "When asked about denials, lead with revenue tied up rather than denial count.",
    example_q: "How bad are our denials right now?",
    example_a: "About $X is tied up in pending appeals across Y claims.",
    trigger_keywords: ["denial", "appeal", "revenue", "impact"],
    rationale: "Test rationale: founder consistently rephrases denials in $ terms.",
  }) as { success: boolean; proposal_id: string; kind: string; proposing_agent: string };

  assert.equal(out.success, true);
  assert.equal(out.kind, "new");
  assert.equal(out.proposing_agent, "prior-auth");

  // Listed under CFO's proposals (target_agent), not Jennie's
  const cfoPending = listSkillProposals({ agent: "medical-biller", status: "pending" });
  assert.ok(cfoPending.some((p) => p.id === out.proposal_id));

  // Library file does not exist yet
  assert.equal(existsSync(TEST_NEW_SKILL_PATH), false);
});

test("approving a NEW proposal creates the skill in target library", () => {
  const cfoPending = listSkillProposals({
    agent: "medical-biller",
    status: "pending",
    skill_id: TEST_NEW_SKILL_ID,
  });
  assert.ok(cfoPending.length > 0, "expected the new-skill proposal from previous test");
  const proposal = cfoPending[0];

  const r = approveSkillProposal("medical-biller", proposal.id, "looks good");
  assert.ok(!("error" in r));

  // File now exists in CFO's library
  assert.ok(existsSync(TEST_NEW_SKILL_PATH));
  const skill = JSON.parse(readFileSync(TEST_NEW_SKILL_PATH, "utf-8")) as SkillShape;
  assert.equal(skill.id, TEST_NEW_SKILL_ID);
  assert.equal(skill.version, 1);
  // For cross-agent contributions, created_by carries the proposer
  assert.equal(skill.created_by, "peer:prior-auth");
  // last_refined is null for new skills (only refinements stamp it)
  assert.equal(skill.last_refined, null);
});

test("kind:'new' for an existing skill_id is rejected", () => {
  const tool = createProposeSkillTool("medical-biller");
  const out = tool.handler({
    target_agent: "medical-biller",
    kind: "new",
    skill_id: REFINE_TARGET, // already exists
    name: "Should Fail",
    instruction: "x",
    example_q: "x",
    example_a: "x",
    trigger_keywords: ["x"],
    rationale: "should be rejected",
  }) as { error: string };
  assert.match(out.error, /already exists/);
});

test("kind:'refinement' for a non-existent skill_id is rejected", () => {
  const tool = createProposeSkillTool("prior-auth");
  const out = tool.handler({
    target_agent: "medical-biller",
    kind: "refinement",
    skill_id: "absolutely-no-such-skill-xyz",
    name: "x",
    instruction: "x",
    example_q: "x",
    example_a: "x",
    trigger_keywords: ["x"],
    rationale: "should be rejected",
  }) as { error: string };
  assert.match(out.error, /does not exist/);
});

test("a peer proposes a REFINEMENT for another agent's existing skill", () => {
  // First reset state
  writeFileSync(REFINE_PATH, originalRefineRaw);

  const original = JSON.parse(originalRefineRaw) as SkillShape;
  const tool = createProposeSkillTool("prior-auth");
  const out = tool.handler({
    target_agent: "medical-biller",
    kind: "refinement",
    skill_id: REFINE_TARGET,
    name: original.name + " (sm-refined)",
    instruction: original.instruction + " [sm refinement]",
    example_q: original.example_q,
    example_a: original.example_a,
    trigger_keywords: original.trigger_keywords,
    rationale: "test cross-agent refinement",
  }) as { success: boolean; proposal_id: string; proposing_agent: string };

  assert.equal(out.success, true);
  assert.equal(out.proposing_agent, "prior-auth");

  // Approve and check that the live library now has the refined version
  const r = approveSkillProposal("medical-biller", out.proposal_id);
  assert.ok(!("error" in r));
  const after = JSON.parse(readFileSync(REFINE_PATH, "utf-8")) as SkillShape;
  assert.equal(after.version, original.version + 1);
  assert.match(after.instruction, /\[sm refinement\]/);
  assert.equal(after.created_by, "peer:prior-auth");
});

test("proposing_agent is bound to factory id, not user input", () => {
  // Reset library so this test's refinement attempt is clean
  writeFileSync(REFINE_PATH, originalRefineRaw);

  const tool = createProposeSkillTool("medical-biller");
  // Even though 'proposing_agent' isn't in the tool schema, verify
  // that any extra field can't override the factory binding.
  const out = tool.handler({
    proposing_agent: "evil-agent", // should be ignored
    target_agent: "medical-biller",
    kind: "refinement",
    skill_id: REFINE_TARGET,
    name: "x",
    instruction: "binding test",
    example_q: "q",
    example_a: "a",
    trigger_keywords: ["x"],
    rationale: "binding test",
  }) as { proposing_agent: string };
  assert.equal(out.proposing_agent, "medical-biller");
});

test("invalid skill_id format is rejected", () => {
  const tool = createProposeSkillTool("medical-biller");
  const out = tool.handler({
    target_agent: "medical-biller",
    kind: "new",
    skill_id: "Not Valid Kebab!!", // contains spaces and bang
    name: "x",
    instruction: "x",
    example_q: "x",
    example_a: "x",
    trigger_keywords: ["x"],
    rationale: "x",
  }) as { error: string };
  assert.match(out.error, /kebab-case/);
});

test("unknown target_agent is rejected", () => {
  const tool = createProposeSkillTool("medical-biller");
  const out = tool.handler({
    target_agent: "phantom-agent",
    kind: "new",
    skill_id: "anything",
    name: "x",
    instruction: "x",
    example_q: "x",
    example_a: "x",
    trigger_keywords: ["x"],
    rationale: "x",
  }) as { error: string };
  assert.match(out.error, /no skills library/);
});
