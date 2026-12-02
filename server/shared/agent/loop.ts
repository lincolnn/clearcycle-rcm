/**
 * Shared agent loop.
 *
 * Every agent (prior-auth, denials-appeals, revenue-intelligence,
 * medical-biller) runs the same non-streaming tool loop; only the agent
 * id, tool set, skills, and system prompt differ. Those are passed in as
 * an `AgentSpec`.
 *
 * Guard rails that live here so every agent gets them:
 *   - Prompt caching: the tools + system prompt are cached, and a moving
 *     breakpoint on the newest message caches the growing transcript, so
 *     each extra loop turn re-reads the prefix at the cache-read rate.
 *   - Turn cap: the loop stops after AGENT_MAX_LOOP_TURNS model calls.
 *   - Budget: the daily budget is checked before the turn AND after every
 *     model call, so one runaway request cannot blow far past the cap.
 *   - Truncation: a response cut off at max_tokens is flagged instead of
 *     being returned as if it were complete, and its (possibly partial)
 *     tool calls are not executed.
 */

import Anthropic from "@anthropic-ai/sdk";
import type {
  MessageParam,
  TextBlockParam,
  Tool,
  ToolResultBlockParam,
} from "@anthropic-ai/sdk/resources/messages.js";
import { buildAgentContext, type SkillLike } from "../context/builder.ts";
import { recordTurn } from "../../telemetry/events.ts";
import { wrapToolResult } from "../tools/untrustedWrap.ts";
import { priceUsd } from "../../telemetry/pricing.ts";
import { checkBudget } from "../../telemetry/budget.ts";
import type { ToolCallRecord } from "../../telemetry/schema.ts";

export const AGENT_MODEL = process.env.AGENT_MODEL || "claude-sonnet-4-20250514";
const MAX_OUTPUT_TOKENS = 3072;
const DEFAULT_MAX_LOOP_TURNS = 12;

export function maxLoopTurns(): number {
  const parsed = Number(process.env.AGENT_MAX_LOOP_TURNS);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_LOOP_TURNS;
}

export interface AgentSpec {
  agent_id: string;
  toolDefinitions: Tool[];
  executeTool: (name: string, input: Record<string, unknown>) => Promise<unknown>;
  matchSkills: (query: string) => SkillLike[];
  getSystemPrompt: (
    skillsBlock?: string,
    memoryBlock?: string,
    canonBlock?: string,
    userProfileBlock?: string
  ) => string;
}

export interface AskOptions {
  caller: string;
  correlation_id: string;
  depth: number;
}

export interface AskResult {
  answer: string;
  message_id: string;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number;
  latency_ms: number;
  turns_in_loop: number;
  tools_called: ToolCallRecord[];
  skills_matched: string[];
  error?: string;
}

/** Minimal client surface the loop needs — lets tests inject a fake. */
export interface MessagesClient {
  messages: {
    create: (
      params: Anthropic.MessageCreateParamsNonStreaming
    ) => Promise<Anthropic.Message>;
  };
}

let _client: Anthropic | null = null;
function getClient(): MessagesClient {
  if (!_client) {
    _client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  }
  return _client;
}

/**
 * Return a copy of `messages` with a cache breakpoint on the last block
 * of the newest message. The stored transcript stays unmarked, so there
 * is only ever one moving breakpoint (plus the one on the system prompt).
 */
export function withTranscriptCacheBreakpoint(
  messages: MessageParam[]
): MessageParam[] {
  const last = messages[messages.length - 1];
  if (!last || typeof last.content === "string" || last.content.length === 0) {
    return messages;
  }
  const blocks = last.content;
  const tail = blocks[blocks.length - 1];
  if (tail.type !== "tool_result" && tail.type !== "text") return messages;
  const marked = { ...tail, cache_control: { type: "ephemeral" as const } };
  return [
    ...messages.slice(0, -1),
    { ...last, content: [...blocks.slice(0, -1), marked] },
  ];
}

export async function runAgentLoop(
  spec: AgentSpec,
  question: string,
  opts: AskOptions,
  client: MessagesClient = getClient()
): Promise<AskResult> {
  const AGENT_ID = spec.agent_id;
  const startedAt = Date.now();
  const source = opts.caller === "cron" ? "scheduled" : opts.caller === "founder" ? "chat" : "delegation";
  const messageId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const budget = checkBudget(AGENT_ID);
  if (budget.exhausted) {
    recordTurn({
      ts: new Date(startedAt).toISOString(),
      agent_id: AGENT_ID,
      message_id: messageId,
      caller: opts.caller,
      source,
      model: AGENT_MODEL,
      tokens_in: 0,
      tokens_out: 0,
      cost_usd: 0,
      latency_ms: Date.now() - startedAt,
      turns_in_loop: 0,
      tools_called: [],
      skills_matched: [],
      error: "budget_exhausted",
      correlation_id: opts.correlation_id,
      depth: opts.depth,
    });
    return {
      answer: `Daily budget exhausted ($${budget.spent_usd} of $${budget.budget_usd}).`,
      message_id: messageId,
      tokens_in: 0,
      tokens_out: 0,
      cost_usd: 0,
      latency_ms: Date.now() - startedAt,
      turns_in_loop: 0,
      tools_called: [],
      skills_matched: [],
      error: "budget_exhausted",
    };
  }
  // Headroom left in today's budget; null = no budget configured.
  const budgetRemainingUsd =
    budget.budget_usd === null ? null : budget.budget_usd - budget.spent_usd;

  const { skillsBlock, memoryBlock, canonBlock, userProfileBlock, skillIdsUsed } =
    await buildAgentContext({
      agent_id: AGENT_ID,
      query: question,
      matchSkills: spec.matchSkills,
      includeMemory: true,
    });
  const systemPrompt =
    `[This is a ${opts.caller === "cron" ? "scheduled" : "delegated"} invocation from ${opts.caller}. Produce the requested briefing/output directly — no small talk.]\n\n` +
    spec.getSystemPrompt(skillsBlock, memoryBlock, canonBlock, userProfileBlock);
  // The breakpoint on the system block caches tools + system together
  // (tools render before system in the prompt prefix).
  const system: TextBlockParam[] = [
    { type: "text", text: systemPrompt, cache_control: { type: "ephemeral" } },
  ];

  let currentMessages: MessageParam[] = [{ role: "user", content: question }];
  let turnsInLoop = 0;
  let totalTokensIn = 0;
  let totalTokensOut = 0;
  let totalCacheCreation = 0;
  let totalCacheRead = 0;
  const toolsCalled: ToolCallRecord[] = [];
  let error: string | undefined;
  const answerParts: string[] = [];
  const turnCap = maxLoopTurns();

  const runningCost = () =>
    priceUsd(AGENT_MODEL, totalTokensIn, totalTokensOut, {
      cache_creation: totalCacheCreation,
      cache_read: totalCacheRead,
    });

  try {
    while (true) {
      turnsInLoop++;
      const response = await client.messages.create({
        model: AGENT_MODEL,
        max_tokens: MAX_OUTPUT_TOKENS,
        system,
        tools: spec.toolDefinitions,
        messages: withTranscriptCacheBreakpoint(currentMessages),
      });

      totalTokensIn += response.usage?.input_tokens ?? 0;
      totalTokensOut += response.usage?.output_tokens ?? 0;
      totalCacheCreation += response.usage?.cache_creation_input_tokens ?? 0;
      totalCacheRead += response.usage?.cache_read_input_tokens ?? 0;

      for (const b of response.content) {
        if (b.type === "text" && b.text) answerParts.push(b.text);
      }

      if (response.stop_reason === "max_tokens") {
        // Output was cut off. Any tool_use block may carry partial input,
        // so don't execute it; surface the truncation instead.
        error = "max_tokens_truncated";
        answerParts.push(
          "[Response truncated at the output-token limit — treat this as incomplete.]"
        );
        break;
      }

      const toolUseBlocks = response.content.filter((b) => b.type === "tool_use");
      if (toolUseBlocks.length === 0) break;

      if (turnsInLoop >= turnCap) {
        error = "max_turns_exceeded";
        answerParts.push(
          `[Stopped after ${turnCap} model calls without a final answer — treat this as incomplete.]`
        );
        break;
      }
      if (budgetRemainingUsd !== null && runningCost() >= budgetRemainingUsd) {
        error = "budget_exhausted";
        answerParts.push(
          `[Stopped mid-run: daily budget of $${budget.budget_usd} reached — treat this as incomplete.]`
        );
        break;
      }

      const toolResults: ToolResultBlockParam[] = await Promise.all(
        toolUseBlocks.map(async (block) => {
          const toolStart = Date.now();
          let ok = true;
          let errMsg: string | undefined;
          let result: unknown;
          try {
            result = await spec.executeTool(
              block.name,
              block.input as Record<string, unknown>
            );
            if (
              result &&
              typeof result === "object" &&
              "error" in result &&
              (result as { error?: string }).error
            ) {
              ok = false;
              errMsg = String((result as { error: string }).error);
            }
          } catch (err) {
            ok = false;
            errMsg = (err as Error).message;
            result = { error: errMsg };
          }
          toolsCalled.push({
            name: block.name,
            ...(block.name === "ask_agent" && result && typeof result === "object" && "agent_id" in result && typeof result.agent_id === "string" ? { delegated_to: result.agent_id } : {}),
            latency_ms: Date.now() - toolStart,
            ok,
            error: errMsg,
          });
          return {
            type: "tool_result" as const,
            tool_use_id: block.id,
            content: wrapToolResult(block.name, JSON.stringify(result)),
          };
        })
      );

      currentMessages = [
        ...currentMessages,
        { role: "assistant" as const, content: response.content },
        { role: "user" as const, content: toolResults },
      ];
    }
  } catch (err) {
    error = (err as Error).message;
  }

  const latency_ms = Date.now() - startedAt;
  const cost_usd = runningCost();

  recordTurn({
    ts: new Date(startedAt).toISOString(),
    agent_id: AGENT_ID,
    message_id: messageId,
    caller: opts.caller,
    source,
    model: AGENT_MODEL,
    tokens_in: totalTokensIn,
    tokens_out: totalTokensOut,
    cache_creation_tokens: totalCacheCreation,
    cache_read_tokens: totalCacheRead,
    cost_usd,
    latency_ms,
    turns_in_loop: turnsInLoop,
    tools_called: toolsCalled,
    skills_matched: skillIdsUsed,
    error,
    correlation_id: opts.correlation_id,
    depth: opts.depth,
  });

  const answer = answerParts.join("\n\n");
  return {
    answer: answer || (error ? `Error: ${error}` : ""),
    message_id: messageId,
    tokens_in: totalTokensIn,
    tokens_out: totalTokensOut,
    cost_usd,
    latency_ms,
    turns_in_loop: turnsInLoop,
    tools_called: toolsCalled,
    skills_matched: skillIdsUsed,
    error,
  };
}
