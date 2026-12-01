/**
 * Run with: tsx --test server/shared/tools/askAgent.test.ts
 *
 * Exercises the pre-flight checks inside askAgent's handler — auth,
 * self-call rejection, loop detection, depth cap, missing context.
 * The actual HTTP dispatch path is not tested here (would require a
 * running server); those rely on the route-level tests in routes/*.
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createAskAgentTool } from "./askAgent.ts";
import {
  beginDelegationContext,
  clearDelegationContext,
} from "../delegation/context.ts";

beforeEach(() => clearDelegationContext());

test("rejects when no delegation context is open", async () => {
  const tool = createAskAgentTool("medical-biller");
  const r = (await tool.handler({
    agent_id: "prior-auth",
    question: "anything",
  })) as { error: string };
  assert.match(r.error, /Delegation context missing/);
});

test("rejects self-call", async () => {
  beginDelegationContext("corr_test", "agent:medical-biller");
  const tool = createAskAgentTool("medical-biller");
  const r = (await tool.handler({
    agent_id: "medical-biller",
    question: "anything",
  })) as { error: string };
  assert.match(r.error, /Cannot ask yourself/);
});

test("rejects unknown agent_id", async () => {
  beginDelegationContext("corr_test", "agent:medical-biller");
  const tool = createAskAgentTool("medical-biller");
  const r = (await tool.handler({
    agent_id: "phantom-agent",
    question: "anything",
  })) as { error: string };
  assert.match(r.error, /Unknown agent_id/);
});

test("rejects unauthorized lateral call between sub-agents", async () => {
  // prior-auth is a leaf — not authorized to call its sibling.
  beginDelegationContext("corr_test", "agent:prior-auth");
  const tool = createAskAgentTool("prior-auth");
  const r = (await tool.handler({
    agent_id: "denials-appeals",
    question: "classify this denial",
  })) as { error: string };
  assert.match(r.error, /Not authorized/);
});

test("rejects when target agent is already in the chain (loop)", async () => {
  // medical-biller → prior-auth is allowed; if prior-auth is already in
  // the chain it's a loop.
  beginDelegationContext("corr_test", "agent:medical-biller", [
    "founder",
    "agent:medical-biller",
    "agent:prior-auth",
  ]);
  const tool = createAskAgentTool("medical-biller");
  const r = (await tool.handler({
    agent_id: "prior-auth",
    question: "anything",
  })) as { error: string };
  assert.match(r.error, /Loop detected/);
});

test("rejects when depth would exceed MAX_DELEGATION_DEPTH", async () => {
  const ctx = beginDelegationContext("corr_test", "agent:medical-biller");
  ctx.depth = 99; // way beyond limit
  const tool = createAskAgentTool("medical-biller");
  const r = (await tool.handler({
    agent_id: "prior-auth",
    question: "anything",
  })) as { error: string };
  assert.match(r.error, /depth limit/);
});

test("tool definition surfaces deployed peer roster in description", () => {
  const tool = createAskAgentTool("medical-biller");
  const desc = tool.definition.description ?? "";
  assert.match(desc, /prior-auth/);
  assert.match(desc, /denials-appeals/);
  // medical-biller is the bound caller — excluded from the peer list.
  assert.ok(
    !desc.includes("- medical-biller:"),
    "should not list self as a peer"
  );
});
