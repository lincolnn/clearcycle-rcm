/**
 * Run with: tsx server/shared/context/history.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { compactHistory, type ChatMessage } from "./history.ts";

function turn(role: "user" | "assistant", n: number): ChatMessage {
  return { role, content: `${role} message ${n}` };
}

function genHistory(count: number): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (let i = 0; i < count; i++) {
    out.push(turn(i % 2 === 0 ? "user" : "assistant", i));
  }
  return out;
}

test("passthrough below threshold", async () => {
  const h = genHistory(6);
  const r = await compactHistory(h);
  assert.equal(r.source, "passthrough");
  assert.equal(r.droppedCount, 0);
  assert.equal(r.messages.length, 6);
});

test("passthrough at exactly threshold (default 7)", async () => {
  const h = genHistory(7);
  const r = await compactHistory(h);
  assert.equal(r.source, "passthrough");
  assert.equal(r.messages.length, 7);
});

test("compacts just above the new default threshold", async () => {
  const h = genHistory(8);
  const r = await compactHistory(h);
  assert.equal(r.source, "heuristic");
  // head=1, tail=6, middle=8-1-6=1 dropped
  assert.equal(r.droppedCount, 1);
  assert.equal(r.messages.length, 8); // 1 + placeholder + 6
});

test("heuristic compaction above threshold", async () => {
  const h = genHistory(20);
  const r = await compactHistory(h);
  assert.equal(r.source, "heuristic");
  // Default config: head=1, tail=6, dropped=20-1-6=13
  assert.equal(r.droppedCount, 13);
  // Output: 1 head + 1 placeholder + 6 tail = 8
  assert.equal(r.messages.length, 8);
});

test("placeholder message has assistant role and is clearly synthetic", async () => {
  const h = genHistory(20);
  const r = await compactHistory(h);
  const placeholder = r.messages[1];
  assert.equal(placeholder.role, "assistant");
  assert.match(placeholder.content, /Conversation summary placeholder/);
  assert.match(placeholder.content, /13 earlier turns omitted/);
});

test("head and tail messages are preserved verbatim", async () => {
  const h = genHistory(20);
  const r = await compactHistory(h);
  // Head is history[0]
  assert.deepEqual(r.messages[0], h[0]);
  // Tail is history[14..19]
  for (let i = 0; i < 6; i++) {
    assert.deepEqual(r.messages[2 + i], h[14 + i]);
  }
});

test("custom head/tail sizes are honored", async () => {
  const h = genHistory(20);
  const r = await compactHistory(h, { headVerbatim: 2, recentVerbatim: 4 });
  // 2 head + 1 placeholder + 4 tail = 7
  assert.equal(r.messages.length, 7);
  assert.equal(r.droppedCount, 14);
});

test("pathological config (head + tail >= length) returns passthrough", async () => {
  const h = genHistory(15);
  const r = await compactHistory(h, { headVerbatim: 10, recentVerbatim: 10 });
  assert.equal(r.source, "passthrough");
  assert.equal(r.messages.length, 15);
});

test("custom summarizer replaces placeholder content", async () => {
  const h = genHistory(20);
  const summarizer = async (dropped: ChatMessage[]) =>
    `[summarized ${dropped.length} turns]`;
  const r = await compactHistory(h, { summarizer });
  assert.equal(r.source, "summarized");
  assert.equal(r.messages[1].content, "[summarized 13 turns]");
});

test("summarizer error falls back to heuristic without failing the turn", async () => {
  const h = genHistory(20);
  const summarizer = async () => {
    throw new Error("boom");
  };
  const r = await compactHistory(h, { summarizer });
  assert.equal(r.source, "heuristic");
  assert.match(r.messages[1].content, /summary placeholder/);
});

test("can lower passThroughThreshold to test on short histories", async () => {
  const h = genHistory(6);
  const r = await compactHistory(h, {
    passThroughThreshold: 4,
    headVerbatim: 1,
    recentVerbatim: 2,
  });
  assert.equal(r.source, "heuristic");
  assert.equal(r.droppedCount, 3);
  assert.equal(r.messages.length, 4); // 1 + placeholder + 2
});
