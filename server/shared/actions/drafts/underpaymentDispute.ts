/**
 * draft_underpayment_dispute — used by the Revenue Intelligence agent.
 *
 * Takes a short-paid remittance line and renders a payer dispute letter
 * requesting the contracted balance. Self-contained: the disputed amount
 * is computed from the contracted vs paid figures the caller passes.
 */
const round = (n: number) => Math.round(n * 100) / 100;

export async function generateUnderpaymentDispute(
  inputs: Record<string, unknown>
): Promise<{ content: string; metadata?: Record<string, unknown> }> {
  const remittanceId = String(inputs.remittance_id ?? "—");
  const payer = String(inputs.payer ?? "Unknown payer");
  const claimId = String(inputs.claim_id ?? "—");
  const patientRef = String(inputs.patient_ref ?? "—");
  const cpt = String(inputs.cpt ?? "—");
  const serviceDate = String(inputs.service_date ?? "—");
  const contracted = Number(inputs.contracted_amount ?? 0);
  const paid = Number(inputs.paid_amount ?? 0);
  const disputed = round(Math.max(contracted - paid, 0));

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
| Contracted (allowed) amount | $${round(contracted).toFixed(2)} |
| Amount paid | $${round(paid).toFixed(2)} |
| **Balance owed** | **$${disputed.toFixed(2)}** |

Per our participating-provider agreement, the allowed amount for CPT
${cpt} is $${round(contracted).toFixed(2)}. The remittance reflects a
payment of $${round(paid).toFixed(2)}, leaving a contractual balance of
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
      contracted_amount: round(contracted),
      paid_amount: round(paid),
      disputed_amount: disputed,
      response_deadline: responseDeadline,
    },
  };
}
