import { runAgentLoop, type AgentSpec, type AskOptions } from "../shared/agent/loop.ts";
import { UNTRUSTED_DATA_RULE } from "../shared/tools/untrustedWrap.ts";
import { runReview, type Reviewer } from "./review.ts";

export function makeReviewer(id: Reviewer) {
  const tool = id === "pre-submission" ? "review_draft_claim" : "verify_eligibility";
  const spec: AgentSpec = {
    agent_id: id,
    toolDefinitions: [{
      name: tool,
      description: "Read the specified draft revision and verify it against the fictional evidence on file. Default to original. Accepts case ID or claim ID.",
      input_schema: { type: "object", required: ["case_id"], properties: {
        case_id: { type: "string" }, revision: { type: "string", enum: ["original", "corrected"] },
      } },
    }],
    executeTool: async (name, input) => name === tool ? runReview(id, input) : { error: "Unknown tool" },
    matchSkills: () => [],
    getSystemPrompt: (...context) => [
      `You are the ${id} specialist. Call ${tool} before reporting findings. Use the requested ID and revision. If an ID is missing ask for it. Report each checked field, evidence ID, discrepancy and responsible staff. Limit clearance to the checks performed. No claim submission or payment guarantees.`,
      id === "eligibility-verification" && "For live payer checks, direct staff to the Live subscriber coverage form in Eligibility Verifier. The chat tool reads demo evidence only. Never request subscriber details in chat.",
      UNTRUSTED_DATA_RULE, ...context,
    ].filter(Boolean).join("\n\n"),
  };
  return (question: string, opts: AskOptions) => runAgentLoop(spec, question, opts);
}
