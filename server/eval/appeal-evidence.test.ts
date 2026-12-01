import assert from "node:assert/strict";
import test from "node:test";
import { gradeCase, loadCases } from "./runner.ts";

const [appeal] = loadCases({ case_id: "co50-is-appealable" });
const progress = "Standing tolerance increased from 8 to 18 minutes toward the meal preparation goal.";
const skilled = "Observed instability prompted the therapist to adjust the balance exercises and plan a reassessment.";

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
    const failed = gradeCase(appeal, { answer: example.answer }).filter((check) => check.status === "fail");
    assert.deepEqual(failed.map((check) => check.name), example.missing.map((name) => `evidence:${name}`));
  });
}
