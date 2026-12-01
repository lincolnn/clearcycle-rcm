import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import type { TelemetryEvent } from "./schema.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const EVENTS_DIR = join(__dirname, "events");

function ensureDir() {
  if (!existsSync(EVENTS_DIR)) mkdirSync(EVENTS_DIR, { recursive: true });
}

function filePathForDay(dayIso: string): string {
  return join(EVENTS_DIR, `${dayIso}.jsonl`);
}

/**
 * Append-only write. Never throws — telemetry must not break the agent.
 *
 * Also emits a one-line stderr summary so cost outliers are visible in
 * terminal logs without grepping JSONL. Threshold is OUTLIER_COST_USD;
 * tune via TELEMETRY_OUTLIER_USD env var if needed.
 */
const DEFAULT_OUTLIER_USD = 0.25;

export function recordTurn(event: TelemetryEvent): void {
  try {
    ensureDir();
    const day = event.ts.slice(0, 10);
    appendFileSync(filePathForDay(day), JSON.stringify(event) + "\n");
  } catch (err) {
    console.error("telemetry recordTurn failed:", err);
  }
  // Best-effort cost log — never let a logging failure break the turn.
  try {
    logTurnCost(event);
  } catch {
    // ignore
  }
}

function logTurnCost(event: TelemetryEvent): void {
  const outlierUsd = Number(
    process.env.TELEMETRY_OUTLIER_USD ?? DEFAULT_OUTLIER_USD
  );
  const cacheCreate = event.cache_creation_tokens ?? 0;
  const cacheRead = event.cache_read_tokens ?? 0;
  const totalIn = event.tokens_in + cacheCreate + cacheRead;
  const cacheHitPct =
    totalIn > 0 ? Math.round((cacheRead / totalIn) * 100) : 0;
  const flag = event.cost_usd >= outlierUsd ? " [OUTLIER]" : "";
  const errMark = event.error ? " ERR" : "";
  // Compact one-liner: $cost agent/source turns=N in/out=A/B cache=hit%
  const tools = event.tools_called.length;
  const line =
    `[turn]${flag}${errMark} $${event.cost_usd.toFixed(4)} ` +
    `${event.agent_id}/${event.source} ` +
    `loop=${event.turns_in_loop} ` +
    `in=${event.tokens_in}+${cacheCreate}w+${cacheRead}r ` +
    `out=${event.tokens_out} ` +
    `cache=${cacheHitPct}% ` +
    `tools=${tools} ` +
    `lat=${event.latency_ms}ms`;
  if (flag) {
    console.warn(line);
  } else {
    console.log(line);
  }
}

/**
 * Retroactively patch a previously-recorded event (used when the user
 * rates a message). Finds the event by message_id in recent day files and
 * rewrites that line.
 *
 * Rewrites the whole day file, so only use this on user-paced events —
 * not in the hot path of agent execution.
 */
export function patchEvent(
  message_id: string,
  patch: Partial<TelemetryEvent>
): boolean {
  ensureDir();
  // Search today + yesterday + day-before (ratings are usually immediate).
  const now = Date.now();
  for (let i = 0; i < 3; i++) {
    const day = new Date(now - i * 86_400_000).toISOString().slice(0, 10);
    const path = filePathForDay(day);
    if (!existsSync(path)) continue;
    try {
      const lines = readFileSync(path, "utf-8").split("\n");
      let found = false;
      const out = lines.map((line) => {
        if (!line) return line;
        try {
          const ev = JSON.parse(line) as TelemetryEvent;
          if (ev.message_id === message_id) {
            found = true;
            return JSON.stringify({ ...ev, ...patch });
          }
        } catch {
          // keep malformed line verbatim
        }
        return line;
      });
      if (found) {
        writeFileSync(path, out.join("\n"));
        return true;
      }
    } catch (err) {
      console.error("telemetry patchEvent failed:", err);
    }
  }
  return false;
}
