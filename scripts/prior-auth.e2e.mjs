import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { tool, withWorkflowBrowser } from "./workflow-browser.mjs";

const recipient = "clinician@example.test";
const slot = "2026-11-02T16:00:00Z";

// Script only the model turns. Action inputs come from the queue that the
// real prior-auth tool returns, including the missing document and contact.
function triage(messages, results) {
  if (messages.length === 1) return [tool("read_prior_auths")];
  if (results.read_prior_auths) {
    const rows = results.read_prior_auths.prior_auths;
    const pended = rows.find(r => r.status === "pended");
    const stale = rows.find(r => r.status === "pending" && r.days_outstanding > 14);
    const denied = rows.find(r => r.status === "denied");
    const missing = pended.required_docs.filter(doc => !pended.docs_on_file.includes(doc));
    return [
      tool("propose_action", { action_type: "send_email", reason: pended.id + " missing documentation",
        inputs: { prior_auth_id: pended.id, recipient: pended.clinician_email, subject: "Records for " + pended.id,
          body: "Please provide the " + missing.join(", ") + "." } }, "email"),
      tool("propose_action", { action_type: "schedule_call", reason: stale.id + " payer follow-up",
        inputs: { prior_auth_id: stale.id, title: "Call " + stale.payer, proposed_slots: [slot],
          duration: 15, description: "Check status of " + stale.id } }, "call"),
      tool("log_denial_event", { denial_id: denied.id, type: "discovered",
        summary: "Denied authorization referred to the denial reviewer.", metadata: {
          prior_auth_id: denied.id, patient_ref: denied.patient_ref, payer: denied.payer } }),
    ];
  }
  assert.equal(results.email.status, "pending");
  assert.equal(results.call.status, "pending");
  assert.equal(results.log_denial_event.ok, true);
  return [{ type: "text", text: "Two follow-ups await review. The denied authorization was referred." }];
}

test("triage authorizations, review both follow-ups and hand off the denied case", { timeout: 45000 }, async t => {
  await withWorkflowBrowser(t, 31791, triage, async ({ page, base, dir }) => {
    const path = join(dir, "server/medical_biller/fixtures/prior-auths.json");
    const queue = JSON.parse(await readFile(path, "utf8"));
    queue.prior_auths[0].clinician_email = recipient;
    queue.prior_auths.push({ ...queue.prior_auths[2], id: "TEST-AUTH-STALE",
      submitted_at: "2026-10-10", days_outstanding: 21 });
    await writeFile(path, JSON.stringify(queue));

    await page.goto(base, { waitUntil: "domcontentloaded" });
    const workflow = page.getByText("Triage prior-auth queue", { exact: true }).locator("../..");
    const response = page.waitForResponse(r => r.url().endsWith("/api/prior-auth/ask"));
    await workflow.getByRole("button", { name: "Run" }).click();
    const result = await (await response).json();
    assert.equal(result.error, undefined);
    assert.ok(result.tools_called.every(tool => tool.ok));
    const pending = async () => (await (await page.request.get(base + "/api/cfo/actions/pending")).json()).actions;
    const actions = await pending();
    assert.equal(actions.length, 2);
    const email = actions.find(a => a.action_type === "send_email");
    const call = actions.find(a => a.action_type === "schedule_call");
    const cases = await (await page.request.get(base + "/api/denials-appeals/cases/DEMO-AUTH-04")).json();
    assert.equal(cases.status, "discovered");
    assert.equal(cases.events.length, 1);
    assert.equal(cases.events[0].agent_id, "prior-auth");

    await page.getByRole("button", { name: /^Action Center/ }).last().click();
    const dialog = page.getByRole("dialog");
    await page.getByRole("group", { name: email.summary }).getByRole("button", { name: "Preview" }).click();
    assert.ok((await dialog.innerText()).includes(recipient), "email preview must show the intended recipient");
    assert.match(await dialog.innerText(), /Please provide the progress note/);
    const approve = dialog.getByRole("button", { name: "Approve" });
    assert.ok(await approve.isDisabled());
    await dialog.getByRole("textbox").fill("confirm send");
    assert.ok(await approve.isEnabled());
    await dialog.getByRole("button", { name: "Close preview" }).click();
    await page.getByRole("group", { name: email.summary }).getByRole("button", { name: "Reject" }).click();
    await page.getByRole("group", { name: email.summary }).waitFor({ state: "hidden" });
    await page.getByRole("group", { name: call.summary }).getByRole("button", { name: "Preview" }).click();
    assert.ok((await dialog.innerText()).includes(slot), "call preview must show the proposed time and zone");
    await dialog.getByRole("button", { name: "Close preview" }).click();
    await page.getByRole("group", { name: call.summary }).getByRole("button", { name: "Reject" }).click();
    await page.getByText("No pending actions", { exact: true }).waitFor();
    assert.deepEqual(await pending(), []);
    assert.equal(email.preview.metadata.prior_auth_id, "DEMO-AUTH-01");
    assert.equal(call.preview.metadata.prior_auth_id, "TEST-AUTH-STALE");
    const audit = (await readFile(join(dir, "server/shared/logs/actions.log"), "utf8"))
      .trim().split("\n").map(line => JSON.parse(line));
    const events = id => audit.filter(row => row.action_id === id).map(row => row.event);
    assert.deepEqual(events(email.action_id), ["created", "rejected"]);
    assert.deepEqual(events(call.action_id), ["created", "rejected"]);
  });
});
