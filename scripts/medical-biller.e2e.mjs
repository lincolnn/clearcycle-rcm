import assert from "node:assert/strict";
import test from "node:test";
import { tool, withWorkflowBrowser } from "./workflow-browser.mjs";

const peers = [
  ["pre-submission", /pre-submission/i, "review_draft_claim"],
  ["eligibility-verification", /eligibility/i, "verify_eligibility"],
  ["prior-auth", /prior.auth/i, "read_prior_auths"],
  ["denials-appeals", /denial/i, "read_denials"],
  ["revenue-intelligence", /underpayment/i, "revenue_summary"],
];

const reply = text => [{ type: "text", text }];

function briefingModel(revenueUnavailable) {
  return (messages, results, tools) => {
    if (tools.includes("ask_agent")) {
      if (messages.length === 1) {
        // Only delegate work actually requested by the dashboard shortcut.
        return peers.filter(([, topic]) => topic.test(messages[0].content))
          .map(([id]) => tool("ask_agent", { agent_id: id, question: "Report " + id + " findings for DEMO-DEN-03 and the sample queues." }, id));
      }
      return reply(Object.values(results).filter(r => !r.error).map(r => r.answer).join("\n"));
    }
    if (revenueUnavailable && tools.includes("revenue_summary")) throw new Error("Synthetic specialist outage");
    if (messages.length === 1) {
      const [id, , name] = peers.find(([, , name]) => tools.includes(name));
      const input = ["pre-submission", "eligibility-verification"].includes(id) ? { case_id: "DEMO-DEN-03" } : {};
      return [tool(name, input)];
    }
    if (results.review_draft_claim) {
      const check = results.review_draft_claim.checks.find(c => c.field === "rendering_provider_id");
      return reply(`Provider review: ${check.status} (${check.evidence.join(", ")}).`);
    }
    if (results.verify_eligibility) {
      const [check] = results.verify_eligibility.checks;
      return reply(`Recorded eligibility: ${check.status} (${check.evidence.join(", ")}).`);
    }
    if (results.read_prior_auths) {
      const row = results.read_prior_auths.prior_auths.find(r => r.status === "pended");
      return reply(`${row.id} needs ${row.required_docs.filter(d => !row.docs_on_file.includes(d)).join(", ")}.`);
    }
    if (results.read_denials) {
      const rows = results.read_denials.denials;
      return reply(`${rows.length} denials total $${rows.reduce((s, r) => s + r.amount_usd, 0)}.`);
    }
    return reply(`Remittances show $${results.revenue_summary.totals.underpaid_usd} in underpayments.`);
  };
}

for (const partial of [false, true]) {
  test(partial ? "medical biller identifies a missing specialist report" : "medical biller combines all revenue-cycle reports", { timeout: 45000 }, async t => {
    await withWorkflowBrowser(t, 31793, briefingModel(partial), async ({ page, base }) => {
      await page.goto(base, { waitUntil: "domcontentloaded" });
      const card = page.getByText("Full revenue-cycle status", { exact: true }).locator("../..");
      const response = page.waitForResponse(r => r.url().endsWith("/api/medical-biller/ask"));
      await card.getByRole("button", { name: "Run" }).click();
      const res = await response;
      assert.equal(res.status(), 200);
      const run = await res.json();
      assert.equal(run.error, undefined);
      const calls = run.tools_called.filter(tool => tool.name === "ask_agent");
      assert.equal(calls.length, peers.length, "full briefing should request all five workstreams");
      assert.equal(calls.filter(c => !c.ok).length, partial ? 1 : 0, JSON.stringify(calls));

      const correlation = res.request().postDataJSON().correlation_id;
      const { events } = await (await page.request.get(base + "/api/telemetry/events")).json();
      const turns = events.filter(e => e.correlation_id === correlation);
      assert.equal(turns.length, 6);
      for (const [id, , name] of peers) {
        const turn = turns.find(e => e.agent_id === id);
        assert.equal(turn?.caller, "agent:medical-biller", id);
        assert.equal(turn.depth, 2);
        if (partial && id === "revenue-intelligence") assert.ok(turn.error);
        else assert.ok(turn.tools_called.some(call => call.ok && call.name === name), id);
      }
      for (const expected of ["DEMO-AUTH-01 needs progress note", "4 denials total $330",
        "Provider review: needs_review", "Recorded eligibility: passed (DEMO-ELIG-03)"]) {
        assert.ok(run.answer.includes(expected), expected);
      }
      if (partial) await page.getByRole("status").filter({ hasText: /incomplete.*Revenue Intelligence/i }).waitFor();
      else assert.ok(run.answer.includes("$35 in underpayments"));
      await page.getByText(run.answer, { exact: true }).waitFor();
      const pending = await (await page.request.get(base + "/api/cfo/actions/pending")).json();
      assert.deepEqual(pending.actions, []);
    });
  });
}
