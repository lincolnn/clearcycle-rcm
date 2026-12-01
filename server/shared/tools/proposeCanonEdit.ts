/**
 * Shared `propose_canon_edit` tool. Factory binds the proposing
 * agent's id at construction so the model can't claim another agent
 * proposed the change.
 *
 * Proposals land as pending records in server/canon/proposals/. The
 * founder approves or rejects via the dashboard (or directly via the
 * proposals module). Agents do NOT auto-approve.
 */
import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import { createProposal } from "../../canon/proposals/index.ts";

export interface ProposeCanonEditToolModule {
  definition: Tool;
  handler: (input: Record<string, unknown>) => unknown;
}

export function createProposeCanonEditTool(
  caller_agent_id: string
): ProposeCanonEditToolModule {
  const definition: Tool = {
    name: "propose_canon_edit",
    description:
      "Propose an edit to a Company Canon file. Use for durable updates that belong in canon (mission, glossary, process). Lands as pending for founder approval. Use 'remember' instead for one-off facts.",
    input_schema: {
      type: "object" as const,
      properties: {
        target_canon_id: {
          type: "string",
          description:
            "Canon file id (e.g. 'mission', 'glossary', 'agents/cfo'). Must match an existing canon file.",
        },
        proposed_body: {
          type: "string",
          description:
            "The full new body content for the file (everything after the frontmatter). Frontmatter is preserved by the founder gate; you only write body text.",
        },
        reason: {
          type: "string",
          description:
            "Why this edit is needed. One concise paragraph. The founder reads this when deciding whether to approve.",
        },
      },
      required: ["target_canon_id", "proposed_body", "reason"],
    },
  };

  function handler(input: Record<string, unknown>) {
    const result = createProposal({
      proposing_agent: caller_agent_id,
      target_canon_id: String(input.target_canon_id || ""),
      proposed_body: String(input.proposed_body || ""),
      reason: String(input.reason || ""),
    });
    if ("error" in result) {
      return result;
    }
    return {
      success: true,
      proposal_id: result.id,
      status: result.status,
      created_at: result.created_at,
    };
  }

  return { definition, handler };
}
