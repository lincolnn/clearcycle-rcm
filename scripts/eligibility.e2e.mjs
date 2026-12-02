import assert from "node:assert/strict";
import test from "node:test";
import { withWorkflowBrowser } from "./workflow-browser.mjs";

const noModel = () => { throw new Error("Eligibility verification must not require a model"); };

test("recorded coverage is available with the payer connection disabled", { timeout: 45000 }, async t => {
  await withWorkflowBrowser(t, 31795, noModel, async ({ page, base }) => {
    await page.goto(base);
    const card = page.getByText("Verify visit coverage", { exact: true }).locator("../..");
    const report = page.waitForResponse(r => r.url().endsWith("/api/eligibility-verification/review"));
    await card.getByRole("button", { name: "Run" }).click();
    const result = await (await report).json();
    assert.equal(result.claim_id, "DEMO-CLAIM-03");
    assert.deepEqual(result.checks.map(c => [c.field, c.status, c.evidence]), [["eligibility", "passed", ["DEMO-ELIG-03"]]]);
    await page.getByText(/original draft · passed scoped checks.*DEMO-ELIG-03/s).waitFor();
    await page.getByText(/Configure the Stedi key/).waitFor();
    assert.equal(await page.getByRole("button", { name: "Check coverage with Stedi" }).count(), 0);
  });
});

test("subscriber form verifies the service, subscriber and visit date against payer evidence", { timeout: 45000 }, async t => {
  await withWorkflowBrowser(t, 31795, noModel, async ({ page, base }) => {
    await page.goto(base);
    await page.getByRole("button", { name: "Eligibility Verifier" }).click();
    for (const [label, value] of [["Stedi payer ID", "DEMO"], ["Subscriber first name", "Test"],
      ["Subscriber last name", "Example"], ["Date of birth", "1990-01-12"], ["Visit date", "2026-11-15"],
      ["Service type code (STC)", "35"]]) await page.getByLabel(label).fill(value);

    const status = page.getByRole("status").filter({ visible: true });
    for (const [member, expected] of [["ACTIVE", "active"], ["INACTIVE", "inactive"], ["WRONG-SERVICE", "needs_review"],
      ["OUTAGE", "unavailable"], ["MISMATCH", "needs_review"], ["BENEFIT", "active"]]) {
      await page.getByLabel("Subscriber member ID").fill(member);
      const response = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/eligibility-verification/live"));
      await page.getByRole("button", { name: "Check coverage with Stedi" }).click();
      const res = await response;
      if (expected === "unavailable") {
        assert.equal(res.status(), 502);
        await status.filter({ hasText: /No usable response/ }).waitFor();
      } else {
        assert.equal(res.status(), 200);
        const data = await res.json();
        assert.equal(data.status, expected, member);
        assert.deepEqual(Object.keys(data).sort(), ["id", "reason", "status"]);
        await status.filter({ hasText: new RegExp("^" + expected.replaceAll("_", " ") + " ·.*ec_" + member + "$") }).waitFor();
      }
    }
  }, { preload: new URL("./fixtures/stedi-transport.mjs", import.meta.url).href });
});
