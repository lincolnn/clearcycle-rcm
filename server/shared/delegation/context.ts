import { AsyncLocalStorage } from "node:async_hooks";

export interface DelegationContext {
  correlation_id: string;
  /** The immediate caller of this turn ("founder" | "agent:<id>" | "cron"). */
  caller: string;
  /** Hops so far in the chain that led here. Newest last. */
  chain: string[];
  /** Current depth (0 = no delegations yet from this turn). */
  depth: number;
  /** Recorded sub-delegations made *from* this turn, for UI/telemetry. */
  traces: DelegationTrace[];
}

export interface DelegationTrace {
  agent_id: string;
  question: string;
  answer: string;
  latency_ms: number;
  cost_usd: number;
  tokens_in: number;
  tokens_out: number;
  error?: string;
}

const contexts = new AsyncLocalStorage<DelegationContext | null>();

export function withDelegationContext<T>(run: () => T): T {
  return contexts.run(null, run);
}

/**
 * Open a delegation context for the current turn.
 *
 * @param correlation_id Stable id linking all spans of one user request
 * @param caller Who is initiating ("founder" | "agent:<id>" | "cron")
 * @param inherited_chain If this turn was itself triggered by another
 *   agent's delegation, pass the chain that arrived in the request body
 *   so loop detection sees the full history. Falls back to [caller].
 */
export function beginDelegationContext(
  correlation_id: string,
  caller: string,
  inherited_chain?: string[]
): DelegationContext {
  const chain =
    inherited_chain && inherited_chain.length > 0
      ? [...inherited_chain]
      : [caller];
  const ctx: DelegationContext = {
    correlation_id,
    caller,
    chain,
    depth: 0,
    traces: [],
  };
  contexts.enterWith(ctx);
  return ctx;
}

export function getDelegationContext(): DelegationContext | null {
  return contexts.getStore() ?? null;
}

export function getDelegationTraces(): DelegationTrace[] {
  return contexts.getStore()?.traces ?? [];
}

export function clearDelegationContext() {
  contexts.enterWith(null);
}
