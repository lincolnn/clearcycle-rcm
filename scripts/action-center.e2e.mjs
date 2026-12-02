// Uses installed Google Chrome. Override with CHROME_PATH for Chromium.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { chromium } from "playwright-core";

test("reviewer can cancel a critical approval, retry, and reject a draft", { timeout: 60000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "rcm-browser-review-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const draft = {
    action_id: "browser-review-critical", action_type: "draft_document",
    category: "draft", status: "pending", risk_level: "critical",
    summary: "Synthetic critical draft", triggered_by: "test",
    triggered_at: new Date().toISOString(), expires_at: new Date(Date.now() + 3600000).toISOString(),
    preview: { type: "document", content: "Synthetic review document" },
    requires_typed_confirmation: true, confirmation_phrase: "APPROVE",
  };
  const second = { ...draft, action_id: "browser-review-low", risk_level: "low",
    summary: "Synthetic low-risk draft", requires_typed_confirmation: false, confirmation_phrase: null };
  const statePath = join(dir, "pending.json");
  await writeFile(statePath, JSON.stringify([draft, second]));
  const base = "http://127.0.0.1:31789";
  const server = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    env: { PATH: process.env.PATH, NODE_ENV: "production", PORT: "31789",
      LISTEN_HOST: "127.0.0.1", DASHBOARD_ORIGIN: base, AUTH_USER: "review", AUTH_PASS: "synthetic",
      ACTION_STATE_DIR: dir, RECONCILIATION_DB: join(dir, "worklist.sqlite"), SCHEDULER_ENABLED: "false", ANTHROPIC_API_KEY: "unused" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const exited = once(server, "exit");
      server.kill();
      await exited;
    }
  });
  let ready = false;
  for await (const line of createInterface({ input: server.stdout })) {
    if (line.includes("Backend server running on " + base)) { ready = true; break; }
  }
  assert.ok(ready, "isolated backend must start");
  const browser = await chromium.launch(process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" });
  t.after(() => browser.close());
  const context = await browser.newContext({ httpCredentials: { username: "review", password: "synthetic" } });
  context.setDefaultTimeout(6000);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", err => errors.push(err.message));
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: /^Action Center/ }).last().click();
  await page.getByText("live", { exact: true }).last().waitFor();
  const criticalCard = page.getByRole("group", { name: draft.summary });
  await criticalCard.getByRole("button", { name: "Preview" }).click();
  const modalApprove = page.getByRole("dialog", { name: "Review action" }).getByRole("button", { name: "Approve" });
  assert.equal(await modalApprove.isDisabled(), true);
  await page.getByPlaceholder("APPROVE", { exact: true }).fill("APPROVE");
  await page.clock.install();
  const approvals = [];
  page.on("request", req => {
    if (req.url() === base + "/api/cfo/action/approve") approvals.push(req.postDataJSON());
  });
  await modalApprove.click();
  await page.getByRole("button", { name: "Cancel Execution" }).click();
  await page.clock.runFor(11000);
  // Round trip after advancing the browser clock so queued requests reach the server.
  const queue = () => page.evaluate(async () => (await (await fetch("/api/cfo/actions/pending")).json()).actions);
  assert.equal((await queue()).find(a => a.action_id === draft.action_id)?.status, "pending");
  assert.deepEqual(approvals, [], "cancelled review must never submit an approval");

  await criticalCard.getByRole("button", { name: "Preview" }).click();
  await page.getByPlaceholder("APPROVE", { exact: true }).fill("APPROVE");
  await modalApprove.click();
  await page.clock.runFor(11000);
  await page.getByText("No completed actions yet", { exact: true }).waitFor({ state: "hidden", timeout: 15000 });
  assert.deepEqual(approvals, [{ action_id: draft.action_id, confirmation_phrase: "APPROVE" }]);
  // A draft under review in another tab must disappear there on rejection.
  const observer = await context.newPage();
  await observer.goto(base, { waitUntil: "domcontentloaded" });
  await observer.getByRole("button", { name: /^Action Center/ }).last().click();
  await observer.getByText("live", { exact: true }).last().waitFor();
  await observer.getByRole("group", { name: second.summary }).getByRole("button", { name: "Preview" }).click();
  const otherPreview = observer.getByRole("dialog", { name: "Review action" });
  await otherPreview.waitFor();
  await page.getByRole("button", { name: "Reject", exact: true }).click();
  await otherPreview.waitFor({ state: "hidden" });
  await observer.getByText("No pending actions", { exact: true }).waitFor();
  await page.getByText("No pending actions", { exact: true }).waitFor();
  assert.deepEqual(await queue(), []);
  assert.deepEqual(JSON.parse(await readFile(statePath, "utf8")), []);
  assert.deepEqual(errors, []);
});
