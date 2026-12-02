import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Conflict, ReconciliationAgent } from "./agent.ts";

const line = { kind: "adjudication" as const, payer: "P", claimId: "C", lineId: "1", trace: "A", allowedCents: 10000,
  paidCents: 7500, patientCents: 0, otherReductionCents: 0, contractRef: "C100", adjustmentEvidence: "none on ERA" };
const deposit = { kind: "settlement" as const, payer: "P", claimId: "C", lineId: "1", originalTrace: "A", trace: "B", depositRef: "EFT-1", paidCents: 1000 };

test("conflicting batches roll back and missing evidence requires review", t => {
  const db = new ReconciliationAgent(":memory:");
  t.after(() => db.close());
  db.importFile({ lines: [line] });
  const incomplete = { ...line, lineId: "2", contractRef: undefined };
  assert.throws(() => db.importFile({ lines: [incomplete, { ...line, paidCents: 8000 }] }), Conflict);
  assert.equal(db.cases().length, 1);
  db.importFile({ lines: [incomplete] });
  assert.equal(db.cases()[0].status, "manual review");
  db.decide(db.pending()[0].action_id, false, "Check the rate.");
  assert.equal(db.pending().length, 0);
  assert.throws(() => db.submitted(db.cases().find(c => c.lineId === "1")!.key, "payer-ref"), Conflict);
});

test("partial recoveries survive restart and reject overpayment, cross-line matching and repeated deposit references", t => {
  const dir = mkdtempSync(join(tmpdir(), "rcm-reconcile-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "ledger.db");
  const original = new ReconciliationAgent(file);
  original.importFile({ lines: [line] });
  const claim = original.decide(original.pending()[0].action_id, true);
  original.submitted(claim.key, "payer-ref");
  original.importFile({ lines: [deposit] });
  original.close();
  const db = new ReconciliationAgent(file);
  t.after(() => db.close());
  assert.equal(db.cases()[0].recovered, 1000);
  for (const change of [{ trace: "C", originalTrace: "unknown" }, { trace: "C", payer: "other" }, { trace: "C", lineId: "2" },
    { trace: "C", paidCents: 1501 }, { trace: "C" }])
    assert.throws(() => db.importFile({ lines: [{ ...deposit, ...change }] }), Conflict);
  db.importFile({ lines: [{ ...deposit, trace: "C", depositRef: "EFT-2", paidCents: 1500 }] });
  assert.equal(db.cases()[0].recovered, 2500);
  assert.equal(db.cases()[0].status, "recovered");
  const fields = { owner: "reviewer", due: "", blocker: "" };
  db.assign(claim.key, fields, 0);
  assert.throws(() => db.assign(claim.key, { ...fields, owner: "stale" }, 0), Conflict);
  assert.equal(db.assignments()[claim.key].owner, "reviewer");
});
