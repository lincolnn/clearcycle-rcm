import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { io } from "socket.io-client";
import { getDoc, deleteDoc } from "../denials_appeals/kb/store.ts";
import { skillPath } from "../skills/registry.ts";
import { getSlackThreadContext, withSlackThreadContext } from "../denials_appeals/inbound/threadContext.ts";
import { beginDelegationContext, getDelegationContext, withDelegationContext } from "../shared/delegation/context.ts";

test("document and skill stores require single-component ids", () => {
  assert.equal(getDoc("nested/document"), null);
  assert.equal(deleteDoc("nested/document"), false);
  assert.equal(skillPath("medical-biller", "nested/skill"), null);
  assert.equal(skillPath("constructor", "example"), null);
});

test("overlapping turns retain their own thread and delegation context", async () => {
  await Promise.all(["one", "two"].map(id => withDelegationContext(async () => {
    beginDelegationContext(id, "founder");
    await withSlackThreadContext({ channel_id: id, thread_ts: id, bot_token: "", denial_id: id }, async () => {
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(getSlackThreadContext()?.thread_ts, id);
      assert.equal(getDelegationContext()?.correlation_id, id);
    });
  })));
  assert.equal(getSlackThreadContext(), null);
  assert.equal(getDelegationContext(), null);
});

test("production HTTP and realtime dashboard enforce access controls", { timeout: 20000 }, async t => {
  const origin = "https://dashboard.example";
  const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    env: {
      PATH: process.env.PATH, PORT: "0", NODE_ENV: "production", LISTEN_HOST: "127.0.0.1",
      AUTH_USER: "test", AUTH_PASS: "temporary", AGENT_RATE_LIMIT_PER_MIN: "1",
      DASHBOARD_ORIGIN: origin, ANTHROPIC_API_KEY: "unused",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
  });
  const lines = createInterface({ input: child.stdout });
  let base = "";
  for await (const line of lines) {
    const match = line.match(/Backend server running on (http:\/\/127\.0\.0\.1:\d+)/);
    if (match) { base = match[1]; break; }
  }
  assert.ok(base, "backend must start");
  const authorization = "Basic " + Buffer.from("test:temporary").toString("base64");
  const headers = { authorization, origin };
  assert.equal((await fetch(base + "/api/health")).status, 401);
  const health = await fetch(base + "/api/health", { headers });
  assert.equal(health.status, 200);
  assert.equal(health.headers.get("cache-control"), "no-store");
  assert.equal((await fetch(base + "/api/cfo/actions/pending", { headers })).status, 200);
  if (existsSync("dist/index.html")) {
    assert.equal((await fetch(base + "/")).status, 401);
    assert.equal((await fetch(base + "/", { headers })).status, 200);
    if (existsSync("dist/denial-demo.html")) {
      const demo = await fetch(base + "/denial-demo.html", { headers });
      const script = (await demo.text()).match(/<script>([\s\S]*?)<\/script>/)?.[1];
      assert.ok(script);
      const hash = createHash("sha256").update(script).digest("base64");
      assert.ok(demo.headers.get("content-security-policy")?.includes("'sha256-" + hash + "'"));
    }
  }
  assert.equal((await fetch(base + "/api/health", { headers: { ...headers, origin: "https://other.example" } })).status, 403);
  const kb = base + "/api/denials-appeals/kb";
  const upload = await fetch(kb, {
    method: "POST", headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ title: "Synthetic security test " + crypto.randomUUID(),
      content_type: "text", content: "Synthetic test document", encoding: "utf8" }),
  });
  assert.equal(upload.status, 201);
  const docUrl = kb + "/" + (await upload.json()).doc_id;
  try {
    assert.equal((await fetch(docUrl)).status, 401);
    assert.equal((await (await fetch(docUrl, { headers })).json()).content, "Synthetic test document");
  } finally {
    assert.equal((await fetch(docUrl, { headers, method: "DELETE" })).status, 200);
  }
  assert.equal((await fetch(docUrl, { headers })).status, 404);
  const polling = base + "/socket.io/?EIO=4&transport=polling";
  assert.ok((await fetch(polling)).status >= 400);
  assert.equal((await fetch(polling, { headers })).status, 200);
  const socket = io(base, { transports: ["websocket"], extraHeaders: headers, reconnection: false });
  t.after(() => { socket.close(); });
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("connect_error", reject);
  });
  const ask = () => fetch(base + "/api/prior-auth/ask", {
    method: "POST", headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ caller: "eval" }),
  });
  assert.equal((await ask()).status, 400);
  assert.equal((await ask()).status, 429);
});
