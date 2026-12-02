import { existsSync, readFileSync, readdirSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import type { TelemetryEvent, TelemetrySummary } from "./schema.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const EVENTS_DIR = join(__dirname, "events");

interface EventFilter {
  agent_id?: string;
  since_ts?: number; // epoch ms
  source?: string;
  limit?: number;
}

function listEventFiles(): string[] {
  if (!existsSync(EVENTS_DIR)) return [];
  return readdirSync(EVENTS_DIR)
    .filter((f) => f.endsWith(".jsonl"))
    .sort()
    .reverse(); // newest first
}

export function* eventsInWindow(filter: Omit<EventFilter, "limit">): Generator<TelemetryEvent> {
  const files = listEventFiles();
  const since = filter.since_ts ?? 0;
  const firstDay = since > 0 ? new Date(since).toISOString().slice(0, 10) : "";

  for (const file of files) {
    if (file.slice(0, 10) < firstDay) break;
    const path = join(EVENTS_DIR, file);
    let lines: string[];
    try {
      lines = readFileSync(path, "utf-8").trim().split("\n");
    } catch {
      continue;
    }
    // Read newest-first within a day file (reverse iterate).
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      if (!line) continue;
      try {
        const ev = JSON.parse(line) as TelemetryEvent;
        if (filter.agent_id && ev.agent_id !== filter.agent_id) continue;
        if (filter.source && ev.source !== filter.source) continue;
        if (new Date(ev.ts).getTime() < since) continue;
        yield ev;
      } catch {
        // skip malformed
      }
    }
  }
}

export function loadEvents(filter: EventFilter = {}): TelemetryEvent[] {
  const out: TelemetryEvent[] = [];
  for (const event of eventsInWindow(filter)) {
    out.push(event);
    if (out.length >= (filter.limit ?? 200)) break;
  }
  return out;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.floor((sorted.length - 1) * p))
  );
  return sorted[idx];
}

export function summarize(
  agent_id: string,
  window_hours: number
): TelemetrySummary {
  const since = Date.now() - window_hours * 3_600_000;
  const events = Array.from(eventsInWindow({ agent_id, since_ts: since }));

  const latencies = events.map((e) => e.latency_ms).sort((a, b) => a - b);
  const ratings = events
    .map((e) => e.rating)
    .filter((r): r is number => typeof r === "number");
  const errors = events.filter((e) => e.error).length;

  const toolCounts = new Map<string, number>();
  const skillCounts = new Map<string, number>();
  for (const e of events) {
    for (const t of e.tools_called) {
      toolCounts.set(t.name, (toolCounts.get(t.name) ?? 0) + 1);
    }
    for (const s of e.skills_matched) {
      skillCounts.set(s, (skillCounts.get(s) ?? 0) + 1);
    }
  }

  function topN(counts: Map<string, number>, n: number) {
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map(([name, count]) => ({ name, count }));
  }

  return {
    agent_id,
    window: `${window_hours}h`,
    turns: events.length,
    tokens_in: events.reduce((s, e) => s + e.tokens_in, 0),
    tokens_out: events.reduce((s, e) => s + e.tokens_out, 0),
    cost_usd:
      Math.round(
        events.reduce((s, e) => s + e.cost_usd, 0) * 1_000_000
      ) / 1_000_000,
    latency_p50_ms: percentile(latencies, 0.5),
    latency_p95_ms: percentile(latencies, 0.95),
    error_rate: events.length === 0 ? 0 : errors / events.length,
    avg_rating:
      ratings.length === 0
        ? null
        : Math.round(
            (ratings.reduce((s, r) => s + r, 0) / ratings.length) * 100
          ) / 100,
    top_tools: topN(toolCounts, 5),
    top_skills: topN(skillCounts, 5).map((t) => ({ id: t.name, count: t.count })),
  };
}
