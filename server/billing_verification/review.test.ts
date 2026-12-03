import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { draft, eligibilityResponse, encounter } from "./demo.ts";
import { checkCoverage, checkProvider, runReview } from "./review.ts";

test("replay DEMO-DEN-03 before submission and after billing corrects the field", () => {
  const history = JSON.parse(readFileSync(new URL("../medical_biller/fixtures/denials.json", import.meta.url), "utf8"));
  const denial = history.denials.find((row: { id: string }) => row.id === "DEMO-DEN-03");
  assert.equal(denial.reason_text, "Rendering provider identifier omitted.");
  const original = runReview("pre-submission", { case_id: denial.id });
  assert.equal(original.claim_id, denial.claim_id);
  assert.equal(original.status, "needs_review");
  const issues = original.checks?.filter(check => check.status === "needs_review");
  assert.deepEqual(issues?.map(check => check.field), ["rendering_provider_id"]);
  assert.deepEqual(issues?.[0].evidence, ["DEMO-JUNIPER-R1", encounter.id]);
  assert.match(issues?.[0].next_step ?? "", /Billing staff/);
  const fixed = runReview("pre-submission", { case_id: denial.claim_id, revision: "corrected" });
  assert.equal(fixed.status, "passed_scoped_checks");
  assert.equal(draft.rendering_provider_id, "");
  assert.equal(checkProvider({ ...draft, rendering_provider_id: "wrong" }, encounter).status, "needs_review");
});

test("eligibility requires matching usable payer evidence", () => {
  assert.equal(runReview("eligibility-verification", { case_id: draft.claim_id }).checks?.length, 1);
  assert.equal(checkCoverage(draft, eligibilityResponse).status, "passed");
  for (const response of [null, { ...eligibilityResponse, errors: ["unavailable"] }, { ...eligibilityResponse, active: false }]) {
    assert.equal(checkCoverage(draft, response).status, "needs_review");
  }
  for (const field of ["payer", "member", "service", "service_date"]) {
    assert.match(checkCoverage(draft, { ...eligibilityResponse, [field]: "different" }).observed, new RegExp(field));
  }
});

test("unavailable claims and revisions do not get a verdict", () => {
  assert.ok(runReview("pre-submission", { case_id: "unknown" }).error);
  assert.ok(runReview("pre-submission", { case_id: draft.claim_id, revision: "other" }).error);
});
