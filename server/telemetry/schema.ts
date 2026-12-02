/**
 * Telemetry event — one per agent turn.
 *
 * A "turn" is a full user-visible answer: one call to runAgent, which may
 * internally loop over many Anthropic calls + tool executions. Tokens and
 * cost are summed across the loop; latency is wall-clock from request
 * receipt to final text written.
 */

export type AgentId = "jennie" | "cfo" | string;

export type TurnSource =
  | "chat" // user-initiated /chat
  | "heartbeat" // Jennie heartbeat poller (no LLM today, reserved)
  | "delegation" // agent-as-tool /ask
  | "scheduled"; // cron / delayed jobs

export type TurnCaller =
  | "founder"
  | `agent:${string}`
  | "heartbeat"
  | "cron"
  | string; // be permissive — unknown callers still record

export interface ToolCallRecord {
  delegated_to?: string;
  name: string;
  latency_ms: number;
  ok: boolean;
  error?: string;
}

export interface TelemetryEvent {
  ts: string;
  agent_id: AgentId;
  message_id: string;
  caller: TurnCaller;
  source: TurnSource;
  model: string;
  tokens_in: number;
  tokens_out: number;
  /** Tokens written to the prompt cache (billed at 1.25× input). */
  cache_creation_tokens?: number;
  /** Tokens read from the prompt cache (billed at 0.10× input). */
  cache_read_tokens?: number;
  cost_usd: number;
  latency_ms: number;
  turns_in_loop: number;
  tools_called: ToolCallRecord[];
  skills_matched: string[];
  rating?: number | null;
  error?: string | null;
  /** Optional correlation id that threads delegated sub-calls together. */
  correlation_id?: string;
  /** Optional depth in a delegation chain (0 = user root). */
  depth?: number;
}

export interface TelemetrySummary {
  agent_id: AgentId;
  window: string;
  turns: number;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number;
  latency_p50_ms: number;
  latency_p95_ms: number;
  error_rate: number;
  avg_rating: number | null;
  top_tools: Array<{ name: string; count: number }>;
  top_skills: Array<{ id: string; count: number }>;
}
