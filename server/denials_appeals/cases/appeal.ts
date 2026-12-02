import { z } from "zod";
import { money, Conflict } from "../../payment_reconciliation/agent.ts";
import { appendEvent, listCases, readEvents, getCase, type DenialEvent } from "./store.ts";

const field = z.string().trim().min(1).max(180);
export const caseId = field.regex(/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/);
export const noticeSchema = z.object({
  id: caseId, claim: field, line: field, payer: field, amountCents: z.number().int().positive().max(1000000000),
  reasonCode: field, reason: field, appealEvidence: z.string().trim().min(1).max(4000), received: z.iso.date(),
  rule: z.object({ citation: field, calendarDaysFromReceipt: z.number().int().min(1).max(1095) }).strict(),
}).strict();
export type Notice = z.infer<typeof noticeSchema>;
export function noticeFrom(events: DenialEvent[]) {
  const event = events.find(e => e.type === "notice_imported");
  const parsed = noticeSchema.safeParse(event?.metadata?.notice);
  return parsed.success && parsed.data.id === event?.denial_id ? parsed.data : undefined;
}
export function deadline(n: Notice) {
  const date = new Date(n.received + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + n.rule.calendarDaysFromReceipt);
  return date.toISOString().slice(0,10);
}
export function importNotice(n: Notice) {
  const existing = getCase(n.id);
  if (existing) {
    if (JSON.stringify(noticeFrom(existing.events)) === JSON.stringify(n)) return;
    throw new Conflict("This denial identifier already belongs to a different case or notice.");
  }
  appendEvent({ denial_id: n.id, type: "notice_imported", agent_id: "denials-appeals",
    summary: `Received denial for ${money(n.amountCents)}. Appeal due ${deadline(n)} under ${n.rule.citation}.`,
    metadata: { notice: n, payer: n.payer, amount_usd: n.amountCents / 100, reason_code: n.reasonCode } });
}

export function importedDenials() {
  return listCases().flatMap(c => {
    const n = noticeFrom(readEvents(c.denial_id));
    return n ? [{ id:n.id, claim_id:n.claim, payer:n.payer, denied_at:n.received, amount_usd:n.amountCents/100,
      reason_code:n.reasonCode, reason_text:n.reason, clinical_summary:n.appealEvidence,
      appeal_deadline:deadline(n), filing_rule:n.rule.citation, status:c.status, source:"imported notice" }] : [];
  });
}
