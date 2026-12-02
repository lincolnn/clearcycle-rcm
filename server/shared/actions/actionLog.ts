import { appendFileSync, readFileSync, existsSync, mkdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const LOG_PATH = join(__dirname, "..", "logs", "actions.log");

export interface LogEntry {
  ts: string;
  event: string;
  action_id: string;
  type?: string;
  result?: unknown;
  error?: string;
  reason?: string;
  [key: string]: unknown;
}

export function logEvent(
  action_id: string,
  event: string,
  metadata: Record<string, unknown> = {}
) {
  const entry: LogEntry = {
    ts: new Date().toISOString(),
    event,
    action_id,
    ...metadata,
  };
  // The logs directory is gitignored, so it does not exist on a fresh clone.
  mkdirSync(dirname(LOG_PATH), { recursive: true, mode: 0o700 });
  appendFileSync(LOG_PATH, JSON.stringify(entry) + "\n", { mode: 0o600 });
}

export function getRecentActions(hours = 24): LogEntry[] {
  if (!existsSync(LOG_PATH)) return [];

  const cutoff = Date.now() - hours * 60 * 60 * 1000;
  const lines = readFileSync(LOG_PATH, "utf-8").trim().split("\n").filter(Boolean);

  const entries: LogEntry[] = [];
  for (const line of lines) {
    try {
      const entry = JSON.parse(line) as LogEntry;
      if (new Date(entry.ts).getTime() >= cutoff) {
        entries.push(entry);
      }
    } catch {
      // Skip malformed lines
    }
  }
  return entries;
}

export function getActionById(action_id: string): LogEntry[] {
  if (!existsSync(LOG_PATH)) return [];

  const lines = readFileSync(LOG_PATH, "utf-8").trim().split("\n").filter(Boolean);
  const entries: LogEntry[] = [];
  for (const line of lines) {
    try {
      const entry = JSON.parse(line) as LogEntry;
      if (entry.action_id === action_id) {
        entries.push(entry);
      }
    } catch {
      // Skip malformed lines
    }
  }
  return entries;
}
