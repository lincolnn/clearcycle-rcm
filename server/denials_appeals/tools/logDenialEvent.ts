import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import { getCase, appendEvent, type DenialEventType } from "../cases/store.ts";

const ALLOWED_TYPES: DenialEventType[] = [
  "discovered",
  "triaged",
  "kb_doc_attached",
  "letter_drafted",
  "payer_response_received",
  "appeal_outcome",
  "note",
];

export function makeLogDenialEventTool(agent_id: string) {
  const definition: Tool = {
    name: "log_denial_event",
    description: `Append an event to a denial's case log. The case log is a per-denial timeline the founder watches in the dashboard — use it to record meaningful state transitions and observations. Allowed types: ${ALLOWED_TYPES.join(", ")}. Most state changes are auto-recorded by the platform (packet_drafted on assemble_appeals_packet, packet_approved/rejected on Action Center decisions, packet_sent on Slack delivery). Use this tool when the platform won't pick something up automatically — e.g. you noticed a denial for the first time (discovered), you classified it (triaged with metadata.classification = appealable | resubmit | writeoff), you attached a specific KB doc as a citation (kb_doc_attached with metadata.kb_doc_id), you heard back from a payer (payer_response_received), or you want to record a freeform note. Include a one-sentence summary; put structured fields (payer, amount_usd, reason_code, classification, outcome, kb_doc_id) in metadata.`,
    input_schema: {
      type: "object" as const,
      properties: {
        denial_id: {
          type: "string",
          description: "The denial id this event belongs to (e.g. DEMO-DEN-01).",
        },
        type: {
          type: "string",
          enum: ALLOWED_TYPES,
          description: "Event type — see description for allowed values.",
        },
        summary: {
          type: "string",
          description: "One-sentence human-readable description of what just happened.",
        },
        metadata: {
          type: "object",
          description:
            "Optional structured fields: payer, amount_usd, reason_code, patient_ref, classification, outcome (won|lost|withdrawn), kb_doc_id, etc.",
        },
      },
      required: ["denial_id", "type", "summary"],
    },
  };

  async function handler(input: {
    denial_id: string;
    type: string;
    summary: string;
    metadata?: Record<string, unknown>;
    message_id?: string;
  }) {
    if (!input.denial_id) return { error: "denial_id is required" };
    if (!ALLOWED_TYPES.includes(input.type as DenialEventType)) {
      return {
        error: `Invalid type '${input.type}'. Allowed: ${ALLOWED_TYPES.join(", ")}`,
      };
    }
    try {
      if (["payer_response_received","appeal_outcome"].includes(input.type) && getCase(input.denial_id)?.events.some(e => e.type === "notice_imported"))
        return { error: "Record the dated payer response on the imported denial in Claim Worklist." };
      const ev = appendEvent({
        denial_id: input.denial_id,
        type: input.type as DenialEventType,
        summary: input.summary ?? "",
        agent_id,
        metadata: input.metadata,
      });
      return { ok: true, event: ev };
    } catch (err) {
      return { error: `Failed to append event: ${(err as Error).message}` };
    }
  }

  return { definition, handler };
}
