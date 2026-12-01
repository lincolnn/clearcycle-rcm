/**
 * Cross-agent skill proposal tool. An agent uses this when it has
 * observed a peer struggle with a recurring pattern and wants to
 * contribute a skill to that peer's library.
 *
 * Two modes via `kind`:
 *   - "new"        — add a brand-new skill to target_agent's library
 *   - "refinement" — replace an existing skill (use `target_skill_id`
 *                    of the skill to refine; version is read live)
 *
 * The proposing_agent is bound at factory construction so the model
 * can't claim another agent proposed the change. Proposals land as
 * pending records in the target agent's library/../proposed/. The
 * founder approves before promotion.
 *
 * Refinement proposals are equivalent to what the nightly auto-refine
 * job produces, but originated from a peer rather than the agent
 * itself. Same approval flow.
 */
import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import { readFileSync, existsSync } from "fs";
import { join } from "path";
import { getAgent } from "../delegation/registry.ts";
import {
  createSkillProposal,
  type SkillShape,
  type SkillProposalKind,
} from "../skills/proposals/index.ts";

export interface ProposeSkillToolModule {
  definition: Tool;
  handler: (input: Record<string, unknown>) => unknown;
}

export function createProposeSkillTool(
  proposing_agent_id: string
): ProposeSkillToolModule {
  const definition: Tool = {
    name: "propose_skill",
    description:
      "Propose a skill for an agent's library. kind:'new' adds, kind:'refinement' rewrites. Lands as pending for founder approval. Use only for clear, recurring patterns; one-off observations belong in 'remember'.",
    input_schema: {
      type: "object" as const,
      properties: {
        target_agent: {
          type: "string",
          description:
            "Which agent's library to contribute to (e.g. 'cfo', 'sales-manager', 'medical-biller', or your own id).",
        },
        kind: {
          type: "string",
          enum: ["new", "refinement"],
          description:
            "'new' adds a skill that doesn't exist; 'refinement' replaces an existing one. The tool will check and reject if you got this wrong.",
        },
        skill_id: {
          type: "string",
          description:
            "Stable kebab-case id (e.g. 'denial-revenue-impact-framing'). For refinement, must match an existing library entry. For new, must NOT match.",
        },
        name: {
          type: "string",
          description: "Human-readable name (e.g. 'Denial Revenue Impact Framing').",
        },
        instruction: {
          type: "string",
          description:
            "The actual guidance — how the target agent should respond when this skill matches. One concise paragraph or short numbered list.",
        },
        example_q: {
          type: "string",
          description: "An example user/peer question this skill addresses.",
        },
        example_a: {
          type: "string",
          description: "An example answer demonstrating the instruction in action.",
        },
        trigger_keywords: {
          type: "array",
          items: { type: "string" },
          description:
            "Lowercase keywords that should fire this skill. Pick 4-8 distinctive terms.",
        },
        rationale: {
          type: "string",
          description:
            "Why this proposal — what pattern you observed and why this skill helps. The founder reads this when deciding to approve.",
        },
      },
      required: [
        "target_agent",
        "kind",
        "skill_id",
        "name",
        "instruction",
        "example_q",
        "example_a",
        "trigger_keywords",
        "rationale",
      ],
    },
  };

  function handler(input: Record<string, unknown>) {
    const target_agent = String(input.target_agent || "").trim();
    const kind = (input.kind === "new" ? "new" : "refinement") as SkillProposalKind;
    const skill_id = String(input.skill_id || "").trim();

    if (!target_agent) return { error: "target_agent is required" };
    if (!skill_id || !/^[a-z0-9-]+$/.test(skill_id)) {
      return {
        error: "skill_id must be lowercase kebab-case ([a-z0-9-]+)",
      };
    }

    const targetReg = getAgent(target_agent);
    if (!targetReg?.skills_dir) {
      return {
        error: `target_agent ${target_agent} has no skills library configured in the registry`,
      };
    }

    // For refinement, read the existing version so we can stamp
    // target_skill_version and increment for the proposal.
    let target_skill_version = 0;
    let existingSkill: SkillShape | null = null;
    const libPath = join(targetReg.skills_dir, `${skill_id}.json`);
    if (existsSync(libPath)) {
      try {
        existingSkill = JSON.parse(readFileSync(libPath, "utf-8")) as SkillShape;
        target_skill_version = existingSkill.version;
      } catch {
        // fall through; createSkillProposal will surface the kind mismatch
      }
    }

    const now = new Date().toISOString();
    const proposed_skill: SkillShape = {
      id: skill_id,
      name: String(input.name || skill_id),
      version: kind === "new" ? 1 : target_skill_version + 1,
      status: "active",
      trigger_keywords: Array.isArray(input.trigger_keywords)
        ? (input.trigger_keywords as unknown[]).map(String)
        : [],
      instruction: String(input.instruction || ""),
      example_q: String(input.example_q || ""),
      example_a: String(input.example_a || ""),
      created_at: existingSkill?.created_at ?? now,
      created_by:
        proposing_agent_id === target_agent ? "agent" : `peer:${proposing_agent_id}`,
      refined_from: kind === "refinement" ? skill_id : null,
      uses: 0,
      ratings: [],
      avg_rating: null,
      last_used: null,
      last_refined: null,
    };

    const result = createSkillProposal({
      proposing_agent: proposing_agent_id,
      target_agent,
      kind,
      target_skill_id: skill_id,
      target_skill_version,
      proposed_skill,
      rationale: String(input.rationale || ""),
      evidence: {
        uses: existingSkill?.uses ?? 0,
        avg_rating: existingSkill?.avg_rating ?? null,
        notes:
          proposing_agent_id === target_agent
            ? "self-proposed"
            : `proposed by peer ${proposing_agent_id}`,
      },
    });

    if ("error" in result) return result;

    return {
      success: true,
      proposal_id: result.id,
      kind: result.kind,
      target_agent: result.target_agent,
      proposing_agent: result.proposing_agent,
      status: result.status,
      created_at: result.created_at,
    };
  }

  return { definition, handler };
}
