/**
 * Static roster of agents. Maps each agent id to its public health
 * endpoint, filesystem paths, deployment status, and discoverable
 * metadata (sample queries) used by the list_agents tool.
 *
 * When a new agent backend is built, add it here.
 *
 * NOTE: this file lives at server/shared/ now. server/jennie/tools/
 * agentRegistry.ts is a thin shim that re-exports these symbols so
 * legacy imports keep working.
 */

import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const SERVER_ROOT = join(__dirname, "..", "..");

export interface AgentRegistryEntry {
  id: string;
  name: string;
  role: string;
  deployed: boolean;
  health_url?: string;
  actions_log?: string;
  skills_dir?: string;
  /** Examples that help peer agents decide whether to delegate to me. */
  sample_questions?: string[];
}

export const AGENT_REGISTRY: Record<string, AgentRegistryEntry> = {
  "medical-biller": {
    id: "medical-biller",
    name: "Medical Biller",
    role: "Revenue Cycle Orchestrator (delegates to prior-auth and denials-appeals)",
    deployed: true,
    health_url: "http://localhost:3001/api/medical-biller/health",
    skills_dir: join(SERVER_ROOT, "medical_biller", "skills", "library"),
    sample_questions: [
      "Give me a full revenue-cycle briefing — prior auth + denials.",
      "What's our current denial rate and top denial reasons?",
      "Which prior auths are still outstanding?",
      "What revenue is tied up in denied claims pending appeal?",
    ],
  },
  "payment-reconciliation": {
    id: "payment-reconciliation", name: "Payment Reconciliation", role: "Reconcile imported claim lines and report disputed and recovered payments.",
    deployed: true, health_url: "http://localhost:3001/api/payment-reconciliation/health",
    sample_questions: ["How much of the disputed underpayment has been recovered?"],
  },
  "pre-submission": {
    id: "pre-submission", name: "Pre-submission Claim Reviewer", role: "Check a draft against encounter and coverage records before submission.",
    deployed: true, health_url: "http://localhost:3001/api/pre-submission/health",
    sample_questions: ["Check a draft against encounter and coverage records before submission. Use DEMO-DEN-03."],
  },
  "eligibility-verification": {
    id: "eligibility-verification", name: "Eligibility Verifier", role: "Verify eligibility evidence against the member, payer, service and date.",
    deployed: true, health_url: "http://localhost:3001/api/eligibility-verification/health",
    sample_questions: ["Verify eligibility evidence against the member, payer, service and date. Use DEMO-DEN-03."],
  },
  "prior-auth": {
    id: "prior-auth",
    name: "Prior Auth Specialist",
    role: "Prior Authorization workflow — sub-agent of medical-biller",
    deployed: true,
    health_url: "http://localhost:3001/api/prior-auth/health",
    skills_dir: join(SERVER_ROOT, "prior_auth", "skills", "library"),
    sample_questions: [
      "Triage the prior-auth queue and surface escalations.",
      "Which prior auths are stale (>14 days no payer response)?",
      "What documentation is missing on pended PAs?",
    ],
  },
  "denials-appeals": {
    id: "denials-appeals",
    name: "Denials & Appeals Specialist",
    role: "Denial classification + appeal-letter drafting — sub-agent of medical-biller",
    deployed: true,
    health_url: "http://localhost:3001/api/denials-appeals/health",
    skills_dir: join(SERVER_ROOT, "denials_appeals", "skills", "library"),
    sample_questions: [
      "Classify open denials as appealable vs write-off.",
      "Draft a first-level appeal letter for denial <id>.",
      "Top denial reason codes by dollar value this month.",
    ],
  },
  "revenue-intelligence": {
    id: "revenue-intelligence",
    name: "Revenue Intelligence Specialist",
    role: "Underpayment detection + revenue analytics — sub-agent of medical-biller",
    deployed: true,
    health_url: "http://localhost:3001/api/revenue-intelligence/health",
    skills_dir: join(SERVER_ROOT, "revenue_intelligence", "skills", "library"),
    sample_questions: [
      "How much revenue are we losing to underpayments?",
      "Which payers are systematically short-paying us?",
      "What should I dispute first to recover the most money?",
    ],
  },
};

export function allAgentIds(): string[] {
  return Object.keys(AGENT_REGISTRY);
}

export function getAgent(id: string): AgentRegistryEntry | undefined {
  return Object.hasOwn(AGENT_REGISTRY, id) ? AGENT_REGISTRY[id] : undefined;
}
