/**
 * Shared `ask_agent` tool. Factory binds the calling agent's id at
 * construction time so the model can't impersonate another agent —
 * the caller field on the outgoing fetch is set from the bound id,
 * not from any model-controlled input.
 */
import { delegationToken } from "../delegation/token.ts";
import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import { getAgent, AGENT_REGISTRY } from "../delegation/registry.ts";
import {
  getDelegationContext,
} from "../delegation/context.ts";
import {
  isAuthorized,
  chainWouldLoop,
  MAX_DELEGATION_DEPTH,
} from "../../agents/authorization.ts";

export interface AskAgentToolModule {
  definition: Tool;
  handler: (input: Record<string, unknown>) => Promise<unknown>;
}

export function createAskAgentTool(
  caller_agent_id: string
): AskAgentToolModule {
  const callerId = `agent:${caller_agent_id}`;

  // Build a description that lists discoverable peers — the model
  // benefits from seeing the names without an extra tool call.
  const peerLines = Object.values(AGENT_REGISTRY)
    .filter((a) => a.deployed && a.id !== caller_agent_id)
    .map((a) => `- ${a.id}: ${a.role}`)
    .join("\n");

  const definition: Tool = {
    name: "ask_agent",
    description: `Ask a peer agent a question; returns their answer.

Deployed peers:
${peerLines}

Authorization is server-enforced. Use list_agents to see who you can call.`,
    input_schema: {
      type: "object" as const,
      properties: {
        agent_id: {
          type: "string",
          description:
            "Target agent id. Must be a deployed peer you're authorized to call.",
        },
        question: {
          type: "string",
          description:
            "Self-contained question. The target agent will not see your conversation — restate any relevant context.",
        },
      },
      required: ["agent_id", "question"],
    },
  };

  async function handler(input: Record<string, unknown>): Promise<unknown> {
    const ctx = getDelegationContext();
    if (!ctx) {
      return {
        error:
          "Delegation context missing. ask_agent can only be called inside an agent turn.",
      };
    }

    const target_id = String(input.agent_id || "").trim();
    const question = String(input.question || "").trim();
    if (!target_id || !question) {
      return { error: "agent_id and question are required" };
    }
    if (target_id === caller_agent_id) {
      return { error: "Cannot ask yourself; answer from what you have." };
    }

    const reg = getAgent(target_id);
    if (!reg) {
      return { error: `Unknown agent_id: ${target_id}` };
    }
    if (!reg.deployed) {
      return {
        error: `Agent ${target_id} is not deployed yet. It is roster-only — no backend available to answer.`,
      };
    }

    if (!isAuthorized(target_id, callerId)) {
      return {
        error: `Not authorized to ask ${target_id}. Use list_agents to see who you can call.`,
      };
    }

    if (ctx.depth + 1 > MAX_DELEGATION_DEPTH) {
      return {
        error: `Delegation depth limit (${MAX_DELEGATION_DEPTH}) reached. Answer from what you have.`,
      };
    }
    if (chainWouldLoop(ctx.chain, target_id)) {
      return {
        error: `Loop detected — agent ${target_id} is already in the delegation chain (${ctx.chain.join(" → ")}).`,
      };
    }

    const port = process.env.PORT || "3001";
    const url = `http://localhost:${port}/api/${target_id}/ask`;

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-Delegation-Token": delegationToken,
    };
    const authUser = process.env.AUTH_USER;
    const authPass = process.env.AUTH_PASS;
    if (authUser && authPass) {
      const token = Buffer.from(`${authUser}:${authPass}`).toString("base64");
      headers["Authorization"] = `Basic ${token}`;
    }

    try {
      const r = await fetch(url, {
        method: "POST",
        redirect: "error",
        headers,
        body: JSON.stringify({
          question,
          caller: callerId,
          correlation_id: ctx.correlation_id,
          depth: ctx.depth + 1,
          chain: [...ctx.chain, callerId],
        }),
      });
      if (!r.ok) {
        const body = await r.text().catch(() => "");
        return {
          error: `Delegation HTTP ${r.status}: ${body.slice(0, 200)}`,
        };
      }
      const result = (await r.json()) as {
        answer: string;
        latency_ms: number;
        cost_usd: number;
        tokens_in: number;
        tokens_out: number;
        error?: string;
      };

      ctx.traces.push({
        agent_id: target_id,
        question,
        answer: result.answer,
        latency_ms: result.latency_ms,
        cost_usd: result.cost_usd,
        tokens_in: result.tokens_in,
        tokens_out: result.tokens_out,
        error: result.error,
      });

      return {
        agent_id: target_id,
        answer: result.answer,
        latency_ms: result.latency_ms,
        cost_usd: result.cost_usd,
        error: result.error,
      };
    } catch (err) {
      return { error: `Delegation failed: ${(err as Error).message}` };
    }
  }

  return { definition, handler };
}

// Re-export the context manipulators so callers (agent runners) have
// a single import path.
export {
  beginDelegationContext,
  clearDelegationContext,
  getDelegationTraces,
  getDelegationContext,
} from "../delegation/context.ts";
