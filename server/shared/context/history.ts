/**
 * Conversation history compaction.
 *
 * For long sessions, sending all 20+ prior turns verbatim wastes
 * tokens and risks running over the model's context window. This
 * module provides a single compactor used by every agent: keep a
 * head (the original ask) + tail (the recent turns) verbatim, and
 * collapse the middle into a placeholder noting how many turns were
 * dropped.
 *
 * v1 is heuristic-only — no LLM call, deterministic, free. The
 * `summarizer` option exists as a seam: pass an async function that
 * summarizes the middle window into a single string, and the
 * compactor will use it instead of the placeholder. A future commit
 * can add a Claude-backed summarizer without changing call sites.
 */

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface CompactHistoryOpts {
  /** Keep the last N messages verbatim. Default 6. */
  recentVerbatim?: number;
  /** Keep the first N messages verbatim (anchors the original ask). Default 1. */
  headVerbatim?: number;
  /**
   * Below this length, return history unchanged. Default 10. Set
   * lower to test compaction in short sessions.
   */
  passThroughThreshold?: number;
  /**
   * Optional async summarizer for the middle window. If provided,
   * its return value replaces the heuristic placeholder. The
   * compactor passes it the dropped messages in order.
   */
  summarizer?: (dropped: ChatMessage[]) => Promise<string>;
}

export interface CompactedHistory {
  messages: ChatMessage[];
  source: "passthrough" | "heuristic" | "summarized";
  droppedCount: number;
}

const DEFAULTS = {
  recentVerbatim: 6,
  headVerbatim: 1,
  // Below this many messages, send history verbatim. Lowered from 10 → 7
  // so that as soon as you have head(1) + tail(6) + at least one droppable
  // middle turn, we start compacting the middle. At ~150 tokens/turn,
  // every dropped pair saves ~300 input tokens per call.
  passThroughThreshold: 7,
};

/**
 * Compact a conversation history. Async because optional summarizer
 * may be async; the heuristic path resolves immediately.
 */
export async function compactHistory(
  history: ChatMessage[],
  opts: CompactHistoryOpts = {}
): Promise<CompactedHistory> {
  const cfg = { ...DEFAULTS, ...opts };

  if (history.length <= cfg.passThroughThreshold) {
    return {
      messages: [...history],
      source: "passthrough",
      droppedCount: 0,
    };
  }

  // Pathological config: head + tail covers the whole history → no compaction needed.
  if (cfg.headVerbatim + cfg.recentVerbatim >= history.length) {
    return {
      messages: [...history],
      source: "passthrough",
      droppedCount: 0,
    };
  }

  const head = history.slice(0, cfg.headVerbatim);
  const tail = history.slice(history.length - cfg.recentVerbatim);
  const middle = history.slice(cfg.headVerbatim, history.length - cfg.recentVerbatim);

  let placeholderContent: string;
  let source: CompactedHistory["source"];

  if (opts.summarizer && middle.length > 0) {
    try {
      placeholderContent = await opts.summarizer(middle);
      source = "summarized";
    } catch {
      // Fall back to heuristic if summarizer fails — never break the turn.
      placeholderContent = heuristicPlaceholder(middle);
      source = "heuristic";
    }
  } else {
    placeholderContent = heuristicPlaceholder(middle);
    source = "heuristic";
  }

  // Insert as an assistant note so the alternation pattern stays
  // valid for the model. Prefixed clearly so the agent knows it's
  // synthetic.
  const placeholder: ChatMessage = {
    role: "assistant",
    content: placeholderContent,
  };

  return {
    messages: [...head, placeholder, ...tail],
    source,
    droppedCount: middle.length,
  };
}

function heuristicPlaceholder(dropped: ChatMessage[]): string {
  const userCount = dropped.filter((m) => m.role === "user").length;
  const assistantCount = dropped.length - userCount;
  return `[Conversation summary placeholder — ${dropped.length} earlier turns omitted to manage context (${userCount} from you, ${assistantCount} from me). Refer to those turns by asking a clarifying question if needed; otherwise carry on from the most recent exchange.]`;
}
