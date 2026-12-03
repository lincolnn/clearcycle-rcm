import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import type { RequestHandler } from "express";
import { authorization, boundedText, coversVisit, serviceFields } from "../../prior_auth/authorizationEvidence.ts";
import { appendEvent, getCase, readEvents } from "./store.ts";

const notice = z.strictObject({
  kind: z.literal("denial"), recordId: boundedText, ...serviceFields,
  reasonCode: boundedText, deadline: z.iso.date(), requiresAuthorization: z.boolean(),
});
const visit = z.strictObject({
  kind: z.literal("visit"), recordId: boundedText, ...serviceFields,
  baselineMinutes: z.number().nonnegative(), currentMinutes: z.number().nonnegative(),
  goalMinutes: z.number().positive(), functionalGoal: boundedText,
  observedInstability: z.boolean(), therapistAdjustedBalanceExercises: z.boolean(),
});
const input = z.discriminatedUnion("kind", [notice, visit, authorization]);
type RecordInput = z.infer<typeof input>;
class Conflict extends Error {}

function disposition(records: RecordInput[]) {
  const denial = records.find(r => r.kind === "denial");
  if (!denial) return { owner: "denials-appeals", summary: "Waiting for the denial notice." };
  const due = "Appeal deadline on the notice: " + denial.deadline + ".";
  if (denial.reasonCode === "CO-16") return {owner:"medical-biller", summary: "Route to billing for correction and resubmission. " + due};
  const missingAuth = denial.reasonCode === "CO-197";
  const continuedPT = denial.reasonCode === "CO-50" && denial.payer === "Juniper Sample Plan" &&
    denial.service === "continued outpatient PT" && denial.date >= "2026-07-01";
  if (!missingAuth && !continuedPT) {
    return {owner:"denials-appeals", summary:"Needs manual classification and policy review. " + due};
  }
  const auth = records.find(r => r.kind === "authorization" && coversVisit(r, denial));
  if ((missingAuth || denial.requiresAuthorization) && !auth) {
    return {owner:"prior-auth", summary:`Prior Auth: supply approved authorization for ${denial.member}, ${denial.payer}, ${denial.service} on ${denial.date}. ${due}`};
  }
  if (missingAuth && auth) {
    return {owner:"denials-appeals", summary:"Authorization appeal draft ready for biller review. " + due,
      draft:`Please reconsider denial ${denial.recordId}. Approved authorization ${auth.recordId} covers ${denial.service} on ${denial.date} for ${denial.member} with ${denial.payer}.`};
  }
  const note = records.findLast(r => r.kind === "visit" && r.member === denial.member && r.payer === denial.payer &&
    r.service === denial.service && r.date === denial.date);
  if (!note || note.kind !== "visit") return {owner:"denials-appeals", summary:"Awaiting the matching PT visit note. " + due};
  if (note.currentMinutes <= note.baselineMinutes || note.currentMinutes >= note.goalMinutes || !note.observedInstability || !note.therapistAdjustedBalanceExercises) {
    return {owner:"denials-appeals", summary:"Visit evidence does not establish both measurable progress and continued skilled care. Human review needed. " + due};
  }
  const draft = [
    `Please reconsider denial ${denial.recordId} under Juniper Sample Plan PT-04 §2.2 for ${denial.service} on ${denial.date}.`,
    `Visit note ${note.recordId} records standing tolerance improving from ${note.baselineMinutes} to ${note.currentMinutes} minutes. The documented goal is ${note.goalMinutes} minutes for ${note.functionalGoal}.`,
    "The therapist observed instability and adjusted the balance exercises. Continued skilled therapy is requested to address that instability.",
    ...(denial.requiresAuthorization && auth ? [`Supporting authorization: ${auth.recordId}.`] : []),
  ].join("\n\n");
  return {owner:"denials-appeals", summary:"Appeal draft ready for biller review. " + due, draft};
}

// All reads and appends run synchronously in the single dashboard server. A
// replay re-evaluates stored inputs if the process stopped between the appends.
export function ingestRecord(id: string, record: RecordInput) {
  const events = readEvents(id);
  if (events.some(event => event.denial_id !== id)) throw new Conflict("Case identifier differs from the stored identifier");
  const records = events.filter(e => e.type === "source_received").map(e => input.parse(e.metadata?.source));
  const previous = records.find(r => r.kind === record.kind && r.recordId === record.recordId);
  if (previous && !isDeepStrictEqual(previous, record)) throw new Conflict("Record ID already has different content");
  if (events.length && !records.length) throw new Conflict("Case ID already belongs to another workflow");
  if (!previous) {
    if (events.some(e => e.type === "review_draft")) throw new Conflict("Draft is already with the biller for review");
    if (record.kind === "denial" && records.some(r => r.kind === "denial")) throw new Conflict("Case already has a notice");
    appendEvent({denial_id:id, type:"source_received", agent_id:record.kind === "authorization" ? "prior-auth" : "denials-appeals",
      summary:`Received ${record.kind} record ${record.recordId}.`, metadata:{source:record,
        payer:record.payer, patient_ref:record.member, ...(record.kind === "denial" ? {reason_code:record.reasonCode} : {})}});
    records.push(record);
  }
  const next = disposition(records);
  const last = events.findLast(e => e.type === "review_handoff" || e.type === "review_draft");
  if ((!previous && !next.draft) || last?.summary !== next.summary || last?.metadata?.draft !== next.draft) {
    appendEvent({denial_id:id, type:next.draft ? "review_draft" : "review_handoff", agent_id:next.owner,
      summary:next.summary, metadata:next.draft ? {draft:next.draft} : undefined});
  }
  return getCase(id);
}

export function intakeRoute(channel: "denials" | "prior-auth"): RequestHandler {
  return (req, res) => {
    const id = req.params.denial_id;
    const parsed = input.safeParse(req.body);
    if (typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(id) || !parsed.success ||
        (parsed.data.kind === "authorization") !== (channel === "prior-auth")) {
      res.status(400).json({error:"Invalid case identifier, source fields, or specialist route"}); return;
    }
    try { res.json(ingestRecord(id, parsed.data)); }
    catch (error) {
      if (!(error instanceof Conflict)) throw error;
      res.status(409).json({error:error.message});
    }
  };
}
