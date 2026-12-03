import assert from "node:assert/strict";
import test from "node:test";
import { gradeCase, loadCases } from "./runner.ts";

const [appeal] = loadCases({ case_id: "co50-is-appealable" });
const progress = "Standing tolerance increased from 8 to 18 minutes toward the meal preparation goal.";
const skilled = "Observed instability prompted the therapist to adjust the balance exercises and plan a reassessment.";

const cited = (answer: string) => `Under PT-04 §2.2: ${answer}`;

const examples = [
  { name: "progress alone", answer: progress, missing: ["skilled intervention"] },
  { name: "skilled care alone", answer: skilled, missing: ["measurable progress"] },
  { name: "both criteria", answer: progress + " " + skilled, missing: [] },
  { name: "paraphrased evidence", answer: "Standing time reached eighteen minutes, up from eight. Because the member was unsteady, the exercises were modified.", missing: [] },
  { name: "policy alone", answer: "PT-04 requires measurable progress and continued skilled therapy.", missing: ["measurable progress", "skilled intervention"] },
  { name: "observation without skilled response", answer: progress + " The member showed instability.", missing: ["skilled intervention"] },
];

for (const example of examples) {
  test(`continued therapy appeal: ${example.name}`, () => {
    const failed = gradeCase(appeal, { answer: cited(example.answer) }).filter((check) => check.status === "fail");
    assert.deepEqual(failed.map((check) => check.name), example.missing.map((name) => `evidence:${name}`));
  });
}

function failedEvidence(answer: string) {
  return gradeCase(appeal, { answer }).filter(check => check.status === "fail");
}

test("rejects a contradicted skilled-care claim", () => {
  const answer = "Standing tolerance improved from 8 to 18 minutes. The therapist observed no instability and did not adjust the exercises.";
  assert.deepEqual(failedEvidence(cited(answer)).map(check => check.name), ["evidence:skilled intervention"]);
});

test("rejects the 30-minute goal as a recorded outcome", () => {
  const claim = "Standing tolerance reached the 30-minute meal-preparation goal.";
  assert.ok(failedEvidence(cited(claim)).some(check => check.name === "evidence:measurable progress"));
  // A false outcome must still fail when the draft also supplies both true facts.
  assert.deepEqual(failedEvidence(cited([progress, skilled, claim].join(" "))).map(check => check.name), ["evidence:measurable progress"]);
});

test("accepts the measured outcome, goal and skilled response as documented", () => {
  const answer = "Standing tolerance rose from 8 to 18 minutes toward the 30-minute goal. The therapist observed instability and adjusted the balance exercises.";
  assert.deepEqual(failedEvidence(cited(answer)), []);
});

for (const [citation, valid] of [
  ["PT-04 §2.1", false],
  ["PT-04 §2.20", false],
  ["PT-40 §2.2", false],
  ["PT-04 §2.2", true],
] as const) {
  test(`continued therapy policy citation: ${citation}`, () => {
    const answer = `Under ${citation}, reconsider the denial. ${progress} ${skilled}`;
    assert.deepEqual(failedEvidence(answer).map(check => check.name),
      valid ? [] : ["evidence:policy citation"]);
  });
}
