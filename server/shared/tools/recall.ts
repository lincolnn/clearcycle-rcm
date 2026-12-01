/**
 * Shared `recall` tool. Factory binds the handler to a specific
 * agent_id so the search is automatically scoped to entries this
 * agent is allowed to see (shared + own-scope).
 */
import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import { search, type MemoryKind } from "../memory/index.ts";

export interface RecallToolModule {
  definition: Tool;
  handler: (input: Record<string, unknown>) => unknown;
}

export function createRecallTool(agent_id: string): RecallToolModule {
  const definition: Tool = {
    name: "recall",
    description:
      "Search memory you can see (all shared entries + your private ones). Use for older context not in your prompt, or to filter by kind/agent/keyword. Returns ids you can update via remember.",
    input_schema: {
      type: "object" as const,
      properties: {
        query: {
          type: "string",
          description: "Free-text keywords to match against title, body, tags",
        },
        kind: {
          type: "string",
          enum: ["decision", "thread", "fact", "person", "commitment", "observation"],
          description: "Filter by entry kind",
        },
        agent: {
          type: "string",
          description:
            "Filter to entries that list this agent in related_agents (different from scope — this is a tag, not a permission)",
        },
        limit: {
          type: "number",
          description: "Max entries to return (default 10)",
        },
      },
    },
  };

  function handler(input: Record<string, unknown>) {
    const results = search({
      query: input.query as string | undefined,
      kind: input.kind as MemoryKind | undefined,
      agent: input.agent as string | undefined,
      limit: input.limit as number | undefined,
      scope_for: agent_id,
    });
    return {
      count: results.length,
      entries: results,
    };
  }

  return { definition, handler };
}
