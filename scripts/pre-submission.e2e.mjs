import assert from "node:assert/strict";
import test from "node:test";
import { withWorkflowBrowser } from "./workflow-browser.mjs";

test("review both claim revisions, retain available evidence during an outage, and retry", { timeout: 45000 }, async t => {
  let modelCalls = 0;
  await withWorkflowBrowser(t, 31794, () => {
    modelCalls++;
    throw new Error("The claim comparison should use the recorded evidence directly");
  }, async ({ page, base }) => {
    const endpoint = base + "/api/pre-submission/review";
    const run = page.getByText("Review DEMO-DEN-03 before submission", { exact: true })
      .locator("../..").getByRole("button", { name: "Run" });
    const original = "DEMO-CLAIM-03 · original draft · needs review";
    const corrected = "DEMO-CLAIM-03 · corrected draft · passed scoped checks";

    async function review() {
      const responses = ["original", "corrected"].map(revision => page.waitForResponse(r =>
        r.url() === endpoint && r.request().postDataJSON().revision === revision));
      await run.click();
      return Promise.all(responses);
    }

    await page.goto(base, { waitUntil: "domcontentloaded" });
    const [before, after] = await review();
    for (const response of [before, after]) assert.equal(response.status(), 200);
    const originalReport = await before.json();
    const correctedReport = await after.json();
    assert.equal(originalReport.claim_id, correctedReport.claim_id);
    assert.deepEqual(originalReport.checks.map(c => [c.field, c.status]), [
      ["rendering_provider_id", "needs_review"], ["eligibility", "passed"],
    ]);
    assert.deepEqual(correctedReport.checks.map(c => c.status), ["passed", "passed"]);
    const result = page.getByText(original, { exact: false });
    await result.waitFor();
    const [originalText, correctedText] = (await result.innerText()).split(corrected);
    assert.match(originalText, /Observed: \(missing\)/);
    assert.match(originalText, /Billing staff should verify/);
    assert.match(correctedText, /Observed: DEMO-PROVIDER-03/);
    for (const text of [originalText, correctedText]) {
      assert.match(text, /DEMO-JUNIPER-R1, DEMO-VISIT-03/);
      assert.match(text, /eligibility — Passed/);
      assert.match(text, /DEMO-ELIG-03/);
    }

    for (const unavailable of ["corrected", "original"]) {
      await page.route(endpoint, route => route.request().postDataJSON().revision === unavailable
        ? route.fulfill({ status: 503, json: { error: "Temporary outage" } }) : route.continue());
      await review();
      await page.getByText(unavailable + " draft review unavailable", { exact: false }).waitFor();
      await page.getByText(unavailable === "corrected" ? original : corrected, { exact: false }).waitFor();
      assert.equal(await page.getByText(unavailable === "corrected" ? corrected : original, { exact: false }).count(), 0);
      await page.unroute(endpoint);
    }

    await page.route(endpoint, route => route.fulfill({ status: 503, json: { error: "Temporary outage" } }));
    await review();
    await page.getByText(/original draft review unavailable.*corrected draft review unavailable/).waitFor();
    assert.equal(await result.count(), 0);
    assert.equal(await page.getByText(corrected, { exact: false }).count(), 0);
    await page.unroute(endpoint);

    await review();
    await result.waitFor();
    assert.ok((await result.innerText()).includes(corrected));
    assert.equal(await page.getByText(/draft review unavailable/).count(), 0);
    assert.deepEqual((await (await page.request.get(base + "/api/cfo/actions/pending")).json()).actions, []);
    assert.equal(modelCalls, 0);
  });
});
