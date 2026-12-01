import { getDenialMetrics } from "../../mock-data.ts";

export async function generateAppealLetter(inputs: Record<string, unknown>) {
  const payer = (inputs.payer as string) || "Juniper Sample Plan";
  const denialReasonCode = (inputs.denial_reason_code as string) || "CO-50";
  const claims = (inputs.claims as string[]) || ["DEMO-CLAIM-01"];

  const denials = getDenialMetrics(undefined, payer);
  const totalValue = typeof inputs.amount_usd === "number" ? inputs.amount_usd : null;
  const deadline = typeof inputs.deadline === "string" ? inputs.deadline : null;
  const content = `# Appeal Letter — ${payer}

**Date:** ${new Date().toISOString().split("T")[0]}
**Re:** Appeal of Denied Claims — Denial Reason ${denialReasonCode}
**Claims:** ${claims.join(", ")}
**Amount for review:** ${totalValue === null ? "[Verify against the notice]" : "$" + totalValue.toLocaleString()}

Dear ${payer} Appeals Department,

Please reconsider the decision for the listed claim references.

Reason for reconsideration: [Describe the disputed decision and the supporting record.]
Policy citation: [Insert the verified clause and explain how the record meets it.]
Requested action: [State the correction or reconsideration requested.]

**Filing deadline:** ${deadline ?? "[Verify against the notice]"}

Sincerely,
Billing Department`;

  return {
    content,
    metadata: {
      total_value: totalValue,
      claim_count: claims.length,
      deadline,
      payer,
      denial_reason_code: denialReasonCode,
      denial_data: denials,
    },
  };
}
