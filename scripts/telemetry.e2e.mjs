import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { tool, withWorkflowBrowser } from "./workflow-browser.mjs";

test("agent usage reconciles with dashboard cost, event detail and daily budget", { timeout: 45000 }, async t => {
  let calls = 0;
  function model(messages, results) {
    calls++;
    if (messages.length === 1) return [tool("read_prior_auths")];
    return [{ type: "text", text: `Reviewed ${results.read_prior_auths.prior_auths.length} authorizations.` }];
  }
  // At the app's Sonnet rates, each category contributes $0.000300 per call.
  const usage = { input_tokens: 100, output_tokens: 20, cache_creation_input_tokens: 80, cache_read_input_tokens: 1000 };
  const cost = 0.0024;
  await withWorkflowBrowser(t, 31797, model, async ({ page, base, dir }) => {
    await page.goto(base, { waitUntil: "domcontentloaded" });
    const run = page.getByText("Triage prior-auth queue", { exact: true }).locator("../..").getByRole("button", { name: "Run" });
    async function ask() {
      const response = page.waitForResponse(r => r.url().endsWith("/api/prior-auth/ask"));
      await run.click();
      return (await response).json();
    }
    const answer = await ask();
    assert.equal(answer.cost_usd, cost);
    assert.equal(answer.turns_in_loop, 2);
    const get = async path => (await page.request.get(base + "/api/telemetry/" + path)).json();
    const { events: [event] } = await get("events?agent=prior-auth");
    assert.equal(event.message_id, answer.message_id);
    assert.equal(event.cost_usd, cost);
    await page.getByRole("button", { name: "Telemetry" }).click();
    const card = page.getByRole("button", { name: /prior-auth/i });
    await card.getByText("$0.0024 / $0.0024", { exact: true }).waitFor();
    await page.getByText("Cost", { exact: true }).first().locator("..").getByText("$0.0024").waitFor();
    const row = page.getByRole("row").filter({ hasText: "prior-auth" });
    const cells = await row.getByRole("cell").allTextContents();
    assert.equal(cells[4], "2.4k", "token total includes cache reads and writes");
    assert.equal(cells[5], "$0.0024");
    assert.equal(cells[2], "chat");
    await row.click();
    await page.getByText(event.message_id, { exact: false }).waitFor();
    await page.getByText("160 written / 2000 read", { exact: true }).waitFor();
    await page.getByRole("button", { name: "✕" }).click();

    // The event stream is paginated. Accounting must still include the paid
    // turn after a busy agent records more than 10,000 subsequent events.
    const zero = { ...event, cost_usd: 0, tokens_in: 0, tokens_out: 0, cache_creation_tokens: 0,
      cache_read_tokens: 0, tools_called: [], skills_matched: [], turns_in_loop: 0, error: "budget_exhausted" };
    const rows = Array.from({ length: 10000 }, (_, i) => JSON.stringify({ ...zero, message_id: "fixture-" + i }));
    await appendFile(join(dir, "server/telemetry/events", event.ts.slice(0, 10) + ".jsonl"), rows.join("\n") + "\n");
    const { agents: [summary] } = await get("summary?agent=prior-auth");
    assert.equal(summary.turns, 10001);
    assert.equal(summary.cost_usd, cost);
    const budget = (await get("budgets")).budgets.find(b => b.agent_id === "prior-auth");
    assert.equal(budget.spent_usd, cost);
    assert.equal(budget.exhausted, true);
    await page.getByRole("button", { name: "Revenue Cycle", exact: true }).click();
    const blocked = await ask();
    assert.equal(blocked.error, "budget_exhausted");
    assert.equal(blocked.cost_usd, 0);
    assert.equal(calls, 2);
    await page.getByRole("button", { name: "Telemetry" }).click();
    await card.getByText("10002 turns").waitFor();
    await card.getByText("$0.0024 / $0.0024", { exact: true }).waitFor();
    await page.getByRole("row").filter({ hasText: "prior-auth" }).first().click();
    await page.getByText(/Error: budget_exhausted/).waitFor();
  }, { usage, env: { PRIOR_AUTH_DAILY_BUDGET_USD: String(cost) } });
});
