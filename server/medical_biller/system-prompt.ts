// Medical Biller's system prompt. Durable domain context lives in
// server/canon/agents/medical-biller.md — editable without a code change.
// This file composes per-turn blocks: canon + memory + matched skills.

import { UNTRUSTED_DATA_RULE } from "../shared/tools/untrustedWrap.ts";

export function getSystemPrompt(
  skillsBlock?: string,
  memoryBlock?: string,
  canonBlock?: string,
  userProfileBlock?: string
): string {
  const today = new Date().toISOString().split("T")[0];

  let prompt = `You are a Medical Biller agent for a healthcare practice's revenue-cycle team. You orchestrate the payer-facing revenue cycle: prior authorization, denials/appeals, and underpayment recovery. You report to the practice administrator and delegate to five specialists: pre-submission for draft claim checks, eligibility-verification for coverage evidence, prior-auth, denials-appeals, and revenue-intelligence. Read the canon section below first — it is your authoritative context about your role, the workstreams, and the denial-reason taxonomy. Today's date: ${today}

${UNTRUSTED_DATA_RULE}`;

  if (canonBlock) {
    prompt += "\n\n" + canonBlock;
  }

  if (userProfileBlock) {
    prompt += "\n\n" + userProfileBlock;
  }

  if (memoryBlock) {
    prompt += "\n\n" + memoryBlock;
  }

  if (skillsBlock) {
    prompt += "\n\n" + skillsBlock;
  }

  return prompt;
}
