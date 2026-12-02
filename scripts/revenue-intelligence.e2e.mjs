import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { tool, withWorkflowBrowser } from "./workflow-browser.mjs";

test("rank remittances and review a dispute grounded in the paid claim", { timeout: 45000 }, async t => {
  let summary, ranked, decisions;
  function model(messages, results) {
    if (messages.length === 1) {
      return [tool("revenue_summary"), tool("read_remittances", { underpaid_only: true })];
    }
    if (results.revenue_summary) {
      summary = results.revenue_summary;
      ranked = results.read_remittances;
      const line = ranked.lines[0];
      const propose = (id, inputs) => tool("propose_action", { action_type: "draft_underpayment_dispute",
        reason: "Review remittance " + inputs.remittance_id, inputs }, id);
      return [
        propose("valid", { remittance_id: line.id }),
        propose("paid", { remittance_id: "DEMO-REMIT-02" }),
        propose("unknown", { remittance_id: "MISSING-REMIT" }),
        propose("mismatch", { remittance_id: line.id, contracted_amount: line.billed_amount }),
      ];
    }
    decisions = results;
    return [{ type: "text", text: `Identified $${summary.totals.underpaid_usd} in underpayments.` }];
  }
  await withWorkflowBrowser(t, 31792, model, async ({ page, base, dir }) => {
    // An exact $1 difference can compare greater than $1 in binary floating point.
    const fixture = join(dir, "server/revenue_intelligence/fixtures/remittances.json");
    const data = JSON.parse(await readFile(fixture, "utf8"));
    data.remittances.push({ ...data.remittances[1], id: "TEST-ROUNDING",
      contracted_amount: 2.14, paid_amount: 1.14 });
    await writeFile(fixture, JSON.stringify(data));

    await page.goto(base, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Revenue Intelligence", exact: true }).click();
    const skill = page.getByText("Underpayment Triage & Dispute", { exact: true }).locator("../..");
    const response = page.waitForResponse(r => r.url().endsWith("/api/revenue-intelligence/ask"));
    await skill.getByRole("button", { name: "Run" }).click();
    const answer = await (await response).json();
    assert.equal(answer.error, undefined);
    assert.deepEqual(ranked.lines.map(line => line.id), ["DEMO-REMIT-01", "DEMO-REMIT-03"]);
    assert.equal(ranked.total_underpaid_usd, 35);
    assert.equal(summary.totals.underpaid_usd, 35);
    assert.deepEqual(summary.by_payer.map(row => [row.payer, row.underpaid_usd]), [
      ["Juniper Sample Plan", 25], ["Kite Sample Plan", 10],
    ]);
    await page.getByText("Identified $35 in underpayments.", { exact: true }).waitFor();
    assert.equal(decisions.valid.status, "pending");
    for (const key of ["paid", "unknown", "mismatch"]) assert.ok(decisions[key].error, key);
    const pending = async () => (await (await page.request.get(base + "/api/cfo/actions/pending")).json()).actions;
    const items = await pending();
    assert.deepEqual(items.map(a => a.action_id), [decisions.valid.action_id]);
    assert.equal(items[0].preview.metadata.disputed_amount, 25);
    await page.getByRole("button", { name: /^Action Center/ }).last().click();
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    const dialog = page.getByRole("dialog");
    const preview = await dialog.innerText();
    for (const value of ["DEMO-REMIT-01", "DEMO-PAID-CLAIM-01", "Juniper Sample Plan", "$100.00", "$75.00", "$25.00"]) {
      assert.ok(preview.includes(value), value);
    }
    const decision = page.waitForResponse(r => r.url().endsWith("/api/cfo/action/approve"));
    await dialog.getByRole("button", { name: "Approve" }).click();
    assert.equal((await decision).status(), 200);
    await page.getByText("No pending actions", { exact: true }).waitFor();
    assert.deepEqual(await pending(), []);
    const audit = (await readFile(join(dir, "server/shared/logs/actions.log"), "utf8"))
      .trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(audit.filter(e => e.action_id === decisions.valid.action_id).map(e => e.event),
      ["created", "approved", "executing", "completed"]);
  });
});
