/**
 * Run with: tsx --test server/shared/tools/listAgents.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createListAgentsTool } from "./listAgents.ts";

test("list_agents excludes the calling agent itself", () => {
  const tool = createListAgentsTool("medical-biller");
  const out = tool.handler({}) as {
    agents: Array<{ id: string }>;
  };
  assert.ok(!out.agents.some((a) => a.id === "medical-biller"));
});

test("list_agents marks reachable peers with can_call:true", () => {
  // medical-biller can reach both sub-agents per the matrix.
  const billerView = createListAgentsTool("medical-biller").handler({}) as {
    agents: Array<{ id: string; can_call: boolean }>;
  };
  const pa = billerView.agents.find((a) => a.id === "prior-auth");
  const da = billerView.agents.find((a) => a.id === "denials-appeals");
  assert.ok(pa && pa.can_call, "medical-biller can call prior-auth");
  assert.ok(da && da.can_call, "medical-biller can call denials-appeals");
});

test("list_agents marks unreachable peers with can_call:false", () => {
  // prior-auth is a leaf — it cannot reach its sibling or the orchestrator.
  const paView = createListAgentsTool("prior-auth").handler({}) as {
    agents: Array<{ id: string; can_call: boolean }>;
  };
  const da = paView.agents.find((a) => a.id === "denials-appeals");
  assert.ok(da, "denials-appeals should be in the listing");
  assert.equal(da!.can_call, false, "prior-auth cannot call denials-appeals");

  const biller = paView.agents.find((a) => a.id === "medical-biller");
  assert.ok(biller, "medical-biller should be in the listing");
  assert.equal(biller!.can_call, false, "prior-auth cannot call medical-biller");
});

test("list_agents returns sample_questions for deployed peers", () => {
  const view = createListAgentsTool("medical-biller").handler({}) as {
    agents: Array<{ id: string; sample_questions: string[] }>;
  };
  const pa = view.agents.find((a) => a.id === "prior-auth");
  assert.ok(pa && pa.sample_questions.length > 0);
});

test("caller field on response matches the bound agent_id", () => {
  const view = createListAgentsTool("denials-appeals").handler({}) as {
    caller: string;
  };
  assert.equal(view.caller, "denials-appeals");
});
