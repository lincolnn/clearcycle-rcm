import assert from "node:assert/strict";
import test from "node:test";
import { enrich, loadRemittances } from "./readRemittances.ts";
import { generateUnderpaymentDispute } from "../../shared/actions/drafts/underpaymentDispute.ts";

test("only gaps above one dollar are disputable, to the cent", () => {
  const line = loadRemittances().lines[0];
  for (const [paid_amount, expected] of [[1.15, 0], [1.14, 0], [1.13, 1.01], [3, 0]]) {
    const result = enrich({ ...line, contracted_amount: 2.14, paid_amount });
    assert.equal(result.underpaid_amount, expected);
    assert.equal(result.is_underpaid, expected > 0);
  }
});

test("existing dispute inputs must agree with the recorded claim", async () => {
  const line = loadRemittances().lines.find(row => row.is_underpaid)!;
  const inputs = { ...line, remittance_id: line.id, paid_amount: line.paid_amount.toFixed(2) };
  const draft = await generateUnderpaymentDispute(inputs);
  assert.equal(draft.metadata?.disputed_amount, line.underpaid_amount);
  await assert.rejects(generateUnderpaymentDispute({ ...inputs, claim_id: "OTHER" }), /claim_id/);
});
