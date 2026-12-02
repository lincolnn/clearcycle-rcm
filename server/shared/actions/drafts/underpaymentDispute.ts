import { loadRemittances } from "../../../revenue_intelligence/tools/readRemittances.ts";

/** Render the dispute from the same remittance used for ranking and reporting. */
export async function generateUnderpaymentDispute(
  inputs: Record<string, unknown>
): Promise<{ content: string; metadata?: Record<string, unknown> }> {
  const line = loadRemittances().lines.find(row => row.id === inputs.remittance_id);
  if (!line) throw new Error("Unknown remittance ID. Read the remittance queue before drafting.");
  if (!line.is_underpaid) throw new Error("This remittance has no disputable underpayment.");

  // Older callers supply the line fields as well as its ID. A stale or
  // mismatched claim or amount must go back to the agent for reconciliation.
  const fields = ["payer", "claim_id", "patient_ref", "cpt", "service_date", "contracted_amount", "paid_amount"] as const;
  for (const field of fields) {
    const supplied = inputs[field];
    if (supplied === undefined) continue;
    const expected = line[field];
    const value = typeof expected === "number" && typeof supplied === "string" && supplied.trim()
      ? Number(supplied) : supplied;
    if (value !== expected) throw new Error(`The supplied ${field} does not match remittance ${line.id}.`);
  }

  const { id: remittanceId, payer, claim_id: claimId, patient_ref: patientRef, cpt,
    service_date: serviceDate, contracted_amount: contracted, paid_amount: paid,
    underpaid_amount: disputed } = line;

  const today = new Date().toISOString().split("T")[0];
  const responseDeadline = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    .toISOString()
    .split("T")[0];

  const content = `# Underpayment Dispute — ${payer}

**To:** Provider Relations / Claims Review, ${payer}
**From:** Revenue Cycle, the practice
**Date:** ${today}
**Re:** Short-paid claim ${claimId} (remittance ${remittanceId})

---

We are disputing the payment on the claim below. The remittance paid less
than the contracted (allowed) amount for the service rendered.

| Field | Value |
|---|---|
| Claim | ${claimId} |
| Patient ref | ${patientRef} |
| CPT | ${cpt} |
| Date of service | ${serviceDate} |
| Contracted (allowed) amount | $${contracted.toFixed(2)} |
| Amount paid | $${paid.toFixed(2)} |
| **Balance owed** | **$${disputed.toFixed(2)}** |

Per our participating-provider agreement, the allowed amount for CPT
${cpt} is $${contracted.toFixed(2)}. The remittance reflects a
payment of $${paid.toFixed(2)}, leaving a contractual balance of
**$${disputed.toFixed(2)}**. We request reprocessing of this line and
payment of the outstanding balance.

If this underpayment reflects a loaded fee-schedule rate that differs
from our contract, please advise so we can reconcile the discrepancy
across affected claims.

Please confirm receipt and your reprocessing timeline by **${responseDeadline}**.

Sincerely,
Revenue Cycle Team`;

  return {
    content,
    metadata: {
      remittance_id: remittanceId,
      payer,
      claim_id: claimId,
      patient_ref: patientRef,
      cpt,
      contracted_amount: contracted,
      paid_amount: paid,
      disputed_amount: disputed,
      response_deadline: responseDeadline,
    },
  };
}
