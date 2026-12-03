/**
 * Eval harness schema.
 *
 * One JSON case file per check, organized by agent under
 * server/eval/cases/<agent>/<case_id>.json. The runner loads them all,
 * fires each agent's /ask endpoint, and grades the response against the
 * expectations declared on the case.
 *
 * Designed to catch regressions when prompts, canon, or skills change —
 * not to be exhaustive QA. Aim for 5–15 cases per agent that cover the
 * behaviors you'd be most upset to see drift.
 */

export type ExpectedOp = "must_contain" | "must_not_contain";

export interface EvalCase {
  /** Unique within an agent. Filename without `.json`. */
  id: string;
  /** Short human label. */
  name: string;
  /** What this case is checking — a sentence or two for future you. */
  description?: string;
  /** Target agent id. Must have a deployed /ask endpoint. */
  agent: string;
  /** The user-facing prompt to send. */
  prompt: string;

  // ---------- Behavioral expectations (all optional; combine freely) -------

  /** Substrings that MUST appear in the agent's answer (all). Case-insensitive. */
  must_contain?: string[];
  /** Substrings where AT LEAST ONE must appear. Use for "cite some time
   *  period" or "use one of these synonyms" style checks. */
  must_contain_any?: string[];
  /** Each named evidence pattern must match the answer (case-insensitive regular expressions). */
  required_evidence?: Record<string, string>;
  /** Case-specific patterns that invalidate the named required evidence. */
  contradicted_evidence?: Record<string, string[]>;
  /** Substrings that MUST NOT appear in the agent's answer. */
  must_not_contain?: string[];
  /** Tools the agent should call (any of these counts as a hit). */
  tools_expected?: string[];
  /** Tools the agent must NOT call. */
  tools_forbidden?: string[];
  /** Skills (by id) the matcher should fire — at least one of these. */
  skills_expected?: string[];

  // ---------- Soft budgets (warn-only; don't fail) ------------------------

  /** Warn if turn took longer than this (ms). */
  warn_above_latency_ms?: number;
  /** Warn if turn cost more than this (USD). */
  warn_above_cost_usd?: number;

  /** Tags for filtering — e.g. ["smoke", "critical", "weekly"]. */
  tags?: string[];
}

export type CheckStatus = "pass" | "fail" | "warn";

export interface CheckResult {
  name: string;
  status: CheckStatus;
  detail?: string;
}

export interface CaseResult {
  case_id: string;
  agent: string;
  prompt: string;
  status: CheckStatus; // worst across checks (fail > warn > pass)
  message_id: string | null;
  duration_ms: number;
  cost_usd: number;
  tokens_in: number;
  tokens_out: number;
  tools_called: string[];
  skills_matched: string[];
  answer: string;
  error?: string;
  checks: CheckResult[];
}

export interface RunSummary {
  run_id: string;
  started_at: string;
  ended_at: string;
  total: number;
  passed: number;
  failed: number;
  warned: number;
  total_cost_usd: number;
  cases: CaseResult[];
}
