import type { Server as SocketIOServer } from "socket.io";
import { getDenialMetrics } from "../../mock-data.ts";
import { generateAppealLetter } from "../drafts/appealLetter.ts";
import { logEvent } from "../actionLog.ts";

interface WorkflowInputs {
  payer?: string;
  month?: string;
  auto_send?: boolean;
}

function emitStep(
  io: SocketIOServer,
  actionId: string,
  step: number,
  status: string,
  message: string
) {
  io.emit("workflow:step", { action_id: actionId, step, status, message });
  logEvent(actionId, "workflow:step", { step, status, message });
}

export async function runDenialAppealWorkflow(
  actionId: string,
  inputs: WorkflowInputs,
  io: SocketIOServer
) {
  const payer = inputs.payer || "Juniper Sample Plan";

  try {
    // Step 1: Pull denied claims
    emitStep(io, actionId, 1, "running", "Pulling denied claims...");
    const denials = getDenialMetrics(inputs.month, payer) as Record<string, unknown>;
    emitStep(io, actionId, 1, "completed", `Found ${denials.count || 0} denied claims for ${payer}`);

    // Step 2: Group by denial reason code
    emitStep(io, actionId, 2, "running", "Grouping by denial reason code...");
    const byReason = (denials.by_reason_code as Array<{ code: string; reason: string; count: number }>) || [];
    emitStep(
      io,
      actionId,
      2,
      "completed",
      `Grouped into ${byReason.length} reason codes`
    );

    // Step 3: Draft appeal letters per group
    emitStep(io, actionId, 3, "running", "Drafting appeal letters...");
    const letters = [];
    for (const reason of byReason.slice(0, 3)) {
      const letter = await generateAppealLetter({
        payer,
        denial_reason_code: reason.code,
        claims: [`DEMO-CLAIM-${reason.code}-001`, `DEMO-CLAIM-${reason.code}-002`],
      });
      letters.push({ reason_code: reason.code, letter });
    }
    emitStep(io, actionId, 3, "completed", `Drafted ${letters.length} appeal letters`);

    emitStep(io, actionId, 4, "paused", "Drafts prepared for biller review.");
    return {
      success: true,
      status: "awaiting_review",
      letters_drafted: letters.length,
      letters,
      total_denied_value: denials.value ?? 0,
    };
  } catch (err) {
    const failStep = 0; // Unknown step
    emitStep(io, actionId, failStep, "failed", `Workflow error: ${err}`);
    throw err;
  }
}
