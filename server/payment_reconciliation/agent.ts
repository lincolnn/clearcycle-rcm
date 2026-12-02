import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const id = z.string().trim().min(1).max(120);
const cents = z.number().int().nonnegative().max(1_000_000_000);
const rate = z.object({
  reference: id, originator: id, payee: id, service: id, start: z.iso.date(), end: z.iso.date(),
  centsPerUnit: cents.positive(),
}).strict().refine(r => r.start <= r.end, "Effective dates are reversed.");
export const feeSchedule = z.object({ rates: z.array(rate).min(1).max(250) }).strict();
type Rate = z.infer<typeof rate>;
const identity = z.object({ payer: id, claimId: id, lineId: id, trace: id,
  x12Identity: z.object({ originator: id, payee: id, payerClaim: id, service: id }).strict().optional() });
const adjudication = identity.extend({
  kind: z.literal("adjudication"), allowedCents: cents, paidCents: cents,
  patientCents: cents, otherReductionCents: cents, contractRef: id.optional(),
  remittedOn: z.iso.date().optional(),
  pricing: z.object({ date: z.iso.date(), units: z.number().int().positive().max(9999), charge: cents }).optional(),
  adjustmentEvidence: id.optional(), priorAuthId: id.optional(), denialId: id.optional(),
}).strict();
const settlement = identity.extend({ kind: z.literal("settlement"), paidCents: cents.positive(),
  originalTrace: id, depositRef: id }).strict();
export const remittance = z.object({ lines: z.array(z.discriminatedUnion("kind", [adjudication, settlement])).min(1).max(250) }).strict();
export const assignment = z.object({ owner: z.string().trim().max(80), due: z.union([z.iso.date(), z.literal("")]),
  blocker: z.string().trim().max(200) }).strict();

type Line = z.infer<typeof adjudication>;
type Import = z.infer<typeof remittance>;
type Status = "reconciled" | "manual review" | "draft pending" | "draft approved" | "draft rejected" | "disputed" | "recovered";
export interface PaymentCase extends Line {
  appealRecoveryId?: string; key: string; status: Status; identified: number; disputed: number; recovered: number;
  rate?: Rate; expectedCents?: number; submissionRef?: string; history: string[]; actionId: string;
}
export class Conflict extends Error {}
export const money = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

export class ReconciliationAgent {
  private db: DatabaseSync;
  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS rates (originator TEXT, payee TEXT, service TEXT, start TEXT, end TEXT, data TEXT,
        PRIMARY KEY(originator,payee,service,start));
      CREATE TABLE IF NOT EXISTS claims (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS deposits (claim_key TEXT, reference TEXT, PRIMARY KEY(claim_key, reference));
      CREATE TABLE IF NOT EXISTS receipts (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS assignments (id TEXT PRIMARY KEY, data TEXT NOT NULL);`);
  }
  close() { this.db.close(); }
  private transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try { const result = fn(); this.db.exec("COMMIT"); return result; }
    catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }
  private find(key: string): PaymentCase | undefined {
    const row = this.db.prepare("SELECT data FROM claims WHERE id=?").get(key);
    return row && JSON.parse(String(row.data));
  }
  private save(c: PaymentCase, note: string) {
    c.history.push(new Date().toISOString() + " · " + note);
    this.db.prepare("INSERT OR REPLACE INTO claims VALUES (?,?)").run(c.key, JSON.stringify(c));
  }
  cases(): PaymentCase[] {
    return this.db.prepare("SELECT data FROM claims ORDER BY rowid DESC").all().map(r => JSON.parse(String(r.data)));
  }
  assignments(): Record<string, z.infer<typeof assignment> & { version: number }> {
    return Object.fromEntries(this.db.prepare("SELECT * FROM assignments").all().map(r => [r.id, JSON.parse(String(r.data))]));
  }
  assign(key: string, value: z.infer<typeof assignment>, version: number) {
    this.transaction(() => {
      const current = this.db.prepare("SELECT data FROM assignments WHERE id=?").get(key);
      if ((current ? JSON.parse(String(current.data)).version : 0) !== version)
        throw new Conflict("Another reviewer changed the assignment. Refresh the worklist before saving.");
      this.db.prepare("INSERT OR REPLACE INTO assignments VALUES (?,?)").run(key, JSON.stringify({ ...value, version: version + 1 }));
    });
  }
  rates(): Rate[] {
    return this.db.prepare("SELECT data FROM rates ORDER BY originator,payee,service,start").all().map(r => JSON.parse(String(r.data)));
  }
  importRates(rates: Rate[]) {
    return this.transaction(() => {
      let added = 0;
      for (const r of rates) {
        const args = [r.originator,r.payee,r.service,r.end,r.start];
        const overlap = this.db.prepare("SELECT data FROM rates WHERE originator=? AND payee=? AND service=? AND start<=? AND end>=?").get(...args);
        const data = JSON.stringify(r);
        if (overlap?.data === data) continue;
        if (overlap) throw new Conflict("A different rate already covers this service and date range.");
        this.db.prepare("INSERT INTO rates VALUES (?,?,?,?,?,?)").run(r.originator,r.payee,r.service,r.start,r.end,data);
        added++;
      }
      return { added, duplicates: rates.length - added };
    });
  }
  private matchRate(line: Line): Rate | undefined {
    if (!line.x12Identity || !line.pricing) return;
    const { originator, payee, service } = line.x12Identity;
    const row = this.db.prepare("SELECT data FROM rates WHERE originator=? AND payee=? AND service=? AND start<=? AND end>=?")
      .get(originator,payee,service,line.pricing.date,line.pricing.date);
    if (row) return JSON.parse(String(row.data));
  }
  importFile(file: Import) {
    return this.transaction(() => {
      let imported = 0;
      for (const line of file.lines) {
        // The originator and payee identify the 835 trading relationship even if
        // the payer changes its display name on a subsequent transmission.
        const key = line.x12Identity
          ? JSON.stringify(["835", line.x12Identity.originator, line.x12Identity.payee, line.claimId, line.lineId])
          : JSON.stringify([line.payer, line.claimId, line.lineId]);
        const receipt = JSON.stringify([key, line.trace]);
        const data = JSON.stringify(line);
        const prior = this.db.prepare("SELECT data FROM receipts WHERE id=?").get(receipt);
        if (prior) {
          const previous = JSON.parse(String(prior.data));
          // Older receipts predate service pricing metadata. Preserve their recorded decision on replay.
          const comparable = { ...line };
          if (comparable.kind === "adjudication") {
            if (!previous.pricing) delete comparable.pricing;
            if (!previous.remittedOn) delete comparable.remittedOn;
          }
          if (prior.data !== JSON.stringify(comparable)) throw new Conflict("That remittance line was already imported with different evidence.");
          continue;
        }
        const existing = this.find(key);
        if (line.kind === "adjudication") {
          if (existing) throw new Conflict("A claim line already has an adjudication. Review the correction before importing.");
          const rate = this.matchRate(line);
          const expectedCents = rate && line.pricing ? Math.min(line.pricing.charge, rate.centsPerUnit * line.pricing.units) : undefined;
          const gap = (expectedCents ?? line.allowedCents) - line.paidCents - line.patientCents - line.otherReductionCents;
          const missingPricing = line.x12Identity && !line.pricing && this.db.prepare(
            "SELECT 1 FROM rates WHERE originator=? AND payee=? AND service=? LIMIT 1"
          ).get(line.x12Identity.originator, line.x12Identity.payee, line.x12Identity.service);
          const ambiguous = missingPricing || !line.contractRef || gap < 0 || !line.adjustmentEvidence;
          const c: PaymentCase = { ...line, key, rate, expectedCents, identified: ambiguous ? 0 : gap, disputed: 0, recovered: 0,
            status: ambiguous ? "manual review" : gap ? "draft pending" : "reconciled",
            actionId: "recon:" + key, history: [] };
          if (missingPricing) c.history.push("Contract check requires a service date and explicit whole paid units.");
          this.save(c, `Imported ${line.trace}. Payer paid ${money(line.paidCents)}; patient responsibility ${money(line.patientCents)}. ${c.status}.`);
        } else {
          if (!existing || existing.trace !== line.originalTrace) throw new Conflict("Settlement does not match the original payer, claim, line and trace.");
          if (line.x12Identity && JSON.stringify(line.x12Identity) !== JSON.stringify(existing.x12Identity))
            throw new Conflict("835 payer, payee, payer claim or service identity does not match the original payment.");
          if (existing.status !== "disputed" || line.paidCents > existing.disputed - existing.recovered)
            throw new Conflict("Settlement requires an open submitted dispute with sufficient outstanding balance.");
          if (!this.db.prepare("INSERT OR IGNORE INTO deposits VALUES (?,?)").run(key, line.depositRef).changes)
            throw new Conflict("That deposit was already matched to this claim line.");
          existing.recovered += line.paidCents;
          if (existing.recovered === existing.disputed) existing.status = "recovered";
          this.save(existing, `Matched ${money(line.paidCents)} to deposit ${line.depositRef} and remittance ${line.trace}.`);
        }
        this.db.prepare("INSERT INTO receipts VALUES (?,?)").run(receipt, data);
        imported++;
      }
      return { imported, duplicates: file.lines.length - imported };
    });
  }
  linkAppealPayment(key: string, notice: { id: string; payer: string; claim: string; line: string; amountCents: number }, decisionDate: string) {
    return this.transaction(() => {
      const c = this.find(key);
      if (!c || c.payer !== notice.payer || c.claimId !== notice.claim || c.lineId !== notice.line ||
          c.status !== "reconciled" || c.paidCents <= 0 || (c.denialId && c.denialId !== notice.id))
        throw new Conflict("Select a reconciled payment for this payer, claim and service line.");
      if (!c.remittedOn || c.remittedOn < decisionDate) throw new Conflict("The remittance must be dated on or after the payer decision.");
      if (c.appealRecoveryId === notice.id) return;
      if (c.appealRecoveryId || c.paidCents > notice.amountCents - this.cases().filter(p => p.appealRecoveryId === notice.id).reduce((sum,p) => sum + p.paidCents, 0))
        throw new Conflict("Payment is already allocated or exceeds the remaining denial amount.");
      c.appealRecoveryId = notice.id;
      this.save(c, "Reviewer linked remittance " + c.trace + " to won appeal " + notice.id + ".");
    });
  }
  decide(actionId: string, approve: boolean, reason?: string) {
    return this.transaction(() => {
      const c = this.find(actionId.slice("recon:".length));
      if (!c || c.actionId !== actionId || c.status !== "draft pending") throw new Conflict("This draft is no longer pending.");
      c.status = approve ? "draft approved" : "draft rejected";
      this.save(c, approve ? "Reviewer approved dispute draft." : "Reviewer rejected dispute draft." + (reason ? " " + reason : ""));
      return c;
    });
  }
  submitted(key: string, reference: string) {
    return this.transaction(() => {
      const c = this.find(key);
      if (c?.submissionRef === reference) return;
      if (c?.status !== "draft approved") throw new Conflict("Approve the draft before recording submission.");
      c.status = "disputed";
      c.submissionRef = reference;
      c.disputed = c.identified;
      this.save(c, "Staff recorded payer submission reference " + reference + ".");
    });
  }
  pending() {
    return this.cases().filter(c => c.status === "draft pending").map(c => ({
      action_id: c.actionId, action_type: "payment_dispute", category: "draft", status: "pending", risk_level: "medium",
      summary: `Review ${money(c.identified)} dispute for ${c.claimId} / ${c.lineId}`, triggered_by: "payment-reconciliation",
      triggered_at: c.history[0].split(" · ")[0], expires_at: null, requires_typed_confirmation: false, confirmation_phrase: null,
      preview: { type: "document", content: `To ${c.payer} claims review\n\nPlease reprocess claim ${c.claimId}, service line ${c.lineId} (remittance ${c.trace}).\n\nAllowance: ${money(c.allowedCents)} (${c.contractRef})${c.rate && c.pricing ? "\nContract " + c.rate.reference + ": " + money(c.rate.centsPerUnit) + " × " + c.pricing.units + " units, capped at charge " + money(c.pricing.charge) + ". Expected " + money(c.expectedCents!) + " for " + c.pricing.date + "." : ""}\nPayer payment: ${money(c.paidCents)}\nPatient responsibility: ${money(c.patientCents)}\nOther documented reductions: ${money(c.otherReductionCents)}\nAdjustment evidence: ${c.adjustmentEvidence}\n\nWe request payment of the remaining ${money(c.identified)}.` },
    }));
  }
}
let instance: ReconciliationAgent;
export function payments() {
  return instance ??= new ReconciliationAgent(process.env.RECONCILIATION_DB || join(dirname(fileURLToPath(import.meta.url)), "state", "worklist.sqlite"));
}
