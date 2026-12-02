import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { tool, withWorkflowBrowser } from "./workflow-browser.mjs";

test("scheduled dispute survives a missed notification and receives one human decision", { timeout: 120000 }, async t => {
  let modelTurns = 0;
  function model(messages, results) {
    modelTurns++;
    if (messages.length === 1) return [tool("read_remittances", { underpaid_only: true })];
    if (results.read_remittances) {
      const line = results.read_remittances.lines[0];
      return [tool("propose_action", { action_type: "draft_underpayment_dispute",
        reason: "Scheduled review of " + line.id, inputs: { remittance_id: line.id } })];
    }
    assert.equal(results.propose_action.status, "pending");
    return [{ type: "text", text: "Dispute draft queued for review." }];
  }

  await withWorkflowBrowser(t, 31796, model, async ({ page, base, dir }) => {
    // HTTP stays available while the reviewer misses the realtime notification.
    const transport = "**/socket.io/**";
    await page.route(transport, route => route.abort());
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /^Action Center/ }).last().click();
    await page.getByText("No pending actions", { exact: true }).waitFor();
    const scheduler = await (await page.request.get(base + "/api/scheduler")).json();
    assert.equal(scheduler.enabled, true);
    assert.deepEqual(scheduler.recent_runs, []);

    // Wait for the actual minute timer. No manual tick or dashboard ask.
    const deadline = Date.now() + 85000;
    let state = scheduler;
    while (state.recent_runs.length < 2 && Date.now() < deadline) {
      await delay(500);
      state = await (await page.request.get(base + "/api/scheduler")).json();
    }
    assert.equal(state.recent_runs.length, 2, "both scheduled jobs must finish");
    const [blocked, completed] = state.recent_runs;
    assert.equal(completed.job_id, "underpayment-sweep");
    assert.equal(completed.ok, true);
    assert.equal(blocked.error, "budget_exhausted");
    assert.equal(blocked.ok, false);
    assert.equal(modelTurns, 3);
    assert.ok(state.jobs.every(job => !job.due_now));
    const pending = async () => (await (await page.request.get(base + "/api/cfo/actions/pending")).json()).actions;
    const actions = await pending();
    assert.equal(actions.length, 1);
    const [draft] = actions;
    assert.equal(draft.status, "pending");
    assert.equal(draft.preview.metadata.disputed_amount, 25);

    await page.unroute(transport);
    await page.getByText("live", { exact: true }).last().waitFor({ timeout: 35000 });
    await page.getByRole("group", { name: draft.summary }).getByRole("button", { name: "Preview" }).click();
    const dialog = page.getByRole("dialog");
    assert.match(await dialog.innerText(), /DEMO-PAID-CLAIM-01/);
    const decision = page.waitForResponse(r => r.url().endsWith("/api/cfo/action/approve"));
    await dialog.getByRole("button", { name: "Approve" }).click();
    assert.equal((await decision).status(), 200);
    await page.getByText("No pending actions", { exact: true }).waitFor();
    assert.deepEqual(await pending(), []);
    const audit = (await readFile(join(dir, "server/shared/logs/actions.log"), "utf8")).trim()
      .split("\n").map(line => JSON.parse(line)).filter(row => row.action_id === draft.action_id);
    assert.deepEqual(audit.map(row => row.event), ["created", "approved", "executing", "completed"]);
    const { events } = await (await page.request.get(base + "/api/telemetry/events?source=scheduled")).json();
    for (const run of [completed, blocked]) {
      const event = events.find(e => e.correlation_id === `cron_${run.job_id}_${Date.parse(run.started_at)}`);
      assert.equal(event?.caller, "cron", run.job_id);
      assert.equal(event.error, run.error);
    }
  }, { preload: new URL("./fixtures/scheduled-jobs.mjs", import.meta.url).href });
});
