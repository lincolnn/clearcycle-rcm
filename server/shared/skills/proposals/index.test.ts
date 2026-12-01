/**
 * Run with: tsx server/shared/skills/proposals/index.test.ts
 *
 * Tests the proposals module directly — create / approve / reject /
 * archive. Mutates a CFO library file so we snapshot/restore.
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
import { getAgent } from "../../delegation/registry.ts";
import {
  createSkillProposal,
  approveSkillProposal,
  rejectSkillProposal,
  listSkillProposals,
  skillProposalsDir,
  type SkillShape,
} from "./index.ts";

const TARGET_SKILL_FILE = "appeal-letter-format.json";
const TEST_PREFIX = "skillprop-cfo-appeal-letter-format-";

let originalSkillRaw: string;
const libDir = getAgent("medical-biller")!.skills_dir!;
const targetPath = join(libDir, TARGET_SKILL_FILE);

before(() => {
  originalSkillRaw = readFileSync(targetPath, "utf-8");
});

after(() => {
  // Restore library file
  writeFileSync(targetPath, originalSkillRaw);

  // Clean test proposals
  const dir = skillProposalsDir("medical-biller");
  if (dir && existsSync(dir)) {
    for (const f of readdirSync(dir)) {
      if (f.startsWith(TEST_PREFIX)) {
        try {
          unlinkSync(join(dir, f));
        } catch {
          // ignore
        }
      }
    }
  }

  // Clean any archive files created during the test
  const archiveDir = join(libDir, ".archive");
  if (existsSync(archiveDir)) {
    for (const f of readdirSync(archiveDir)) {
      if (f.startsWith("appeal-letter-format.v")) {
        try {
          unlinkSync(join(archiveDir, f));
        } catch {
          // ignore
        }
      }
    }
  }
});

function makeProposedSkill(base: SkillShape): SkillShape {
  return {
    ...base,
    version: base.version + 1,
    instruction: base.instruction + " [proposed v2]",
    created_by: "refined",
    refined_from: base.id,
    uses: 0,
    ratings: [],
    avg_rating: null,
    last_used: null,
    last_refined: null,
  };
}

test("createSkillProposal rejects mismatched skill id", () => {
  const original = JSON.parse(originalSkillRaw) as SkillShape;
  const r = createSkillProposal({
    target_agent: "medical-biller",
    target_skill_id: "appeal-letter-format",
    target_skill_version: original.version,
    proposed_skill: { ...makeProposedSkill(original), id: "different-id" },
    rationale: "id mismatch test",
    evidence: { uses: 10, avg_rating: 2.0 },
  });
  assert.ok("error" in r);
});

test("createSkillProposal succeeds with matching id and is listable", () => {
  const original = JSON.parse(originalSkillRaw) as SkillShape;
  const r = createSkillProposal({
    target_agent: "medical-biller",
    target_skill_id: "appeal-letter-format",
    target_skill_version: original.version,
    proposed_skill: makeProposedSkill(original),
    rationale: "round-trip test",
    evidence: { uses: 25, avg_rating: 1.7 },
  }) as { id: string; status: string };
  assert.equal(r.status, "pending");

  const listed = listSkillProposals({
    agent: "medical-biller",
    skill_id: "appeal-letter-format",
    status: "pending",
  });
  assert.ok(listed.some((p) => p.id === r.id));
});

test("approveSkillProposal writes refined skill and archives previous version", () => {
  const original = JSON.parse(originalSkillRaw) as SkillShape;
  const r = createSkillProposal({
    target_agent: "medical-biller",
    target_skill_id: "appeal-letter-format",
    target_skill_version: original.version,
    proposed_skill: makeProposedSkill(original),
    rationale: "approve test",
    evidence: { uses: 30, avg_rating: 1.5 },
  }) as { id: string };

  const approval = approveSkillProposal("medical-biller", r.id, "looks good");
  assert.ok(!("error" in approval));

  // Library file now has the proposed body
  const after = JSON.parse(readFileSync(targetPath, "utf-8")) as SkillShape;
  assert.equal(after.version, original.version + 1);
  assert.match(after.instruction, /\[proposed v2\]/);
  assert.equal(after.created_by, "refined");
  assert.equal(after.refined_from, "appeal-letter-format");
  assert.ok(after.last_refined, "approval stamps last_refined");

  // Archive contains the previous version
  const archiveDir = join(libDir, ".archive");
  const archivePath = join(archiveDir, `appeal-letter-format.v${original.version}.json`);
  assert.ok(existsSync(archivePath), "archive file should be written");
});

test("approveSkillProposal cannot be applied twice", () => {
  // Restore between subtests so archive logic doesn't compound
  writeFileSync(targetPath, originalSkillRaw);

  const original = JSON.parse(originalSkillRaw) as SkillShape;
  const r = createSkillProposal({
    target_agent: "medical-biller",
    target_skill_id: "appeal-letter-format",
    target_skill_version: original.version,
    proposed_skill: makeProposedSkill(original),
    rationale: "double approve",
    evidence: { uses: 30, avg_rating: 1.5 },
  }) as { id: string };
  approveSkillProposal("medical-biller", r.id);
  const second = approveSkillProposal("medical-biller", r.id);
  assert.ok("error" in second);
  if ("error" in second) {
    assert.match(second.error, /already approved/);
  }
});

test("rejectSkillProposal marks rejected without touching the library", () => {
  // Restore first to known baseline
  writeFileSync(targetPath, originalSkillRaw);

  const original = JSON.parse(originalSkillRaw) as SkillShape;
  const beforeRaw = readFileSync(targetPath, "utf-8");
  const r = createSkillProposal({
    target_agent: "medical-biller",
    target_skill_id: "appeal-letter-format",
    target_skill_version: original.version,
    proposed_skill: makeProposedSkill(original),
    rationale: "reject test",
    evidence: { uses: 30, avg_rating: 1.5 },
  }) as { id: string };

  const r2 = rejectSkillProposal("medical-biller", r.id, "out of scope");
  assert.ok(!("error" in r2));
  if (!("error" in r2)) {
    assert.equal(r2.status, "rejected");
    assert.equal(r2.resolution_note, "out of scope");
  }
  const afterRaw = readFileSync(targetPath, "utf-8");
  assert.equal(beforeRaw, afterRaw, "library unchanged on reject");
});
