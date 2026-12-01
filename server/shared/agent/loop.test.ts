import { test } from "node:test";
import assert from "node:assert/strict";
import type Anthropic from "@anthropic-ai/sdk";
import {
  runAgentLoop,
  withTranscriptCacheBreakpoint,
  type AgentSpec,
  type MessagesClient,
} from "./loop.ts";

type CreateParams = Anthropic.MessageCreateParamsNonStreaming;

function message(
  content: unknown[],
  stop_reason: string,
  usage: Record<string, number> = {}
): Anthropic.Message {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "test",
    content,
    stop_reason,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5, ...usage },
  } as unknown as Anthropic.Message;
}

const toolUse = (id: string) => ({
  type: "tool_use",
  id,
  name: "read_queue",
  input: {},
});

function fakeClient(responses: (n: number) => Anthropic.Message) {
  const calls: CreateParams[] = [];
  const client: MessagesClient = {
    messages: {
      create: async (params) => {
        calls.push(structuredClone(params));
        return responses(calls.length);
      },
    },
  };
  return { client, calls };
}

function spec(executed: string[] = []): AgentSpec {
  return {
    // Unknown agent id → no canon/memory/budget for it; keeps the test hermetic.
    agent_id: "test-loop-agent",
    toolDefinitions: [
      {
        name: "read_queue",
        description: "test tool",
        input_schema: { type: "object", properties: {} },
      },
    ],
    executeTool: async (name) => {
      executed.push(name);
      return { rows: [] };
    },
    matchSkills: () => [],
    getSystemPrompt: () => "You are a test agent.",
  };
}

const OPTS = { caller: "eval", correlation_id: "corr_test", depth: 0 };

test("runs tools, then returns the final answer with cache breakpoints set", async () => {
  const executed: string[] = [];
  const { client, calls } = fakeClient((n) =>
    n === 1
      ? message([toolUse("tu_1")], "tool_use")
      : message([{ type: "text", text: "done" }], "end_turn", {
          cache_read_input_tokens: 100,
        })
  );

  const result = await runAgentLoop(spec(executed), "q", OPTS, client);

  assert.equal(result.answer, "done");
  assert.equal(result.error, undefined);
  assert.equal(result.turns_in_loop, 2);
  assert.deepEqual(executed, ["read_queue"]);

  // System prompt carries a cache breakpoint on every call.
  for (const c of calls) {
    assert.ok(Array.isArray(c.system));
    assert.deepEqual(c.system.at(-1)?.cache_control, { type: "ephemeral" });
  }
  // Second call: newest tool_result is marked, and only that block.
  const marked = JSON.stringify(calls[1].messages).match(/cache_control/g) ?? [];
  assert.equal(marked.length, 1);
  const lastMsg = calls[1].messages.at(-1)!;
  assert.ok(Array.isArray(lastMsg.content));
  assert.equal(lastMsg.content.at(-1)?.type, "tool_result");
  assert.ok("cache_control" in lastMsg.content.at(-1)!);
});

test("stops at the turn cap when the model never stops calling tools", async () => {
  const prev = process.env.AGENT_MAX_LOOP_TURNS;
  process.env.AGENT_MAX_LOOP_TURNS = "3";
  try {
    const executed: string[] = [];
    const { client, calls } = fakeClient((n) =>
      message([toolUse(`tu_${n}`)], "tool_use")
    );

    const result = await runAgentLoop(spec(executed), "q", OPTS, client);

    assert.equal(result.error, "max_turns_exceeded");
    assert.equal(calls.length, 3);
    assert.equal(result.turns_in_loop, 3);
    // Tools from the capped (third) response are not executed.
    assert.equal(executed.length, 2);
    assert.match(result.answer, /incomplete/);
  } finally {
    if (prev === undefined) delete process.env.AGENT_MAX_LOOP_TURNS;
    else process.env.AGENT_MAX_LOOP_TURNS = prev;
  }
});

test("flags max_tokens truncation and does not run partial tool calls", async () => {
  const executed: string[] = [];
  const { client, calls } = fakeClient(() =>
    message([{ type: "text", text: "Dear payer," }, toolUse("tu_1")], "max_tokens")
  );

  const result = await runAgentLoop(spec(executed), "q", OPTS, client);

  assert.equal(result.error, "max_tokens_truncated");
  assert.equal(calls.length, 1);
  assert.deepEqual(executed, []);
  assert.match(result.answer, /^Dear payer,/);
  assert.match(result.answer, /truncated/);
});

test("withTranscriptCacheBreakpoint leaves string content and the input untouched", () => {
  const plain = [{ role: "user" as const, content: "hi" }];
  assert.equal(withTranscriptCacheBreakpoint(plain), plain);

  const original = [
    {
      role: "user" as const,
      content: [{ type: "tool_result" as const, tool_use_id: "a", content: "x" }],
    },
  ];
  const out = withTranscriptCacheBreakpoint(original);
  assert.ok(!("cache_control" in original[0].content[0]));
  assert.ok("cache_control" in (out[0].content as object[])[0]);
});
