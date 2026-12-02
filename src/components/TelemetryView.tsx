import { useState } from "react";
import {
  useTelemetrySummary,
  useTelemetryEvents,
  type TelemetryEvent,
} from "./useTelemetry";
import {
  Activity,
  Zap,
  DollarSign,
  AlertCircle,
  Clock,
  Star,
} from "lucide-react";

const WINDOWS = [
  { label: "1h", value: 1 },
  { label: "24h", value: 24 },
  { label: "7d", value: 168 },
];

function fmtUsd(n: number) {
  if (n > 0 && n < 0.0001) return `$${n.toFixed(6)}`;
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

function fmtCount(n: number) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(n);
}

function fmtTs(iso: string) {
  const d = new Date(iso);
  return d.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function EventRow({ ev, onClick }: { ev: TelemetryEvent; onClick: () => void }) {
  return (
    <tr
      onClick={onClick}
      className="cursor-pointer hover:bg-cream-50 border-b border-line-soft"
    >
      <td className="px-3 py-2 text-[11px] font-mono text-ink-3 whitespace-nowrap">
        {fmtTs(ev.ts)}
      </td>
      <td className="px-3 py-2 text-[12px] font-medium text-ink">
        {ev.agent_id}
      </td>
      <td className="px-3 py-2 text-[11.5px] text-ink-2">{ev.source}</td>
      <td className="px-3 py-2 text-[11.5px] font-mono text-ink-2 text-right">
        {ev.latency_ms}ms
      </td>
      <td className="px-3 py-2 text-[11.5px] font-mono text-ink-2 text-right">
        {fmtCount(ev.tokens_in + ev.tokens_out + (ev.cache_creation_tokens ?? 0) + (ev.cache_read_tokens ?? 0))}
      </td>
      <td className="px-3 py-2 text-[11.5px] font-mono text-ink-2 text-right">
        {fmtUsd(ev.cost_usd)}
      </td>
      <td className="px-3 py-2 text-[11.5px] font-mono text-ink-2 text-right">
        {ev.tools_called.length}
      </td>
      <td className="px-3 py-2 text-[11px] text-center">
        {ev.error ? (
          <span className="text-coral-deep" title={ev.error}>
            ✕
          </span>
        ) : ev.rating ? (
          <span className="text-[#3E8558]">★ {ev.rating}</span>
        ) : (
          <span className="text-ink-3">—</span>
        )}
      </td>
    </tr>
  );
}

function EventDetail({
  ev,
  onClose,
}: {
  ev: TelemetryEvent;
  onClose: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(38,48,63,0.5)] backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl shadow-cindra max-w-2xl w-full max-h-[80vh] overflow-y-auto p-7 border border-line-soft"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex justify-between items-start mb-5">
          <div>
            <h3 className="font-display text-[22px] text-ink leading-tight tracking-tight">
              {ev.agent_id}{" "}
              <span className="text-ink-3 font-sans text-[14px] align-middle">
                · {ev.source}
              </span>
            </h3>
            <p className="text-[11.5px] font-mono text-ink-3 mt-1">
              {fmtTs(ev.ts)} · {ev.message_id}
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-ink-3 hover:text-ink cursor-pointer"
          >
            ✕
          </button>
        </div>

        <div className="grid grid-cols-2 gap-4 mb-5">
          {[
            { l: "Model", v: ev.model },
            { l: "Caller", v: ev.caller },
            { l: "Latency", v: `${ev.latency_ms}ms` },
            { l: "Cost", v: fmtUsd(ev.cost_usd) },
            { l: "Tokens", v: `${ev.tokens_in} in / ${ev.tokens_out} out` },
            { l: "Cache tokens", v: `${ev.cache_creation_tokens ?? 0} written / ${ev.cache_read_tokens ?? 0} read` },
            { l: "Loop", v: `${ev.turns_in_loop} model calls` },
          ].map((k) => (
            <div
              key={k.l}
              className="bg-cream-50 border border-line-soft rounded-xl p-3"
            >
              <div className="eyebrow mb-1" style={{ color: "#8A95A3" }}>
                {k.l}
              </div>
              <div className="font-mono text-[12.5px] text-ink">{k.v}</div>
            </div>
          ))}
        </div>

        {ev.tools_called.length > 0 && (
          <div className="mb-5">
            <div className="eyebrow mb-2" style={{ color: "#8A95A3" }}>
              Tools called
            </div>
            <ul className="text-[12.5px] space-y-1">
              {ev.tools_called.map((t, i) => (
                <li
                  key={i}
                  className="flex justify-between border-b border-line-soft py-1"
                >
                  <span className="font-mono text-ink">
                    <span
                      className={t.ok ? "text-[#3E8558]" : "text-coral-deep"}
                    >
                      {t.ok ? "✓" : "✕"}
                    </span>{" "}
                    {t.name}
                  </span>
                  <span className="font-mono text-ink-3">{t.latency_ms}ms</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {ev.skills_matched.length > 0 && (
          <div className="mb-5">
            <div className="eyebrow mb-2" style={{ color: "#8A95A3" }}>
              Skills matched
            </div>
            <div className="flex flex-wrap gap-1.5">
              {ev.skills_matched.map((s) => (
                <span
                  key={s}
                  className="text-[11.5px] font-mono px-2.5 py-1 bg-cream-50 text-ink-2 border border-line-soft rounded-full"
                >
                  {s}
                </span>
              ))}
            </div>
          </div>
        )}

        {ev.error && (
          <div className="text-[12.5px] p-3 bg-[#D17A5C11] border border-coral-deep/30 rounded-xl text-coral-deep">
            <strong>Error:</strong> {ev.error}
          </div>
        )}
      </div>
    </div>
  );
}

export default function TelemetryView() {
  const [windowHours, setWindowHours] = useState(24);
  const [agentFilter, setAgentFilter] = useState<string | undefined>(undefined);
  const [selected, setSelected] = useState<TelemetryEvent | null>(null);
  const { summaries, budgets } = useTelemetrySummary(windowHours);
  const { events } = useTelemetryEvents({
    agent: agentFilter,
    since: windowHours,
    limit: 100,
  });

  // Filter out agents that had no activity in the window.
  const activeSummaries = summaries.filter((s) => s.turns > 0);
  const totalCost = activeSummaries.reduce((s, a) => s + a.cost_usd, 0);
  const totalTurns = activeSummaries.reduce((s, a) => s + a.turns, 0);

  return (
    <div className="max-w-[1200px] mx-auto px-8 py-8">
      <div className="flex items-end justify-between mb-8">
        <div>
          <div className="eyebrow mb-3">Observability</div>
          <h1
            className="font-display text-ink"
            style={{ fontSize: 48, lineHeight: 1.02, letterSpacing: "-0.03em" }}
          >
            Tele
            <span
              style={{
                background: "linear-gradient(100deg, #D17A5C, #4A6B96 60%)",
                WebkitBackgroundClip: "text",
                WebkitTextFillColor: "transparent",
                fontStyle: "italic",
              }}
            >
              metry.
            </span>
          </h1>
          <p className="text-[14.5px] text-ink-2 mt-2">
            Per-turn observability across every agent.
          </p>
        </div>
        <div className="inline-flex items-center gap-1 bg-white p-1 rounded-full border border-line-soft shadow-[0_1px_0_rgba(38,48,63,0.03)]">
          {WINDOWS.map((w) => (
            <button
              key={w.value}
              onClick={() => setWindowHours(w.value)}
              className={`px-3.5 py-1.5 text-[12px] rounded-full font-medium transition-colors cursor-pointer ${
                windowHours === w.value
                  ? "bg-ink text-white"
                  : "text-ink-2 hover:text-ink hover:bg-cream-50"
              }`}
            >
              {w.label}
            </button>
          ))}
        </div>
      </div>

      {/* Totals */}
      <div className="grid grid-cols-4 gap-3 mb-6">
        <StatCard
          icon={<Activity size={16} />}
          color="#D17A5C"
          label="Turns"
          value={fmtCount(totalTurns)}
        />
        <StatCard
          icon={<DollarSign size={16} />}
          color="#B8C9B2"
          label="Cost"
          value={fmtUsd(totalCost)}
        />
        <StatCard
          icon={<Zap size={16} />}
          color="#F4C77B"
          label="Active agents"
          value={String(activeSummaries.length)}
        />
        <StatCard
          icon={<Clock size={16} />}
          color="#4A6B96"
          label="Window"
          value={windowHours >= 24 ? `${windowHours / 24}d` : `${windowHours}h`}
        />
      </div>

      {/* Per-agent cards */}
      {activeSummaries.length === 0 ? (
        <div className="rounded-2xl border border-line-soft bg-white p-10 text-center text-sm text-ink-2 mb-6">
          No agent runs in the selected window.
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 mb-6">
          {activeSummaries.map((s) => {
            const budget = budgets.find((b) => b.agent_id === s.agent_id);
            return (
              <AgentCard
                key={s.agent_id}
                summary={s}
                budget={budget}
                active={agentFilter === s.agent_id}
                onClick={() =>
                  setAgentFilter(
                    agentFilter === s.agent_id ? undefined : s.agent_id
                  )
                }
              />
            );
          })}
        </div>
      )}

      {/* Event stream */}
      <div className="rounded-2xl border border-line-soft bg-white overflow-hidden">
        <div className="px-5 py-3 border-b border-line-soft flex items-center justify-between">
          <h3 className="eyebrow" style={{ color: "#26303F" }}>
            Events {agentFilter ? `· ${agentFilter}` : ""}
          </h3>
          <span className="text-[11px] font-mono text-ink-3">
            {events.length} shown
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-cream-50 text-[10px] uppercase tracking-[0.12em] text-ink-3">
              <tr>
                <th className="px-3 py-2 text-left font-medium">Time</th>
                <th className="px-3 py-2 text-left font-medium">Agent</th>
                <th className="px-3 py-2 text-left font-medium">Source</th>
                <th className="px-3 py-2 text-right font-medium">Latency</th>
                <th className="px-3 py-2 text-right font-medium">Tokens</th>
                <th className="px-3 py-2 text-right font-medium">Cost</th>
                <th className="px-3 py-2 text-right font-medium">Tools</th>
                <th className="px-3 py-2 text-center font-medium">Rating</th>
              </tr>
            </thead>
            <tbody>
              {events.map((ev, i) => (
                <EventRow key={i} ev={ev} onClick={() => setSelected(ev)} />
              ))}
              {events.length === 0 && (
                <tr>
                  <td
                    colSpan={8}
                    className="px-3 py-8 text-center text-[12px] text-ink-3"
                  >
                    No events.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {selected && (
        <EventDetail ev={selected} onClose={() => setSelected(null)} />
      )}
    </div>
  );
}

function StatCard({
  icon,
  label,
  value,
  color,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  color: string;
}) {
  return (
    <div className="relative rounded-2xl border border-line-soft bg-white p-4 flex items-center gap-3 overflow-hidden">
      <div
        className="absolute -top-6 -right-6 w-16 h-16 rounded-full pointer-events-none"
        style={{
          background: `radial-gradient(circle, ${color}33, transparent 70%)`,
        }}
      />
      <div
        className="relative w-10 h-10 rounded-xl flex items-center justify-center"
        style={{
          background: `${color}22`,
          color,
          border: `1px solid ${color}66`,
        }}
      >
        {icon}
      </div>
      <div className="relative">
        <div className="text-[10px] uppercase tracking-[0.12em] text-ink-3">
          {label}
        </div>
        <div
          className="font-display text-ink leading-none mt-1"
          style={{ fontSize: 22, letterSpacing: "-0.02em" }}
        >
          {value}
        </div>
      </div>
    </div>
  );
}

function AgentCard({
  summary,
  budget,
  active,
  onClick,
}: {
  summary: import("./useTelemetry").AgentSummary;
  budget?: import("./useTelemetry").BudgetInfo;
  active: boolean;
  onClick: () => void;
}) {
  const budgetBar = budget?.budget_usd
    ? Math.min(100, Math.round(budget.used_fraction * 100))
    : null;

  return (
    <button
      onClick={onClick}
      className={`text-left rounded-2xl border p-5 transition-all cursor-pointer ${
        active
          ? "border-coral-deep bg-white ring-2 ring-coral-deep/15"
          : "border-line-soft bg-white hover:border-line"
      }`}
    >
      <div className="flex items-center justify-between mb-3">
        <h3 className="font-display text-ink capitalize" style={{ fontSize: 22, letterSpacing: "-0.015em" }}>
          {summary.agent_id}
        </h3>
        <span className="text-[11px] font-mono text-ink-3">
          {summary.turns} turns
        </span>
      </div>

      <div className="grid grid-cols-3 gap-2 mb-3">
        {[
          { l: "p50", v: `${summary.latency_p50_ms}ms` },
          { l: "p95", v: `${summary.latency_p95_ms}ms` },
          {
            l: "rating",
            v:
              summary.avg_rating != null ? (
                <span className="flex items-center gap-0.5">
                  <Star size={10} className="text-yellow-warm fill-yellow-warm" />
                  {summary.avg_rating}
                </span>
              ) : (
                "—"
              ),
          },
        ].map((k) => (
          <div
            key={k.l}
            className="bg-cream-50 border border-line-soft rounded-xl px-3 py-2"
          >
            <div className="text-[10px] uppercase tracking-[0.12em] text-ink-3">
              {k.l}
            </div>
            <div className="font-mono text-[13px] text-ink mt-0.5">{k.v}</div>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between text-[11.5px] mb-2 pt-2 border-t border-line-soft">
        <span className="text-ink-3">cost</span>
        <span className="font-mono text-ink">{fmtUsd(summary.cost_usd)}</span>
      </div>

      {budgetBar !== null && budget?.budget_usd && (
        <div className="mb-1">
          <div className="flex justify-between text-[10px] text-ink-3 mb-1">
            <span>Daily budget (UTC){budget.exhausted ? " · Exhausted" : ""}</span>
            <span className="font-mono">
              {fmtUsd(budget.spent_usd)} / {fmtUsd(budget.budget_usd)}
            </span>
          </div>
          <div className="w-full h-1 bg-cream-100 rounded-full overflow-hidden">
            <div
              className="h-full rounded-full"
              style={{
                width: `${budgetBar}%`,
                background:
                  budgetBar >= 100
                    ? "#D17A5C"
                    : budgetBar >= 80
                      ? "#F4C77B"
                      : "#B8C9B2",
              }}
            />
          </div>
        </div>
      )}

      {summary.error_rate > 0 && (
        <div className="flex items-center gap-1 text-[11px] text-coral-deep mt-2">
          <AlertCircle size={11} />
          {Math.round(summary.error_rate * 100)}% errors
        </div>
      )}
    </button>
  );
}
