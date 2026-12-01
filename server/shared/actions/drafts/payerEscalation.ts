import { getDenialMetrics, getReimbursementRates } from "../../mock-data.ts";

export async function generatePayerEscalation(inputs: Record<string, unknown>) {
  const payer = (inputs.payer as string) || "Juniper Sample Plan";
  const issueType = (inputs.issue_type as string) || "high_denial_rate";
  const contactName = (inputs.contact_name as string) || "Provider Relations Team";
  const urgency = (inputs.urgency as string) || "high";

  const denials = getDenialMetrics(undefined, payer) as Record<string, unknown>;
  const rates = getReimbursementRates(payer);
  const payerRates = Array.isArray(rates) ? rates[0] : null;

  const denialRate = denials.denial_rate_pct ?? 0;
  const denialValue = denials.value ?? 0;
  const denialCount = denials.count ?? 0;

  const responseDeadline = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000)
    .toISOString()
    .split("T")[0];

  const content = `# Payer Escalation — ${payer}

**To:** ${contactName}, ${payer}
**From:** the practice, Finance Department
**Date:** ${new Date().toISOString().split("T")[0]}
**Re:** ${issueType === "high_denial_rate" ? "Elevated Denial Rate Requiring Resolution" : "Contract Performance Issue"}
**Urgency:** ${urgency.toUpperCase()}

---

Dear ${contactName},

We are writing to formally escalate a concern regarding the current denial rate for the practice claims processed by ${payer}.

## Issue Summary

Our data shows a **${denialRate}% denial rate** for ${payer} claims, resulting in:
- **${denialCount} denied claims** in the most recent reporting period
- **$${Number(denialValue).toLocaleString()} in denied value**

${payerRates ? `Sample allowance for CPT ${payerRates.cpt_codes[0].code}: $${payerRates.cpt_codes[0].rate}` : ""}

## Requested review

Please compare the disputed lines to the applicable agreement and identify any documentation needed for reconsideration.

## Response Requested

We request a written response by **${responseDeadline}** confirming receipt of this escalation and outlining your remediation plan. If we do not receive a response, we will escalate to our account executive and consider contract review options.

Sincerely,
Revenue Cycle Department`;

  return {
    content,
    metadata: {
      payer,
      issue_type: issueType,
      denial_rate: denialRate,
      denied_value: denialValue,
      response_deadline: responseDeadline,
      urgency,
    },
  };
}
