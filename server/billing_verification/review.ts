import { draft, encounter, eligibilityResponse, requirement } from "./demo.ts";

export const reviewers = ["pre-submission", "eligibility-verification"] as const;
export type Reviewer = typeof reviewers[number];

export function checkProvider(claim: typeof draft, visit: typeof encounter) {
  const actual = claim.rendering_provider_id.trim();
  const matches = Boolean(actual) && actual === visit.rendering_provider_id;
  return {
    field: "rendering_provider_id",
    status: matches ? "passed" : "needs_review",
    evidence: [requirement.id, visit.id],
    requirement: requirement.text,
    observed: actual || "(missing)",
    expected: visit.rendering_provider_id,
    next_step: matches ? null : "Billing staff should verify the rendering provider against the encounter, correct the draft and rerun review.",
  };
}

export function checkCoverage(claim: typeof draft, response: typeof eligibilityResponse | null) {
  const differences = response ? (["member", "payer", "service_date", "service"] as const)
    .filter(field => claim[field] !== response[field]) : [];
  const confirmed = response?.active && !response.errors.length && !differences.length;
  return {
    field: "eligibility",
    status: confirmed ? "passed" : "needs_review",
    evidence: response ? [response.id] : [],
    observed: !response ? "Missing eligibility response" : response.errors.length ? "Payer response contains errors"
      : differences.length ? "Eligibility response differs on " + differences.join(", ")
      : response.active ? "Coverage active for this member, payer, service and date" : "Coverage inactive",
    next_step: confirmed ? null : "Front desk should obtain and verify a matching payer response for the visit.",
  };
}

export function runReview(reviewer: Reviewer, input: Record<string, unknown>) {
  if (input.case_id !== "DEMO-DEN-03" && input.case_id !== draft.claim_id) {
    return { error: "No draft on file for that case or claim." };
  }
  const revision = input.revision ?? "original";
  if (revision !== "original" && revision !== "corrected") return { error: "Unknown draft revision." };
  const claim = revision === "corrected" ? { ...draft, rendering_provider_id: encounter.rendering_provider_id } : draft;
  const coverage = checkCoverage(claim, eligibilityResponse);
  const checks = reviewer === "pre-submission" ? [checkProvider(claim, encounter), coverage] : [coverage];
  return {
    case_id: "DEMO-DEN-03", claim_id: claim.claim_id, revision, source: "fictional practice records",
    status: checks.every(check => check.status === "passed") ? "passed_scoped_checks" : "needs_review",
    checks,
  };
}
