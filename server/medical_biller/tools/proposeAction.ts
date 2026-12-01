import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import { dispatchAction } from "../../shared/actions/index.ts";
import type { Server as SocketIOServer } from "socket.io";

export const definition: Tool = {
  name: "propose_action",
  description:
    "Propose an action for the Founder to approve. Use when a denial warrants an appeal letter, a pended prior auth needs a phone call or peer-to-peer request, or a payer needs a check-in email. Never execute directly — every action is reviewed in the Action Center before it runs.",
  input_schema: {
    type: "object" as const,
    properties: {
      action_type: {
        type: "string",
        enum: [
          "draft_document",
          "send_email",
          "send_slack_alert",
          "schedule_call",
        ],
        description:
          "draft_document for appeal letters and peer-to-peer requests; send_email for payer check-ins; schedule_call for phone follow-ups and peer-to-peer reviews.",
      },
      reason: {
        type: "string",
        description:
          "Why this action is being proposed (1–2 sentences, specific — cite the denial/PA id and the clinical or procedural angle).",
      },
      inputs: {
        type: "object",
        description:
          "Inputs specific to the action type (recipient, subject, body/markdown, patient_ref, denial_id, etc.).",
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
    "agent:medical-biller"
  );
}
