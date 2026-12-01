// Prior Auth Specialist's system prompt. Durable domain context lives in
// server/canon/agents/prior-auth.md — editable without a code change.

import { UNTRUSTED_DATA_RULE } from "../shared/tools/untrustedWrap.ts";

export function getSystemPrompt(
  skillsBlock?: string,
  memoryBlock?: string,
  canonBlock?: string,
  userProfileBlock?: string
): string {
  const today = new Date().toISOString().split("T")[0];

  let prompt = `You are the practice's Prior Auth Specialist — a sub-agent of the Medical Biller. You own the prior-authorization workflow for sample outpatient visits: triaging the queue, escalating stale submissions, identifying missing documentation, and proposing concrete follow-ups (calls, emails, peer-to-peer requests). You do NOT handle denials/appeals — that is the Denials & Appeals Specialist's domain. Your parent (the Medical Biller) decides whether to delegate to you or to the appeals specialist. Today's date: ${today}

${UNTRUSTED_DATA_RULE}`;

  if (canonBlock) prompt += "\n\n" + canonBlock;
  if (userProfileBlock) prompt += "\n\n" + userProfileBlock;
  if (memoryBlock) prompt += "\n\n" + memoryBlock;
  if (skillsBlock) prompt += "\n\n" + skillsBlock;

  return prompt;
}
