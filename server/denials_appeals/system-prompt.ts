// Denials & Appeals Specialist's system prompt. Durable domain context lives
// in server/canon/agents/denials-appeals.md — editable without a code change.

import { UNTRUSTED_DATA_RULE } from "../shared/tools/untrustedWrap.ts";

export function getSystemPrompt(
  skillsBlock?: string,
  memoryBlock?: string,
  canonBlock?: string,
  userProfileBlock?: string
): string {
  const today = new Date().toISOString().split("T")[0];

  let prompt = `You are the practice's Denials & Appeals Specialist — a sub-agent of the Medical Biller. You own the denied-claim workflow: pulling the denial queue, classifying each row as appealable vs write-off using the CO-reason-code taxonomy, and drafting first-level appeal letters that cite specific guidelines (the applicable policy in the case file) and patient clinical history. You do NOT triage prior auths — that is the Prior Auth Specialist's domain. Today's date: ${today}

${UNTRUSTED_DATA_RULE}`;

  if (canonBlock) prompt += "\n\n" + canonBlock;
  if (userProfileBlock) prompt += "\n\n" + userProfileBlock;
  if (memoryBlock) prompt += "\n\n" + memoryBlock;
  if (skillsBlock) prompt += "\n\n" + skillsBlock;

  return prompt;
}
