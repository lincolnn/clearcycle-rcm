// A local Messages API fixture chooses the tools. The agent loop, tool results,
// KB, rendered packet, approval gate, and case log are the production code.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { tool, withWorkflowBrowser } from "./workflow-browser.mjs";
import { PDFParse } from "pdf-parse";

const denialId = "DEMO-DEN-01";
const clause = "The sample plan reviews documented progress toward a functional goal.";
const title = "Fictional therapy review policy";

function modelFixture() {
  let denial;
  let policy;
  return (messages, results) => {
    let content;
    if (messages.length === 1) {
      content = [tool("read_denials"), tool("list_kb_docs")];
    } else if (results.read_denials) {
      denial = results.read_denials.denials.find(row => row.id === denialId);
      policy = results.list_kb_docs.docs.find(doc => doc.title === title);
      content = [tool("read_kb_doc", { doc_id: policy.doc_id }), tool("log_denial_event", {
        denial_id: denial.id, type: "triaged", summary: "Reviewed the sample denial.",
        metadata: { classification: "appealable" },
      })];
    } else if (results.read_kb_doc) {
      content = [tool("assemble_appeals_packet", {
        denial_id: denial.id, payer: denial.payer, amount_usd: denial.amount_usd,
        patient_ref: denial.patient_ref, reason_code: denial.reason_code,
        appeal_letter_markdown: `Please reconsider ${denial.claim_id}. ${denial.clinical_summary}\n\n${policy.title}: ${results.read_kb_doc.text}`,
        kb_doc_ids: [policy.doc_id], reason: "Review the sample policy and visit note.",
      })];
    } else {
      assert.equal(results.assemble_appeals_packet.status, "pending");
      content = [{ type: "text", text: "Appeal ready for review." }];
    }
    return content;
  };
}

test("build a cited appeals packet, download it, and approve the denial case", { timeout: 45000 }, async t => {
  await withWorkflowBrowser(t, 31790, modelFixture(), async ({ page, base, dir }) => {
    const api = page.request;
    const prefix = base + "/api/denials-appeals";
    const upload = await api.post(prefix + "/kb", { data: { title, content: clause,
      content_type: "text", encoding: "utf8" } });
    assert.equal(upload.status(), 201);
    await page.goto(base, { waitUntil: "domcontentloaded" });
    const run = page.getByText("Build appeals packet (with KB citations)", { exact: true }).locator("../..").getByRole("button", { name: "Run" });
    const ask = page.waitForResponse(r => r.url() === prefix + "/ask");
    await run.click();
    const result = await (await ask).json();
    assert.equal(result.error, undefined);
    assert.ok(result.tools_called.every(tool => tool.ok));
    const caseDetail = async () => (await api.get(prefix + "/cases/" + denialId)).json();
    const draft = await caseDetail();
    assert.equal(draft.status, "awaiting_approval");
    assert.deepEqual(draft.events.map(e => e.type), ["triaged", "packet_drafted"]);
    await page.getByRole("button", { name: /^Action Center/ }).last().click();
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    const dialog = page.getByRole("dialog");
    assert.match(await dialog.innerText(), /DEMO-CLAIM-01/);
    await dialog.getByText(clause, { exact: false }).last().waitFor();
    const [download] = await Promise.all([page.waitForEvent("download", { timeout: 5000 }),
      dialog.getByText("Download PDF", { exact: true }).click()]);
    assert.equal(download.suggestedFilename(), "appeals-packet-" + denialId + ".pdf");
    const pdf = new PDFParse({ data: new Uint8Array(await readFile(await download.path())) });
    try {
      const parsed = await pdf.getText();
      assert.ok(parsed.pages.every(p => p.text.includes(denialId)), "each PDF page must carry the denial identifier");
      const text = parsed.text.replace(/\s+/g, " ");
      for (const expected of [denialId, "DEMO-CLAIM-01", "$145.00", title, clause]) assert.ok(text.includes(expected), expected);
    } finally { await pdf.destroy(); }
    const decision = page.waitForResponse(r => r.url().endsWith("/api/cfo/action/approve"));
    await dialog.getByRole("button", { name: "Approve" }).click();
    assert.equal((await decision).status(), 200);
    await page.getByText("No pending actions", { exact: true }).waitFor();
    const approved = await caseDetail();
    assert.equal(approved.status, "approved");
    assert.deepEqual(approved.events.map(e => e.type), ["triaged", "packet_drafted", "packet_approved"]);
    assert.equal(approved.events.at(-1).action_id, draft.events.at(-1).action_id);
    // Each completion is also recorded in the durable action audit.
    const audit = (await readFile(join(dir, "server/shared/logs/actions.log"), "utf8"))
      .trim().split("\n").map(line => JSON.parse(line));
    assert.equal(audit.filter(row => row.action_id === draft.events.at(-1).action_id && row.event === "completed").length, 1);
  });
});
