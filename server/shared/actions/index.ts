import type { Server as SocketIOServer } from "socket.io";
import { requestConfirmation, type Action } from "./confirmationGate.ts";
import { logEvent } from "./actionLog.ts";
import { scanForConfidential } from "../../canon/index.ts";

import { randomUUID } from "node:crypto";

export interface ActionRegistryEntry {
  category: string;
  risk_level: "low" | "medium" | "high" | "critical";
  requires_typed_confirmation: boolean;
  confirmation_phrase?: string;
  preview_type: string;
  handler: (inputs: Record<string, unknown>) => Promise<{
    content: string;
    metadata?: Record<string, unknown>;
  }>;
}

// Revenue-cycle action types. Each maps an agent's propose_action call
// to an Action Center preview + (for workflows) a post-approval runner.
export const ACTION_REGISTRY: Record<string, ActionRegistryEntry> = {
  // DRAFTS — risk: low
  draft_appeal_letter: {
    category: "draft",
    risk_level: "low",
    requires_typed_confirmation: false,
    preview_type: "document",
    handler: async (inputs) => {
      const { generateAppealLetter } = await import("./drafts/appealLetter.ts");
      return generateAppealLetter(inputs);
    },
  },
  draft_payer_escalation: {
    category: "draft",
    risk_level: "low",
    requires_typed_confirmation: false,
    preview_type: "document",
    handler: async (inputs) => {
      const { generatePayerEscalation } = await import("./drafts/payerEscalation.ts");
      return generatePayerEscalation(inputs);
    },
  },
  // Generic pre-rendered document. Unlike draft_appeal_letter (which
  // GENERATES the letter from structured inputs), this accepts an
  // already-built markdown body from the calling agent and surfaces it
  // as the Action Center preview verbatim. Used by denials-appeals'
  // assemble_appeals_packet to ship the multi-section packet (cover
  // page + references + letter body) as one approvable artifact, and by
  // prior-auth / denials-appeals' propose_action when the agent has
  // already composed the document.
  draft_document: {
    category: "draft",
    risk_level: "low",
    requires_typed_confirmation: false,
    preview_type: "document",
    handler: async (inputs) => {
      const title = (inputs.title as string)?.trim() || "Untitled document";
      const body = (inputs.body as string) ?? "";
      return {
        content: body,
        metadata: {
          title,
          filename: inputs.filename,
          content_type: inputs.content_type ?? "text/markdown",
          // Pass through caller-provided context so downstream consumers
          // (case-log bus listener) can correlate without re-parsing.
          denial_id: inputs.denial_id,
          patient_ref: inputs.patient_ref,
          payer: inputs.payer,
          reason_code: inputs.reason_code,
          amount_usd: inputs.amount_usd,
          kb_doc_ids: inputs.kb_doc_ids,
        },
      };
    },
  },

  draft_underpayment_dispute: {
    category: "draft",
    risk_level: "low",
    requires_typed_confirmation: false,
    preview_type: "document",
    handler: async (inputs) => {
      const { generateUnderpaymentDispute } = await import(
        "./drafts/underpaymentDispute.ts"
      );
      return generateUnderpaymentDispute(inputs);
    },
  },

  // COMMUNICATE — risk: medium/high
  send_email: {
    category: "communicate",
    risk_level: "high",
    requires_typed_confirmation: true,
    confirmation_phrase: "confirm send",
    preview_type: "email",
    handler: async (inputs) => {
      const { prepareSendEmail } = await import("./communicate/sendEmail.ts");
      return prepareSendEmail(inputs);
    },
  },
  schedule_call: {
    category: "communicate",
    risk_level: "medium",
    requires_typed_confirmation: false,
    preview_type: "calendar_event",
    handler: async (inputs) => {
      const { prepareScheduleCall } = await import("./communicate/scheduleCall.ts");
      return prepareScheduleCall(inputs);
    },
  },

  // WORKFLOWS — risk: critical
  run_denial_appeal_workflow: {
    category: "workflow",
    risk_level: "critical",
    requires_typed_confirmation: true,
    confirmation_phrase: "run appeal workflow",
    preview_type: "workflow_plan",
    handler: async (inputs) => {
      const payer = (inputs.payer as string) || "Juniper Sample Plan";
      return {
        content: `# Denial Appeal Workflow — ${payer}\n\n1. Pull denied claims\n2. Group by denial reason\n3. Draft appeal letters per group\n4. **PAUSE** — Review drafts\n5. Send/export appeals\n6. Create DOS tracking entries\n7. Schedule 30-day follow-up`,
        metadata: { steps: 7, payer },
      };
    },
  },
};

function generateActionId(): string {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  return `act_${date}_${randomUUID()}`;
}

export async function dispatchAction(
  actionType: string,
  reason: string,
  inputs: Record<string, unknown>,
  io: SocketIOServer,
  triggered_by: string = "agent:chat"
): Promise<{ status: string; action_id: string; summary: string }> {
  const entry = ACTION_REGISTRY[actionType];
  if (!Object.hasOwn(ACTION_REGISTRY, actionType)) {
    return { status: "error", action_id: "", summary: `Unknown action type: ${actionType}` };
  }

  // Generate preview by calling the handler
  const preview = await entry.handler(inputs);

  // Scan the preview for founder-only canon fingerprints. If hits,
  // attach them to the action so the Action Center can flag review.
  const confidential_hits = scanForConfidential(preview.content);

  const actionId = generateActionId();
  const action: Action = {
    action_id: actionId,
    action_type: actionType,
    category: entry.category,
    status: "pending",
    risk_level: entry.risk_level,
    summary: reason,
    triggered_by,
    triggered_at: new Date().toISOString(),
    expires_at: "", // Set by confirmationGate
    preview: {
      type: entry.preview_type,
      content: preview.content,
      metadata: typeof inputs.prior_auth_id === "string"
        ? { ...preview.metadata, prior_auth_id: inputs.prior_auth_id }
        : preview.metadata,
    },
    requires_typed_confirmation: entry.requires_typed_confirmation,
    confirmation_phrase: entry.confirmation_phrase || null,
    confidential_hits: confidential_hits.length ? confidential_hits : undefined,
    approved_at: null,
    rejected_at: null,
    executed_at: null,
    execution_result: null,
    error: null,
  };

  // Send to confirmation gate (non-blocking from agent's perspective)
  requestConfirmation(action, io).then(async (approved) => {
    if (approved) {
      try {
        let result: unknown = { success: true };

        // Execute workflow runners for workflow types
        if (actionType === "run_denial_appeal_workflow") {
          const { runDenialAppealWorkflow } = await import(
            "./workflows/denialAppealWorkflow.ts"
          );
          result = await runDenialAppealWorkflow(actionId, inputs, io);
        }

        action.executed_at = new Date().toISOString();
        action.status = "completed";
        action.execution_result = result;
        // The confirmation gate already broadcasts and audits ordinary drafts.
        if (entry.category === "workflow") {
          logEvent(actionId, "completed", { result });
          io.emit("action:completed", { action_id: actionId, result });
        }
      } catch (err) {
        action.status = "failed";
        action.error = String(err);
        logEvent(actionId, "failed", { error: action.error });
        io.emit("action:failed", { action_id: actionId, error: action.error });
      }
    }
  });

  return {
    status: "pending",
    action_id: actionId,
    summary: reason,
  };
}
