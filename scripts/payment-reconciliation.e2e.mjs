import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { withWorkflowBrowser } from "./workflow-browser.mjs";

test("import, review, submit and match a $25 recovery exactly once", { timeout: 45000 }, async t => {
  await withWorkflowBrowser(t, 31798, () => { throw Error("Unexpected model call"); }, async ({ page, base }) => {
    const worklist = page.getByRole("button", { name: "Claim Worklist", exact: true });
    const claim = page.getByRole("button", { name: "DEMO-CLAIM-02 / 1", exact: true });
    async function upload(name, message) {
      await page.getByLabel("Import remittance JSON").setInputFiles(resolve("public/examples/" + name + ".json"));
      await page.getByText(message, { exact: true }).waitFor();
    }
    async function totals(identified, disputed, recovered) {
      assert.deepEqual(await page.locator("dl dd").allTextContents(), [identified, disputed, recovered]);
    }
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await worklist.click();
    await page.getByRole("button", { name: "DEMO-AUTH-04", exact: true }).click();
    await page.getByRole("button", { name: "Open denial case" }).click();
    await page.getByRole("heading", { name: "DEMO-AUTH-04", exact: true }).waitFor();
    await page.getByText(/Denied authorization DEMO-AUTH-04 referred for review/).first().waitFor();
    const authRow = page.getByRole("row").filter({ hasText: "DEMO-AUTH-04" }).filter({ hasText: "Prior authorization" });
    await authRow.getByRole("button").click();
    await page.getByRole("button", { name: "Open denial case" }).click();
    await page.getByText("Denial case opened.", { exact: true }).waitFor();
    const denials = page.getByRole("row").filter({ hasText: "DEMO-AUTH-04" }).filter({ hasText: "discovered" });
    assert.equal(await denials.count(), 1);
    await upload("remittance", "Imported 2 lines. Skipped 0 duplicates.");
    await totals("$25.00", "$0.00", "$0.00");
    await upload("remittance", "Imported 0 lines. Skipped 2 duplicates.");
    const copay = page.getByRole("row").filter({ hasText: "DEMO-CLAIM-01" });
    assert.match(await copay.innerText(), /reconciled/);
    await claim.click();
    await page.getByText(/Approval covers the sample visit/).waitFor();
    await page.getByLabel("Owner").fill("Remit reviewer");
    await page.getByLabel("Due date").fill("2027-01-12");
    await page.getByLabel("Blocker").fill("Awaiting reviewer");
    await page.getByRole("button", { name: "Save assignment" }).click();
    await page.getByText("Assignment saved.").waitFor();
    await page.reload({ waitUntil: "domcontentloaded" });
    await worklist.click();
    await claim.click();
    assert.equal(await page.getByLabel("Blocker").inputValue(), "Awaiting reviewer");
    await page.getByRole("button", { name: "Review dispute" }).click();
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    const dialog = page.getByRole("dialog");
    for (const detail of ["ERA-100", "$25.00", "$75.00", "DEMO-FEE-100", "DEMO-CLAIM-02"]) assert.ok((await dialog.innerText()).includes(detail));
    await dialog.getByRole("button", { name: "Approve" }).click();
    await page.getByText("No pending actions", { exact: true }).waitFor();
    await page.getByLabel("Close Action Center").click();
    await upload("recovery", "Settlement requires an open submitted dispute with sufficient outstanding balance.");
    await totals("$25.00", "$0.00", "$0.00");
    await page.getByLabel("Payer submission reference").fill("DEMO-DISPUTE-25");
    await page.getByRole("button", { name: "Record submission" }).click();
    await page.getByText("Payer submission recorded.").waitFor();
    await totals("$25.00", "$25.00", "$0.00");
    await upload("recovery", "Imported 1 lines. Skipped 0 duplicates.");
    await upload("recovery", "Imported 0 lines. Skipped 1 duplicates.");
    await page.reload({ waitUntil: "domcontentloaded" });
    await worklist.click();
    await claim.click();
    await totals("$25.00", "$25.00", "$25.00");
    assert.match(await claim.locator("xpath=ancestor::tr").innerText(), /recovered/);
    assert.equal(await page.getByText(/Matched \$25.00 to deposit DEMO-EFT-25/).count(), 1);
    assert.equal(await page.getByLabel("Owner").inputValue(), "Remit reviewer");
    const report = await page.request.post(base + "/api/payment-reconciliation/ask", {
      data: { caller: "founder", question: "How much have we recovered?" },
    });
    assert.equal((await report.json()).answer, "Identified $25.00, disputed $25.00, recovered $25.00.");
  });
});

for (const contract of [false, true]) test((contract ? "contract-priced" : "payer-priced") + " raw 835 through review, payer submission and a $25 supplemental check", { timeout: 45000 }, async t => {
  await withWorkflowBrowser(t, contract ? 31806 : 31805, () => { throw Error("Unexpected model call"); }, async ({ page, base }) => {
    const claimPrefix = contract ? "DEMO-RATE-" : "DEMO-835-";
    const tracePrefix = contract ? "RATE-CHECK-" : "835-CHECK-";
    const recovery = contract ? "contract-recovery" : "recovery";
    async function upload(file, message) {
      const response = page.waitForResponse(r => r.url().includes("/import/835"));
      await page.getByLabel(/Import remittance JSON/).setInputFiles(resolve("public/examples/" + file + ".835"));
      assert.equal((await response).status(), 200);
      await page.getByText(message, { exact: true }).waitFor();
    }
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Claim Worklist", exact: true }).click();
    const corrupt = (await readFile(resolve("public/examples/remittance.835"), "utf8")).replace("CAS*CO*45*25", "CAS*CO*45*24");
    await page.getByLabel(/Import remittance JSON/).setInputFiles({ name: "unbalanced.835",
      mimeType: "application/edi-x12", buffer: Buffer.from(corrupt) });
    await page.getByRole("alert").filter({ hasText: "do not balance" }).waitFor();
    assert.equal(await page.getByRole("button", { name: /DEMO-835-/ }).count(), 0);
    const payment = contract ? "contract-payment" : "remittance";
    if (contract) {
      await page.getByText("Contract rates (0)", { exact: true }).click();
      await page.getByLabel("Import fee schedule JSON").setInputFiles(resolve("public/examples/fee-schedule.json"));
      await page.getByText("Added 1 rates. Skipped 0 duplicates.", { exact: true }).waitFor();
    }
    await upload(payment, "Imported 2 lines. Skipped 0 duplicates.");
    await upload(payment, "Imported 0 lines. Skipped 2 duplicates.");
    assert.match(await page.getByRole("row").filter({ hasText: claimPrefix + "01" }).innerText(), /reconciled/);
    await page.getByRole("button", { name: claimPrefix + "02 / 1", exact: true }).click();
    await page.getByRole("button", { name: "Review dispute" }).click();
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    const dialog = page.getByRole("dialog");
    for (const text of [tracePrefix + "150", "AMT B6", "CO-45", "$25.00"]) assert.ok((await dialog.innerText()).includes(text));
    if (contract) {
      assert.match(await dialog.innerText(), /Allowance: \$75\.00/);
      assert.match(await dialog.innerText(), /DEMO-KITE-PT-2026/);
      assert.match(await dialog.innerText(), /Expected \$100\.00/);
    }
    await dialog.getByRole("button", { name: "Approve" }).click();
    await page.getByText("No pending actions", { exact: true }).waitFor();
    await page.getByLabel("Close Action Center").click();
    await page.getByLabel("Payer submission reference").fill("835-APPEAL-25");
    await page.getByRole("button", { name: "Record submission" }).click();
    await page.getByText("Payer submission recorded.").waitFor();
    assert.deepEqual(await page.locator("dl dd").allTextContents(), ["$25.00","$25.00","$0.00"]);
    await page.getByLabel("835 payment type").selectOption(tracePrefix + "150");
    await upload(recovery, "Imported 1 lines. Skipped 0 duplicates.");
    await upload(recovery, "Imported 0 lines. Skipped 1 duplicates.");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Claim Worklist", exact: true }).click();
    await page.getByRole("button", { name: claimPrefix + "02 / 1", exact: true }).click();
    assert.deepEqual(await page.locator("dl dd").allTextContents(), ["$25.00","$25.00","$25.00"]);
    assert.equal(await page.getByText("Matched $25.00 to deposit " + tracePrefix + "25", { exact: false }).count(), 1);
  });
});
