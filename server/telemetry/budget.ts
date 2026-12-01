import { loadEvents } from "./query.ts";

/**
 * Daily per-agent cost budget. Returns the fraction of budget used
 * (1.0 = exhausted) based on today's events so far. Reset at local
 * midnight (day boundary uses ISO UTC date — good enough for one
 * timezone operators).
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
  if (budget === null) {
    return {
      agent_id,
      budget_usd: null,
      spent_usd: 0,
      used_fraction: 0,
      exhausted: false,
    };
  }
  const events = loadEvents({
    agent_id,
    since_ts: startOfTodayUtc(),
    limit: 10_000,
  });
  const spent = events.reduce((s, e) => s + e.cost_usd, 0);
  return {
    agent_id,
    budget_usd: budget,
    spent_usd: Math.round(spent * 1_000_000) / 1_000_000,
    used_fraction: spent / budget,
    exhausted: spent >= budget,
  };
}
