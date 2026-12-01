import { toolDefinitions, executeTool } from "./tools/index.ts";
import { getSystemPrompt } from "./system-prompt.ts";
import { matchSkills } from "./skills/index.ts";
import {
  runAgentLoop,
  type AgentSpec,
  type AskOptions,
  type AskResult,
} from "../shared/agent/loop.ts";
import {
  withDelegationContext,
  beginDelegationContext,
  clearDelegationContext,
} from "../shared/delegation/context.ts";

export type { AskResult };

const SPEC: AgentSpec = {
  agent_id: "medical-biller",
  toolDefinitions,
  executeTool,
  matchSkills,
  getSystemPrompt,
};

export function runAgentAsk(
  question: string,
  opts: AskOptions & { chain?: string[] }
): Promise<AskResult> {
  return withDelegationContext(async () => {
    // Open a delegation context so ask_agent calls in this turn can
    // propagate correlation ids, enforce depth/loop limits, and record
    // sub-delegation traces. The chain that arrived in the request body
    // is honored if present so loop detection sees the full history.
    const inheritedChain = Array.isArray(opts.chain) ? opts.chain : undefined;
    beginDelegationContext(opts.correlation_id, opts.caller, inheritedChain).depth =
      opts.depth;
    try {
      return await runAgentLoop(SPEC, question, opts);
    } finally {
      clearDelegationContext();
    }
  });
}
