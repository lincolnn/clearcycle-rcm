import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, glob, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { chromium } from "playwright-core";

export const tool = (name, input = {}, id = name) => ({ type: "tool_use", id, name, input });

function createModelServer(respond, usage = { input_tokens: 1, output_tokens: 1 }) {
  return createServer(async (req, res) => {
    try {
      let body = "";
      for await (const chunk of req) body += chunk;
      const { messages, tools } = JSON.parse(body);
      const last = messages.at(-1).content;
      const results = Object.fromEntries((Array.isArray(last) ? last : [])
        .filter(block => block.type === "tool_result")
        .map(block => [block.tool_use_id, JSON.parse(block.content.replace(/^<untrusted-data[^>]*>\n|\n<\/untrusted-data>$/g, ""))]));
      const content = respond(messages, results, tools.map(tool => tool.name));
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        type: "message", role: "assistant", content,
        stop_reason: content[0].type === "tool_use" ? "tool_use" : "end_turn",
        usage,
      }));
    } catch (error) {
      res.writeHead(400).end(String(error));
    }
  });
}

export async function withWorkflowBrowser(t, port, respond, run, { preload, usage, env = {} } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "rcm-workflow-"));
  // Copy source only. Runtime case files, .env, credentials, and operator KB
  // uploads stay outside the disposable app.
  try {
    const sourcePatterns = ["package.json", "server/**/*.ts", "server/**/fixtures/*.json",
      "server/**/skills/library/*.json", "server/scheduler/jobs.json", "server/canon/*.md",
      "server/canon/agents/*.md", "server/canon/policies/*.md"];
    for await (const file of glob(sourcePatterns)) {
      await mkdir(dirname(join(dir, file)), { recursive: true });
      await copyFile(file, join(dir, file));
    }
    for (const name of ["dist", "node_modules"]) await symlink(resolve(name), join(dir, name), "dir");
    const model = createModelServer(respond, usage);
    await new Promise(resolve => model.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise(resolve => model.close(resolve)));
    const base = `http://127.0.0.1:${port}`;
    const serverArgs = preload ? ["--import", preload] : [];
    const server = spawn(process.execPath, [...serverArgs, "--import", "tsx", "server/index.ts"], {
      cwd: dir, env: { ...env, PATH: process.env.PATH, PORT: String(port), LISTEN_HOST: "127.0.0.1",
        DASHBOARD_ORIGIN: base, AUTH_USER: "review", AUTH_PASS: "synthetic", NODE_ENV: "production",
        ANTHROPIC_API_KEY: "fixture", ANTHROPIC_BASE_URL: `http://127.0.0.1:${model.address().port}` },
      stdio: ["ignore", "pipe", "inherit"],
    });
    try {
      let ready = false;
      for await (const line of createInterface({ input: server.stdout })) {
        if (line.includes("Backend server running on " + base)) { ready = true; break; }
      }
      assert.ok(ready, "isolated backend must start");
      const browser = await chromium.launch(process.env.CHROME_PATH
        ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" });
      try {
        const page = await browser.newPage({ httpCredentials: { username: "review", password: "synthetic" } });
        page.setDefaultTimeout(6000);
        await run({ page, base, dir });
      } finally { await browser.close(); }
    } finally {
      if (server.exitCode === null && server.signalCode === null) {
        const exited = once(server, "exit");
        server.kill();
        await exited;
      }
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}
