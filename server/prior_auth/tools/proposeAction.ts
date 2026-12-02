import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import { dispatchAction } from "../../shared/actions/index.ts";
import type { Server as SocketIOServer } from "socket.io";

export const definition: Tool = {
  name: "propose_action",
  description:
    "Propose an action for the Founder to approve. For prior-auth work, this is typically: a phone call to the payer for stale submissions, an email to the prescribing physician requesting missing clinical docs, a peer-to-peer review request, or an escalation to a supervisor. Never execute directly — every action is reviewed in the Action Center before it runs.",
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
          "schedule_call for payer phone follow-ups and peer-to-peer reviews; send_email for physician/adjuster requests; draft_document for peer-to-peer letters or supervisor escalations.",
      },
      reason: {
        type: "string",
        description:
          "Why this action is being proposed (1–2 sentences, specific — cite the PA id and what's missing or stale).",
      },
      inputs: {
        type: "object",
        description:
          "Include prior_auth_id. For email use to, subject and body. Use a known recipient; if contact details are missing, propose a draft_document for review. For calls use title, attendees, duration (minutes), proposed_slots (timestamps with time zone), and description.",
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
    "agent:prior-auth"
  );
}
