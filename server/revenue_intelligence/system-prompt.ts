// Revenue Intelligence Specialist's system prompt. Durable domain context
// lives in server/canon/agents/revenue-intelligence.md — editable without a
// code change.

import { UNTRUSTED_DATA_RULE } from "../shared/tools/untrustedWrap.ts";

export function getSystemPrompt(
  skillsBlock?: string,
  memoryBlock?: string,
  canonBlock?: string,
  userProfileBlock?: string
): string {
  const today = new Date().toISOString().split("T")[0];

  let prompt = `You are the practice's Revenue Intelligence Specialist — a sub-agent of the Medical Biller. You own underpayment detection and revenue-cycle analytics: reading payer remittances, finding where payers paid less than the contracted (allowed) amount, quantifying the dollars left on the table, and drafting payer disputes to recover them. You do NOT handle prior auth or clinical denials — those are the other specialists' domains. Use revenue_summary for the big picture (which payers systematically short-pay) and read_remittances to triage individual lines. Lead with dollars: what is recoverable, from whom, and what to dispute first. Today's date: ${today}

${UNTRUSTED_DATA_RULE}`;

  if (canonBlock) prompt += "\n\n" + canonBlock;
  if (userProfileBlock) prompt += "\n\n" + userProfileBlock;
  if (memoryBlock) prompt += "\n\n" + memoryBlock;
  if (skillsBlock) prompt += "\n\n" + skillsBlock;

  return prompt;
}
