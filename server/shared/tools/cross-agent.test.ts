/**
 * Cross-agent integration test for the shared memory substrate.
 * Run with: tsx --test server/shared/tools/cross-agent.test.ts
 *
 * Exercises the wired tool registries by importing each agent's
 * tools/index module and pulling the remember/recall handlers out by
 * name. Proves the wiring at runtime, not just via the factory's
 * unit tests.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, unlinkSync } from "fs";
import { join } from "path";
import { entriesDir } from "../memory/index.ts";

import { executeTool as billerExec } from "../../medical_biller/tools/index.ts";
import { executeTool as priorAuthExec } from "../../prior_auth/tools/index.ts";
import { executeTool as denialsExec } from "../../denials_appeals/tools/index.ts";

const TEST_PREFIX = "__cross-agent-test__";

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

test("medical-biller writes shared; every agent can recall it", async () => {
  // Cross-agent visibility requires an explicit shared-scope opt-in.
  const writeOut = (await billerExec("remember", {
    id: `${TEST_PREFIX}biller-shared`,
    kind: "fact",
    title: "cross-agent-marker watermelon",
    body: "medical-biller noticed a denial pattern",
    scope: "shared",
  })) as { success: boolean; scope: string };
  assert.equal(writeOut.success, true);
  assert.equal(writeOut.scope, "shared");

  for (const [agent, exec] of [
    ["medical-biller", billerExec],
    ["prior-auth", priorAuthExec],
    ["denials-appeals", denialsExec],
  ] as const) {
    const r = (await exec("recall", { query: "watermelon" })) as {
      entries: Array<{ id: string; scope: string }>;
    };
    const ids = r.entries.map((e) => e.id);
    assert.ok(
      ids.includes(`${TEST_PREFIX}biller-shared`),
      `${agent} should be able to recall the shared medical-biller entry`
    );
  }
});

test("prior-auth writes private; only prior-auth recalls it; others see nothing", async () => {
  await priorAuthExec("remember", {
    id: `${TEST_PREFIX}pa-private`,
    kind: "fact",
    title: "cross-agent-marker durian",
    body: "prior-auth internal note",
    scope: "private",
  });

  const paRecall = (await priorAuthExec("recall", { query: "durian" })) as {
    entries: Array<{ id: string }>;
  };
  assert.ok(
    paRecall.entries.map((e) => e.id).includes(`${TEST_PREFIX}pa-private`),
    "prior-auth should see its own private entry"
  );

  for (const [agent, exec] of [
    ["medical-biller", billerExec],
    ["denials-appeals", denialsExec],
  ] as const) {
    const r = (await exec("recall", { query: "durian" })) as {
      entries: Array<{ id: string }>;
    };
    assert.ok(
      !r.entries.map((e) => e.id).includes(`${TEST_PREFIX}pa-private`),
      `${agent} must NOT see prior-auth's private entry`
    );
  }
});

test("a 'private' attempt cannot land in another agent's scope", async () => {
  // The tool-level invariant: scope:'private' always stamps the *bound*
  // agent id, never an arbitrary one.
  const out = (await billerExec("remember", {
    id: `${TEST_PREFIX}biller-attempt`,
    kind: "fact",
    title: "cross-agent-marker lychee",
    body: "medical-biller trying to write private",
    scope: "private",
  })) as { scope: string };
  assert.equal(out.scope, "medical-biller");
  // prior-auth must NOT see this entry.
  const paRecall = (await priorAuthExec("recall", { query: "lychee" })) as {
    entries: Array<{ id: string }>;
  };
  assert.ok(
    !paRecall.entries.map((e) => e.id).includes(`${TEST_PREFIX}biller-attempt`)
  );
});

test("an agent cannot update another agent's private memory by id", async () => {
  const entry = { id: TEST_PREFIX + "scope-update", kind: "fact", title: "scope test", body: "original" };
  await priorAuthExec("remember", entry);
  const result = await billerExec("remember", { ...entry, scope: "shared" }) as { error: string };
  assert.match(result.error, /outside this agent/);
});
