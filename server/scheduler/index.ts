/**
 * Scheduler — lets agents start work on their own.
 *
 * Until now an agent only ran when a human asked it something. The
 * scheduler runs standing jobs (a morning prior-auth triage, a denial
 * sweep, …) on a timetable, as caller "cron". Autonomy here means the
 * agent *initiates* the work; it does not change what an agent may do.
 * Scheduled runs use the same tools as interactive ones, so everything
 * outbound still lands in the Action Center as a draft for a human to
 * approve. Per-agent daily budgets and the loop turn cap apply as usual.
 *
 * Off by default: set SCHEDULER_ENABLED=true. Jobs are read from
 * server/scheduler/jobs.json (override with SCHEDULER_JOBS_FILE).
 */

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface ScheduledJob {
  id: string;
  agent: string;
  question: string;
  /** Local server time, 24h "HH:MM". Runs once per day at/after this time. */
  daily_at?: string;
  /** Alternative to daily_at: run every N minutes. */
  every_minutes?: number;
  enabled?: boolean;
}

export interface JobRunResult {
  answer: string;
  cost_usd: number;
  error?: string;
}

export type JobRunner = (
  question: string,
  opts: { caller: string; correlation_id: string; depth: number }
) => Promise<JobRunResult>;

export interface RunRecord {
  job_id: string;
  agent: string;
  started_at: string;
  finished_at: string;
  ok: boolean;
  cost_usd: number;
  error?: string;
  /** Truncated briefing text, so a human can read what the run concluded. */
  answer: string;
}

const MAX_ANSWER_CHARS = 8000;
const JOB_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DAILY_AT_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function schedulerEnabled(): boolean {
  return process.env.SCHEDULER_ENABLED === "true";
}

export function schedulerStateDir(): string {
  return process.env.SCHEDULER_STATE_DIR || join(__dirname, "state");
}

function jobsFile(): string {
  return process.env.SCHEDULER_JOBS_FILE || join(__dirname, "jobs.json");
}

/**
 * Validate a parsed jobs file. Throws on the first problem so a typo in
 * the timetable is caught at startup, not silently skipped at 7:30am.
 */
export function validateJobs(raw: unknown, knownAgents: string[]): ScheduledJob[] {
  if (!Array.isArray(raw)) throw new Error("jobs file must be a JSON array");
  const seen = new Set<string>();
  return raw.map((entry, i) => {
    const job = entry as Partial<ScheduledJob>;
    const where = `job #${i + 1}${typeof job?.id === "string" ? ` (${job.id})` : ""}`;
    if (!job || typeof job !== "object") throw new Error(`${where}: must be an object`);
    if (typeof job.id !== "string" || !JOB_ID_RE.test(job.id)) {
      throw new Error(`${where}: id must be lowercase letters, digits and dashes`);
    }
    if (seen.has(job.id)) throw new Error(`${where}: duplicate id`);
    seen.add(job.id);
    if (typeof job.agent !== "string" || !knownAgents.includes(job.agent)) {
      throw new Error(`${where}: unknown agent "${String(job.agent)}"`);
    }
    if (typeof job.question !== "string" || !job.question.trim()) {
      throw new Error(`${where}: question is required`);
    }
    const hasDaily = job.daily_at !== undefined;
    const hasEvery = job.every_minutes !== undefined;
    if (hasDaily === hasEvery) {
      throw new Error(`${where}: set exactly one of daily_at or every_minutes`);
    }
    if (hasDaily && (typeof job.daily_at !== "string" || !DAILY_AT_RE.test(job.daily_at))) {
      throw new Error(`${where}: daily_at must be "HH:MM" (24h)`);
    }
    if (hasEvery && (!Number.isInteger(job.every_minutes) || job.every_minutes! < 5)) {
      throw new Error(`${where}: every_minutes must be an integer of at least 5`);
    }
    if (job.enabled !== undefined && typeof job.enabled !== "boolean") {
      throw new Error(`${where}: enabled must be true or false`);
    }
    return {
      id: job.id,
      agent: job.agent,
      question: job.question.trim(),
      daily_at: job.daily_at,
      every_minutes: job.every_minutes,
      enabled: job.enabled ?? true,
    };
  });
}

export function loadJobs(knownAgents: string[]): ScheduledJob[] {
  const path = jobsFile();
  if (!existsSync(path)) return [];
  return validateJobs(JSON.parse(readFileSync(path, "utf-8")), knownAgents);
}

/** Is `job` due at `now`, given when it last started (ISO string)? */
export function isDue(job: ScheduledJob, lastRunIso: string | undefined, now: Date): boolean {
  if (job.enabled === false) return false;
  const last = lastRunIso ? new Date(lastRunIso).getTime() : NaN;
  if (job.every_minutes !== undefined) {
    return Number.isNaN(last) || now.getTime() - last >= job.every_minutes * 60_000;
  }
  const [h, m] = (job.daily_at ?? "").split(":").map(Number);
  const slot = new Date(now);
  slot.setHours(h, m, 0, 0);
  // Due once today's slot has passed and no run has started since it.
  // A server that boots after the slot catches up once, the same day.
  return now.getTime() >= slot.getTime() && (Number.isNaN(last) || last < slot.getTime());
}

// --- persisted state --------------------------------------------------------

function lastRunsPath(): string {
  return join(schedulerStateDir(), "last-runs.json");
}
function runsLogPath(): string {
  return join(schedulerStateDir(), "runs.jsonl");
}

export function readLastRuns(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(lastRunsPath(), "utf-8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, string>)
      : {};
  } catch {
    return {};
  }
}

function writeLastRuns(lastRuns: Record<string, string>): void {
  const dir = schedulerStateDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `last-runs.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(lastRuns, null, 2), { mode: 0o600 });
  renameSync(tmp, lastRunsPath());
}

export function readRecentRuns(limit = 20): RunRecord[] {
  if (!existsSync(runsLogPath())) return [];
  const lines = readFileSync(runsLogPath(), "utf-8").split("\n").filter(Boolean);
  const out: RunRecord[] = [];
  for (const line of lines.slice(-limit)) {
    try {
      out.push(JSON.parse(line) as RunRecord);
    } catch {
      // skip malformed lines
    }
  }
  return out.reverse();
}

// --- the scheduler ----------------------------------------------------------

export interface SchedulerOptions {
  jobs: ScheduledJob[];
  runners: Record<string, JobRunner>;
  now?: () => Date;
  onRun?: (record: RunRecord) => void;
}

export interface Scheduler {
  /** Run every job that is due. Resolves when those runs finish. */
  tick: () => Promise<RunRecord[]>;
  start: (intervalMs?: number) => void;
  stop: () => void;
}

export function createScheduler(opts: SchedulerOptions): Scheduler {
  const now = opts.now ?? (() => new Date());
  let ticking = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  async function runJob(job: ScheduledJob): Promise<RunRecord> {
    const startedAt = now();
    // Record the start BEFORE running. If the process dies mid-run, the
    // job is not retried in a loop on every restart, burning budget.
    writeLastRuns({ ...readLastRuns(), [job.id]: startedAt.toISOString() });

    let result: JobRunResult;
    try {
      const runner = opts.runners[job.agent];
      if (!runner) throw new Error(`no runner for agent "${job.agent}"`);
      result = await runner(job.question, {
        caller: "cron",
        correlation_id: `cron_${job.id}_${startedAt.getTime()}`,
        depth: 1,
      });
    } catch (err) {
      result = { answer: "", cost_usd: 0, error: (err as Error).message };
    }

    const record: RunRecord = {
      job_id: job.id,
      agent: job.agent,
      started_at: startedAt.toISOString(),
      finished_at: now().toISOString(),
      ok: !result.error,
      cost_usd: result.cost_usd,
      error: result.error,
      answer: result.answer.slice(0, MAX_ANSWER_CHARS),
    };
    try {
      mkdirSync(schedulerStateDir(), { recursive: true, mode: 0o700 });
      appendFileSync(runsLogPath(), JSON.stringify(record) + "\n", { mode: 0o600 });
    } catch (err) {
      console.warn(`[scheduler] failed to log run: ${(err as Error).message}`);
    }
    opts.onRun?.(record);
    return record;
  }

  async function tick(): Promise<RunRecord[]> {
    // One tick at a time, jobs in sequence: a slow run must not stack
    // overlapping runs of the same job on top of itself.
    if (ticking) return [];
    ticking = true;
    const records: RunRecord[] = [];
    try {
      for (const job of opts.jobs) {
        if (isDue(job, readLastRuns()[job.id], now())) {
          records.push(await runJob(job));
        }
      }
    } finally {
      ticking = false;
    }
    return records;
  }

  return {
    tick,
    start(intervalMs = 60_000) {
      if (timer) return;
      timer = setInterval(() => {
        tick().catch((err) => console.error("[scheduler] tick failed:", err));
      }, intervalMs);
      timer.unref();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
