/**
 * Run with: tsx server/shared/tools/index.test.ts
 *
 * Touches the real entries dir; uses a TEST_PREFIX and cleans up after.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, unlinkSync } from "fs";
import { join } from "path";
import { entriesDir } from "../memory/index.ts";
import { createRememberTool } from "./remember.ts";
import { createRecallTool } from "./recall.ts";

const TEST_PREFIX = "__shared-tools-test__";

after(() => {
  const dir = entriesDir();
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir)) {
    if (f.startsWith(TEST_PREFIX)) {
      try {
        unlinkSync(join(dir, f));
      } catch {
        // ignore
      }
    }
  }
});

test("remember defaults to scope:agent_id (private) when scope is omitted", () => {
  // CSO 2026-04-28 finding 2 — default flipped from shared → private to
  // prevent cross-agent contamination from prompt-injected facts.
  const { handler } = createRememberTool("jennie");
  const out = handler({
    id: `${TEST_PREFIX}default`,
    kind: "fact",
    title: "default scope tool test",
    body: "no scope passed",
  }) as { scope: string };
  assert.equal(out.scope, "jennie");
});

test("remember with scope:'shared' opts in to cross-agent visibility", () => {
  const { handler } = createRememberTool("jennie");
  const out = handler({
    id: `${TEST_PREFIX}explicit-shared`,
    kind: "fact",
    title: "explicit shared scope",
    body: "explicitly shared",
    scope: "shared",
  }) as { scope: string };
  assert.equal(out.scope, "shared");
});

test("remember with scope:'private' stamps scope to the bound agent_id", () => {
  const { handler } = createRememberTool("cfo");
  const out = handler({
    id: `${TEST_PREFIX}private`,
    kind: "fact",
    title: "private scope tool test",
    body: "scope private",
    scope: "private",
  }) as { scope: string };
  assert.equal(out.scope, "cfo");
});

test("remember ignores model attempts to inject a different agent's scope", () => {
  const { handler } = createRememberTool("medical-biller");
  // Model passes "shared" — we honor "shared" regardless of agent.
  const sharedOut = handler({
    id: `${TEST_PREFIX}forge-shared`,
    kind: "fact",
    title: "forge attempt",
    body: "model says shared",
    scope: "shared",
  }) as { scope: string };
  assert.equal(sharedOut.scope, "shared");

  // Model passes "private" — we stamp the agent's own id, not whatever
  // the model might try to put there. (The schema enum forbids other
  // values, but defense in depth.)
  const privateOut = handler({
    id: `${TEST_PREFIX}forge-private`,
    kind: "fact",
    title: "forge attempt private",
    body: "model says private",
    scope: "private",
  }) as { scope: string };
  assert.equal(privateOut.scope, "medical-biller");
});

test("recall is scoped to the bound agent — sees shared + own, not other agents' private", () => {
  const remember = createRememberTool("jennie").handler;
  remember({
    id: `${TEST_PREFIX}recall-shared`,
    kind: "fact",
    title: "recall-marker mango",
    body: "shared body",
    scope: "shared",
  });

  // Write a private cfo entry directly via cfo's remember.
  createRememberTool("cfo").handler({
    id: `${TEST_PREFIX}recall-cfo`,
    kind: "fact",
    title: "recall-marker mango",
    body: "cfo body",
    scope: "private",
  });

  const cfoRecall = createRecallTool("cfo").handler({
    query: "mango",
  }) as { count: number; entries: Array<{ id: string }> };
  const ids = cfoRecall.entries.map((e) => e.id);
  assert.ok(ids.includes(`${TEST_PREFIX}recall-shared`), "cfo sees shared");
  assert.ok(ids.includes(`${TEST_PREFIX}recall-cfo`), "cfo sees own");

  const billerRecall = createRecallTool("medical-biller").handler({
    query: "mango",
  }) as { entries: Array<{ id: string }> };
  const billerIds = billerRecall.entries.map((e) => e.id);
  assert.ok(billerIds.includes(`${TEST_PREFIX}recall-shared`), "biller sees shared");
  assert.ok(
    !billerIds.includes(`${TEST_PREFIX}recall-cfo`),
    "biller does NOT see cfo-private"
  );
});

test("tool definitions name and description match expectations", () => {
  const r = createRememberTool("jennie").definition;
  assert.equal(r.name, "remember");
  assert.match(r.description ?? "", /shared/i);

  const c = createRecallTool("jennie").definition;
  assert.equal(c.name, "recall");
  assert.match(c.description ?? "", /memory/i);
});
