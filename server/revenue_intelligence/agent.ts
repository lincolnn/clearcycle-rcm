import { toolDefinitions, executeTool } from "./tools/index.ts";
import { getSystemPrompt } from "./system-prompt.ts";
import { matchSkills } from "./skills/index.ts";
import {
  runAgentLoop,
  type AgentSpec,
  type AskOptions,
  type AskResult,
} from "../shared/agent/loop.ts";

export type { AskResult };

const SPEC: AgentSpec = {
  agent_id: "revenue-intelligence",
  toolDefinitions,
  executeTool,
  matchSkills,
  getSystemPrompt,
};

export function runAgentAsk(
  question: string,
  opts: AskOptions
): Promise<AskResult> {
  return runAgentLoop(SPEC, question, opts);
}
