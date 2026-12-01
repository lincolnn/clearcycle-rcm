import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import { dispatchAction } from "../../shared/actions/index.ts";
import type { Server as SocketIOServer } from "socket.io";

export const definition: Tool = {
  name: "propose_action",
  description:
    "Propose an action for the Founder to approve. For appeal work, this is typically: a draft_document containing a first-level appeal letter that cites the specific guideline (the applicable policy in the case file) and the patient's clinical history; or a send_email if a denial just needs a corrected resubmit (e.g., CO-16 missing-info). Never execute directly — every action is reviewed in the Action Center before it runs.",
  input_schema: {
    type: "object" as const,
    properties: {
      action_type: {
        type: "string",
        enum: [
          "draft_document",
          "send_email",
          "schedule_call",
        ],
        description:
          "draft_document for appeal letters; send_email for corrected resubmits or carrier follow-ups; schedule_call for peer-to-peer reviews",
      },
      reason: {
        type: "string",
        description:
          "Why this action is being proposed (1–2 sentences, specific — cite the denial id, reason code, and the guideline you're anchoring the appeal to).",
      },
      inputs: {
        type: "object",
        description:
          "Inputs specific to the action type (recipient, subject, body/markdown, patient_ref, denial_id, reason_code, etc.).",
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
    "agent:denials-appeals"
  );
}
