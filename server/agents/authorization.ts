/**
 * Inter-agent authorization.
 *
 * Each agent declares which callers are allowed to invoke its /ask
 * endpoint. Jennie can delegate to anyone deployed; domain agents have
 * lateral edges only where a real cross-functional need exists.
 *
 * The founder is allowed to call anything. `caller_id` values:
 *   - "founder"        — the human using the dashboard
 *   - "agent:<id>"     — another agent delegating
 *   - "cron"           — scheduled job
 */

type CallerId = `agent:${string}` | "founder" | "cron" | "eval";

interface AuthPolicy {
  allowed_callers: CallerId[];
}

const POLICIES: Record<string, AuthPolicy> = {
  "medical-biller": {
    allowed_callers: [
      "founder",
      // Orchestrator: fans out to prior-auth + denials-appeals for a
      // unified revenue-cycle view.
      "cron",
      "eval",
    ],
  },

  "payment-reconciliation": { allowed_callers: ["founder", "agent:medical-biller", "eval", "cron"] },
  "pre-submission": { allowed_callers: ["founder", "agent:medical-biller", "eval", "cron"] },
  "eligibility-verification": { allowed_callers: ["founder", "agent:medical-biller", "eval", "cron"] },
  "prior-auth": {
    allowed_callers: [
      "founder",
      // Sub-agent of medical-biller — biller orchestrates it. Direct
      // calls from founder/cron stay open for ad-hoc queries and
      // scheduled triage runs.
      "agent:medical-biller",
      "cron",
      "eval",
    ],
  },

  "denials-appeals": {
    allowed_callers: [
      "founder",
      // Sub-agent of medical-biller — biller orchestrates appeal drafts.
      "agent:medical-biller",
      "cron",
      "eval",
    ],
  },

  "revenue-intelligence": {
    allowed_callers: [
      "founder",
      // Sub-agent of medical-biller — biller delegates underpayment
      // analysis + dispute drafting.
      "agent:medical-biller",
      "cron",
      "eval",
    ],
  },

  // Future domain agents will be added here as they get backends.
};

export function isAuthorized(target_agent: string, caller: string): boolean {
  const policy = POLICIES[target_agent];
  if (!policy) return false;
  return policy.allowed_callers.includes(caller as CallerId);
}

/**
 * Return the list of agent ids this caller is permitted to call.
 * Used by the list_agents capability discovery tool.
 */
export function allowedTargetsFor(caller: string): string[] {
  const targets: string[] = [];
  for (const [target, policy] of Object.entries(POLICIES)) {
    if (policy.allowed_callers.includes(caller as CallerId)) {
      targets.push(target);
    }
  }
  return targets;
}

/** Loop detection: the chain of callers leading to this call. */
export function chainWouldLoop(chain: string[], target_agent: string): boolean {
  return chain.includes(`agent:${target_agent}`);
}

export const MAX_DELEGATION_DEPTH = 3;
