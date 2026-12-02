import { caseId, deadline, importNotice, noticeFrom, noticeSchema } from "../denials_appeals/cases/appeal.ts";
import { handler as draftPacket } from "../denials_appeals/tools/assembleAppealsPacket.ts";
import { getCase } from "../denials_appeals/cases/store.ts";
import { parse835, Invalid835 } from "../payment_reconciliation/x12.ts";
import { Router, text } from "express";
import { z } from "zod";
import { payments, feeSchedule, assignment, remittance, Conflict, money } from "../payment_reconciliation/agent.ts";
import { handler as readPriorAuths } from "../prior_auth/tools/readPriorAuths.ts";
import { appendEvent, listCases, readEvents } from "../denials_appeals/cases/store.ts";
import { isAuthorized, MAX_DELEGATION_DEPTH } from "../agents/authorization.ts";

const id = "payment-reconciliation";
const key = z.string().min(1).max(1200);
const nextAction = {
  "manual review": "Verify the allowance and adjustment evidence", "draft pending": "Review dispute in Action Center",
  "draft approved": "Record payer submission", "draft rejected": "Review rejected draft",
  disputed: "Match a subsequent payment", reconciled: "Complete", recovered: "Complete",
};
function totals(cases = payments().cases()) {
  return cases.reduce((sum, c) => ({
    identified: sum.identified + c.identified, disputed: sum.disputed + c.disputed, recovered: sum.recovered + c.recovered,
  }), { identified: 0, disputed: 0, recovered: 0 });
}
const denialNextAction = {
  discovered: "Triage denial", drafting: "Prepare appeal", awaiting_approval: "Review appeal draft",
  rejected: "Review rejection", approved: "Record appeal submission", sent: "Follow up with payer",
  awaiting_payer: "Check payer response", won: "Verify payment", lost: "Review appeal outcome", withdrawn: "Complete",
};
async function worklist() {
  const auths = await readPriorAuths();
  if (auths.error) throw new Error(auths.error);
  const approvals = (auths.prior_auths as {id: string; payer: string; status: string; notes: string}[]).map(a => ({
    key: "auth:" + a.id, claimId: a.id, payer: a.payer, status: a.status, stage: "Prior authorization",
    nextAction: a.status === "approved" ? "Complete" : "Review authorization", history: [a.notes],
  }));
  const cases = payments().cases();
  const denials = listCases().map(d => {
    const events = readEvents(d.denial_id);
    const notice = noticeFrom(events);
    const matched = cases.filter(c => c.appealRecoveryId === d.denial_id);
    const appealPaid = matched.reduce((sum,c) => sum + c.paidCents, 0);
    return { key: "denial:" + d.denial_id, claimId: d.denial_id, payer: d.payer ?? "", status: d.status, stage: "Denial",
      notice, filingDeadline: notice && deadline(notice), appealPaid,
      nextAction: notice && appealPaid === notice.amountCents ? "Recovery complete" : denialNextAction[d.status],
      history: [...events.map(e => e.ts + " · " + e.summary), ...matched.map(c => c.trace + " · Matched appeal payment " + money(c.paidCents))] };
  });
  const paymentRows = cases.map(c => {
    const links = [approvals.find(a => a.claimId === c.priorAuthId && a.payer === c.payer),
      denials.find(d => d.claimId === c.denialId && d.payer === c.payer)].filter(a => a !== undefined);
    return { ...c, stage: "Payment", nextAction: nextAction[c.status],
      history: [...links.flatMap(a => a.history.map(note => a.claimId + " · " + note)), ...c.history] };
  });
  const assignments = payments().assignments();
  return { rates: payments().rates(), totals: totals(cases), rows: [...paymentRows, ...denials, ...approvals].map(r => ({
    ...r, ...(assignments[r.key] ?? { owner: "", due: "", blocker: "", version: 0 }),
  })) };
}
export function paymentReconciliationRoutes(notifyReviewers: () => void) {
  const router = Router();
  router.get("/worklist", async (_req, res) => res.json(await worklist()));
  router.get("/health", (_req, res) => res.json({ agent: id, status: "ok" }));
  router.post("/ask", (req, res) => {
    const { caller, question, depth = 1 } = req.body ?? {};
    if (!isAuthorized(id, caller)) return res.sendStatus(403);
    if (depth > MAX_DELEGATION_DEPTH) return res.sendStatus(409);
    if (typeof question !== "string" || !question.trim()) return res.status(400).json({ error: "Question required" });
    const start = performance.now();
    const t = totals();
    res.json({ answer: `Identified ${money(t.identified)}, disputed ${money(t.disputed)}, recovered ${money(t.recovered)}.`,
      tools_called: [], cost_usd: 0, tokens_in: 0, tokens_out: 0, latency_ms: Math.round(performance.now() - start) });
  });
  router.post("/denials/import", (req, res) => {
    const n = noticeSchema.safeParse(req.body);
    if (!n.success) return res.status(400).json({ error: "Invalid denial notice at " + n.error.issues[0].path.join(".") });
    importNotice(n.data);
    res.json({ id: n.data.id, deadline: deadline(n.data) });
  });
  const drafting = new Set<string>();
  router.post("/denials/:id/:step", async (req, res) => {
    const { id, step } = req.params;
    const c = caseId.safeParse(id).success && getCase(id);
    const n = c && noticeFrom(c.events);
    if (!c || !n) return res.status(404).json({ error: "Imported denial not found." });
    if (step === "draft") {
      if (!["discovered","drafting","rejected"].includes(c.status) || drafting.has(id)) throw new Conflict("A draft already exists for this appeal.");
      drafting.add(id);
      try {
        const result = await draftPacket({ denial_id: id, payer: n.payer, reason_code: n.reasonCode, amount_usd: n.amountCents / 100,
          kb_doc_ids: [], reason: n.reason, appeal_letter_markdown: `Please reconsider claim ${n.claim}, line ${n.line}.

${n.appealEvidence}

Filing deadline ${deadline(n)}. Source: ${n.rule.citation}, ${n.rule.calendarDaysFromReceipt} calendar days after receipt on ${n.received}.` });
        if (!("action_id" in result) || !result.action_id) throw new Conflict("Could not queue the appeal packet.");
      } finally { drafting.delete(id); }
    } else if (step === "payment") {
      if (c.status !== "won") throw new Conflict("A favorable payer decision is required.");
      const k = key.safeParse(req.body?.key);
      if (!k.success) return res.status(400).json({ error: "Select a payment." });
      const decisionDate = c.events.findLast(e => e.type === "appeal_outcome" && e.metadata?.outcome === "won")?.metadata?.date;
      if (typeof decisionDate !== "string") throw new Conflict("A dated payer decision is required.");
      payments().linkAppealPayment(k.data,n,decisionDate);
    } else {
      const reference = z.string().trim().min(1).max(180).safeParse(req.body?.reference);
      if (!reference.success) return res.status(400).json({ error: "Payer reference required." });
      const date = z.iso.date().safeParse(req.body?.date);
      const lastDate = c.events.findLast(e => ["packet_sent","payer_response_received","appeal_outcome"].includes(e.type))?.metadata?.date;
      const outcome = req.body?.outcome;
      if (step !== "submit" && (step !== "response" || !["pending","won","lost"].includes(outcome)))
        return res.status(400).json({ error: "Unknown appeal operation or outcome." });
      const type = step === "submit" ? "packet_sent" : outcome === "pending" ? "payer_response_received" : "appeal_outcome";
      if (c.events.some(e => e.type === type && e.metadata?.reference === reference.data && e.metadata?.date === date.data && (step === "submit" || e.metadata?.outcome === outcome)))
        return res.json({ success: true });
      if (!date.success || date.data < n.received || (typeof lastDate === "string" && date.data < lastDate))
        throw new Conflict("Enter an event date on or after receipt and the preceding appeal event.");
      if (step === "submit" ? c.status !== "approved" : !["sent","awaiting_payer"].includes(c.status))
        throw new Conflict("This step is unavailable in the current appeal status.");
      appendEvent({ denial_id: id, type, agent_id: "founder", metadata: { reference: reference.data, date:date.data, outcome: step === "response" ? outcome : undefined },
        summary: (step === "submit" ? "Recorded appeal submission" : "Recorded payer response (" + outcome + ")") + " · " + reference.data + " · " + date.data });
    }
    res.json({ success: true });
  });
  router.post("/rates", (req, res) => {
    const file = feeSchedule.safeParse(req.body);
    if (!file.success) return res.status(400).json({ error: "Invalid contract rate at " + file.error.issues[0].path.join(".") });
    res.json(payments().importRates(file.data.rates));
  });
  router.post("/import/835", text({ type: ["application/edi-x12", "text/plain"], limit: "2mb" }), (req, res) => {
    if (typeof req.body !== "string") return res.status(415).json({ error: "Upload raw X12 text." });
    const original = z.string().trim().min(1).max(120).optional().safeParse(req.query.originalTrace);
    if (!original.success) return res.status(400).json({ error: "Invalid original remittance trace." });
    try {
      const result = payments().importFile(parse835(req.body, original.data));
      if (result.imported) notifyReviewers();
      res.json(result);
    } catch (error) {
      if (error instanceof Invalid835) return res.status(400).json({ error: error.message });
      throw error;
    }
  });
  router.post("/import", (req, res) => {
    const file = remittance.safeParse(req.body);
    if (!file.success) return res.status(400).json({ error: "Invalid remittance at " + file.error.issues[0].path.join(".") });
    const result = payments().importFile(file.data);
    if (result.imported) notifyReviewers();
    res.json(result);
  });
  router.post("/handoff", async (req, res) => {
    const auths = await readPriorAuths();
    if (auths.error) throw new Error(auths.error);
    const auth = auths.prior_auths.find((a: {id: string}) => a.id === req.body?.priorAuthId);
    if (auth?.status !== "denied") throw new Conflict("A denial handoff requires a denied authorization.");
    const linked = listCases().filter(d => d.payer === auth.payer && readEvents(d.denial_id).some(e =>
      e.metadata?.prior_auth_id === auth.id || e.metadata?.source_prior_auth_id === auth.id));
    if (linked.length > 1) throw new Conflict("Multiple denial cases reference this authorization. Review the linked cases.");
    if (linked.length) return res.json({ denialId: linked[0].denial_id });
    const denialId = auth.id;
    const events = readEvents(denialId);
    if (!events.length) appendEvent({ denial_id: denialId, type: "discovered", agent_id: "prior-auth",
      summary: "Denied authorization " + auth.id + " referred for review. " + auth.notes,
      metadata: { source_prior_auth_id: auth.id, payer: auth.payer, patient_ref: auth.patient_ref } });
    else
      throw new Conflict("The denial identifier belongs to another case.");
    res.json({ denialId });
  });
  router.post("/assignment", async (req, res) => {
    const input = z.object({ key, assignment, version: z.number().int().nonnegative() }).safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: "Invalid assignment" });
    if (!(await worklist()).rows.some(r => r.key === input.data.key)) throw new Conflict("Unknown worklist item");
    payments().assign(input.data.key, input.data.assignment, input.data.version);
    res.json({ success: true });
  });
  router.post("/submission", (req, res) => {
    const input = z.object({ key, reference: z.string().trim().min(1).max(120) }).safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: "Provide the payer submission reference." });
    payments().submitted(input.data.key, input.data.reference);
    res.json({ success: true });
  });
  return router;
}
