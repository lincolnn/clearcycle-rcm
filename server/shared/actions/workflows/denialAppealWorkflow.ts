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
  const autoSend = inputs.auto_send ?? false;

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

    // Step 4: PAUSE — user reviews drafts
    emitStep(
      io,
      actionId,
      4,
      "paused",
      "Appeal letters ready for review. Check the Action Center to review drafts."
    );
    // In production, this would await user confirmation to continue
    // For MVP, we auto-continue after a brief pause
    await new Promise((r) => setTimeout(r, 1000));
    emitStep(io, actionId, 4, "completed", "Drafts reviewed — continuing workflow");

    // Step 5: Slack alert to #billing-ops
    emitStep(io, actionId, 5, "running", "Sending Slack alert to #billing-ops...");
    const totalValue = (denials.value as number) || 0;
    const claimCount = (denials.count as number) || 0;
    // In production: would call slack_send_message MCP tool
    emitStep(
      io,
      actionId,
      5,
      "completed",
      `Slack alert sent: ${claimCount} denied claims ($${totalValue.toLocaleString()}) — appeal letters drafted`
    );

    // Step 6: Send emails or export PDFs
    emitStep(io, actionId, 6, "running", autoSend ? "Sending appeal emails..." : "Exporting appeal PDFs...");
    if (autoSend) {
      // In production: would call gmail_create_draft + gmail_send_draft MCP tools
      emitStep(io, actionId, 6, "completed", `${letters.length} appeal emails sent`);
    } else {
      emitStep(io, actionId, 6, "completed", `${letters.length} appeal PDFs exported to /exports/`);
    }

    // Step 7: Create DOS tracking entries
    emitStep(io, actionId, 7, "running", "Creating DOS tracking entries...");
    emitStep(
      io,
      actionId,
      7,
      "completed",
      `${letters.length} appeal tracking entries created`
    );

    // Step 8: Schedule 30-day follow-up reminder
    emitStep(io, actionId, 8, "running", "Scheduling 30-day follow-up reminder...");
    const followUpDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
      .toISOString()
      .split("T")[0];
    // In production: would call gcal_create_event MCP tool
    emitStep(
      io,
      actionId,
      8,
      "completed",
      `Follow-up reminder scheduled for ${followUpDate}`
    );

    return {
      success: true,
      letters_drafted: letters.length,
      total_denied_value: totalValue,
      follow_up_date: followUpDate,
    };
  } catch (err) {
    const failStep = 0; // Unknown step
    emitStep(io, actionId, failStep, "failed", `Workflow error: ${err}`);
    throw err;
  }
}
