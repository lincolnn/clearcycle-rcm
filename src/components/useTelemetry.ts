import { useEffect, useState, useCallback } from "react";

export interface ToolCallRecord {
  name: string;
  latency_ms: number;
  ok: boolean;
  error?: string;
}

export interface TelemetryEvent {
  ts: string;
  agent_id: string;
  message_id: string;
  caller: string;
  source: string;
  model: string;
  tokens_in: number;
  tokens_out: number;
  cache_creation_tokens?: number;
  cache_read_tokens?: number;
  cost_usd: number;
  latency_ms: number;
  turns_in_loop: number;
  tools_called: ToolCallRecord[];
  skills_matched: string[];
  rating?: number | null;
  error?: string | null;
  correlation_id?: string;
  depth?: number;
}

export interface AgentSummary {
  agent_id: string;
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

export interface BudgetInfo {
  agent_id: string;
  budget_usd: number | null;
  spent_usd: number;
  used_fraction: number;
  exhausted: boolean;
}

export function useTelemetrySummary(windowHours = 24, pollMs = 10_000) {
  const [summaries, setSummaries] = useState<AgentSummary[]>([]);
  const [budgets, setBudgets] = useState<BudgetInfo[]>([]);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const [s, b] = await Promise.all([
        fetch(`/api/telemetry/summary?window=${windowHours}`).then((r) => r.json()),
        fetch("/api/telemetry/budgets").then((r) => r.json()),
      ]);
      setSummaries(s.agents ?? []);
      setBudgets(b.budgets ?? []);
      setLoading(false);
    } catch {
      setLoading(false);
    }
  }, [windowHours]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, pollMs);
    return () => clearInterval(t);
  }, [refresh, pollMs]);

  return { summaries, budgets, loading, refresh };
}

export function useTelemetryEvents(
  filters: { agent?: string; since?: number; limit?: number },
  pollMs = 5_000
) {
  const [events, setEvents] = useState<TelemetryEvent[]>([]);

  const refresh = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (filters.agent) params.set("agent", filters.agent);
      if (filters.since) params.set("since", String(filters.since));
      if (filters.limit) params.set("limit", String(filters.limit));
      const r = await fetch(`/api/telemetry/events?${params}`);
      const data = await r.json();
      setEvents(data.events ?? []);
    } catch {
      // ignore
    }
  }, [filters.agent, filters.since, filters.limit]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, pollMs);
    return () => clearInterval(t);
  }, [refresh, pollMs]);

  return { events, refresh };
}
