/**
 * Capability discovery tool. Returns the registry of deployed peers
 * with which ones the caller is authorized to invoke. The model can
 * use this before ask_agent to pick a delegate from data instead of
 * memorized prompt knowledge.
 */
import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import { AGENT_REGISTRY } from "../delegation/registry.ts";
import { allowedTargetsFor } from "../../agents/authorization.ts";

export interface ListAgentsToolModule {
  definition: Tool;
  handler: (input: Record<string, unknown>) => unknown;
}

export function createListAgentsTool(
  caller_agent_id: string
): ListAgentsToolModule {
  const callerId = `agent:${caller_agent_id}`;

  const definition: Tool = {
    name: "list_agents",
    description:
      "List the peer agents you can call. Returns each agent's id, role, deployment status, sample questions they can answer, and whether you're currently authorized to invoke them. Use this before ask_agent if you're unsure who owns a question.",
    input_schema: {
      type: "object" as const,
      properties: {
        deployed_only: {
          type: "boolean",
          description:
            "If true (default), filter to peers with a live backend. Set false to also see roster-only agents.",
        },
      },
    },
  };

  function handler(input: Record<string, unknown>) {
    const deployedOnly = input.deployed_only !== false;
    const allowed = new Set(allowedTargetsFor(callerId));

    const agents = Object.values(AGENT_REGISTRY)
      .filter((a) => a.id !== caller_agent_id)
      .filter((a) => (deployedOnly ? a.deployed : true))
      .map((a) => ({
        id: a.id,
        name: a.name,
        role: a.role,
        deployed: a.deployed,
        can_call: allowed.has(a.id),
        sample_questions: a.sample_questions ?? [],
      }));

    return { caller: caller_agent_id, count: agents.length, agents };
  }

  return { definition, handler };
}
