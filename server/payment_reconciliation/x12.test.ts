import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { parse835, Invalid835 } from "./x12.ts";
import { ReconciliationAgent, Conflict } from "./agent.ts";

const sample = (name: string) => readFileSync(new URL("../../public/examples/" + name + ".835", import.meta.url), "utf8");
const payment = sample("remittance");
const recovery = sample("recovery");

test("detects ISA separators and parses repeated service adjustment triplets in integer cents", () => {
  const input = payment.replace("CAS*PR*3*25", "CAS*PR*2*15.01**3*9.99")
    .replaceAll("*", "|").replaceAll("~", "!").replaceAll("\n","\r\n");
  const [copay, short] = parse835(input).lines;
  assert.equal(copay.kind, "adjudication");
  assert.equal(copay.patientCents, 2500);
  assert.equal(copay.adjustmentEvidence, "PR-2 15.01, PR-3 9.99");
  assert.equal(short.paidCents, 7500);
});

test("rejects truncated, ambiguous and unbalanced imports before posting any rows", () => {
  for (const invalid of [
    payment.slice(0,-5), payment.replace("GE*1*1","GE*2*1"), payment.replace("SE*","SE*9"),
    payment.replace("BPR*I*150","BPR*I*151"), payment.replace("CAS*CO*45*25","CAS*CO*45*24.99"),
    payment.replace("CLP*DEMO-835-02*1","CLP*DEMO-835-02*22"),
    payment.replace("CAS*PR*3*25","CAS*PI*96*25"), payment.replace("AMT*B6*100","AMT*AU*100"),
    payment.replace("REF*6R*1","REF*ZZ*1"), payment.replace("LX*1","PLB*1"),
    payment.replace("CLP*DEMO-835-01*1*100*75*25","CLP*DEMO-835-01*1*100*75*0"),
  ]) assert.throws(() => parse835(invalid), Invalid835);
});

test("matches recoveries on stable identifiers, across payer display names, exactly once", t => {
  const db = new ReconciliationAgent(":memory:");
  t.after(() => db.close());
  db.importFile(parse835(payment));
  const draft = db.decide(db.pending()[0].action_id, true);
  db.submitted(draft.key, "TEST-DISPUTE");
  const trace = "835-CHECK-150";
  for (const [before, after] of [
    ["KITE-02", "KITE-03"], ["HC:97110","HC:97111"], ["PE*Demo Practice*XX*1999999999","PE*Demo Practice*XX*2999999999"],
    ["835-CHECK-25*1999999999","835-CHECK-25*2999999999"],
  ]) assert.throws(() => db.importFile(parse835(recovery.replace(before,after),trace)), Conflict);
  assert.throws(() => db.importFile(parse835(recovery, "different-original")), Conflict);
  assert.throws(() => db.importFile(parse835(payment.replace("Kite Sample Plan","Kite New Name"))), Conflict);
  assert.equal(db.cases().length, 2);
  const renamed = parse835(recovery.replace("Kite Sample Plan","Kite New Name"), trace);
  assert.equal(db.importFile(renamed).imported, 1);
  assert.equal(db.importFile(renamed).duplicates, 1);
  assert.equal(db.cases().find(c => c.key === draft.key)?.recovered, 2500);
});

test("contract rates are effective-dated, batch atomic, and retain payer evidence and replay decisions", t => {
  const db = new ReconciliationAgent(":memory:");
  t.after(() => db.close());
  const file = parse835(sample("contract-payment"));
  const rate = { reference: "Rate A", originator: "1999999999", payee: "XX:1999999999",
    service: "HC:97110:GP", start: "2026-11-01", end: "2026-11-01", centsPerUnit: 11000 };
  assert.equal(db.importRates([rate]).added, 1);
  assert.equal(db.importRates([rate]).duplicates, 1);
  assert.throws(() => db.importRates([{ ...rate, service: "HC:99999" }, { ...rate, centsPerUnit: 5000 }]), Conflict);
  assert.equal(db.rates().length, 1);
  db.importFile(file);
  const short = db.cases().find(c => c.claimId === "DEMO-RATE-02");
  assert.equal(short?.allowedCents, 7500);
  assert.equal(short?.expectedCents, 10000);
  assert.equal(short?.identified, 2500);
  assert.equal(db.importFile(file).duplicates, 2);
  const missing = parse835(sample("contract-payment").replaceAll("75**1~","75~").replaceAll("DEMO-RATE-", "MISSING-"));
  db.importFile(missing);
  assert.equal(db.cases().find(c => c.claimId === "MISSING-02")?.status, "manual review");
  const expired = parse835(sample("contract-payment").replaceAll("20261101","20261102").replaceAll("DEMO-RATE-", "EXPIRED-"));
  db.importFile(expired);
  assert.equal(db.cases().find(c => c.claimId === "EXPIRED-02")?.identified, 0);
});
