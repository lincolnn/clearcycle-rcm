import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import { dispatchAction } from "../../shared/actions/index.ts";
import type { Server as SocketIOServer } from "socket.io";

export const definition: Tool = {
  name: "propose_action",
  description:
    "Propose an action for the Founder/biller to approve. For revenue-intelligence work this is typically a draft_underpayment_dispute: a letter to the payer citing the contracted (allowed) amount vs what they remitted, requesting the balance. Use draft_document for a broader payer escalation or an internal summary. Never execute directly — every action is reviewed in the Action Center before it goes out.",
  input_schema: {
    type: "object" as const,
    properties: {
      action_type: {
        type: "string",
        enum: ["draft_underpayment_dispute", "draft_document"],
        description:
          "draft_underpayment_dispute to contest a short-paid remittance line; draft_document for a free-form escalation or summary.",
      },
      reason: {
        type: "string",
        description:
          "Why this is being proposed (1-2 sentences — cite the remittance id, payer, contracted vs paid, and the dollar gap).",
      },
      inputs: {
        type: "object",
        description:
          "For draft_underpayment_dispute: { remittance_id, payer, claim_id, patient_ref, cpt, service_date, contracted_amount, paid_amount }. The handler computes the disputed balance and renders the letter. For draft_document: { title, body }.",
      },
    },
    required: ["action_type", "reason", "inputs"],
  },
};

let _io: SocketIOServer | null = null;
export function setIO(io: SocketIOServer) {
  _io = io;
}

export async function handler(input: {
  action_type: string;
  reason: string;
  inputs: Record<string, unknown>;
}) {
  if (!_io) {
    return { error: "Socket.io not initialized. Cannot propose actions." };
  }
  return dispatchAction(
    input.action_type,
    input.reason,
    input.inputs,
    _io,
    "agent:revenue-intelligence"
  );
}
