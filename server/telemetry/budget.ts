import { eventsInWindow } from "./query.ts";

/**
 * Daily per-agent cost budget. Returns the fraction of budget used
 * (1.0 = exhausted) based on today's events so far. Resets at UTC midnight.
 */

interface BudgetInfo {
  agent_id: string;
  budget_usd: number | null;
  spent_usd: number;
  used_fraction: number; // 0..1+; >1 means over
  exhausted: boolean;
}

function budgetForAgent(agent_id: string): number | null {
  const envVar = `${agent_id.toUpperCase().replace(/-/g, "_")}_DAILY_BUDGET_USD`;
  const raw = process.env[envVar];
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function startOfTodayUtc(): number {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime();
}

export function checkBudget(agent_id: string): BudgetInfo {
  const budget = budgetForAgent(agent_id);
  let micros = 0;
  for (const event of eventsInWindow({ agent_id, since_ts: startOfTodayUtc() })) {
    micros += Math.round(event.cost_usd * 1_000_000);
  }
  const spent = micros / 1_000_000;
  return {
    agent_id,
    budget_usd: budget,
    spent_usd: spent,
    used_fraction: budget === null ? 0 : spent / budget,
    exhausted: budget !== null && spent >= budget,
  };
}
