import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import {
  createScheduler,
  isDue,
  readLastRuns,
  readRecentRuns,
  validateJobs,
  type ScheduledJob,
} from "./index.ts";

const AGENTS = ["medical-biller", "prior-auth", "denials-appeals", "revenue-intelligence"];
const dirs: string[] = [];

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), "rcm-sched-"));
  dirs.push(dir);
  process.env.SCHEDULER_STATE_DIR = dir;
});

after(() => {
  delete process.env.SCHEDULER_STATE_DIR;
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const daily = (daily_at: string): ScheduledJob => ({
  id: "j",
  agent: "prior-auth",
  question: "q",
  daily_at,
});

test("the shipped jobs.json is valid", () => {
  const path = join(dirname(fileURLToPath(import.meta.url)), "jobs.json");
  const jobs = validateJobs(JSON.parse(readFileSync(path, "utf-8")), AGENTS);
  assert.ok(jobs.length > 0);
});

test("validateJobs rejects bad timetables", () => {
  const base = { id: "a", agent: "prior-auth", question: "q" };
  assert.throws(() => validateJobs({}, AGENTS), /array/);
  assert.throws(() => validateJobs([{ ...base, daily_at: "7:30" }], AGENTS), /HH:MM/);
  assert.throws(() => validateJobs([{ ...base, daily_at: "24:00" }], AGENTS), /HH:MM/);
  assert.throws(() => validateJobs([{ ...base, every_minutes: 1 }], AGENTS), /at least 5/);
  assert.throws(() => validateJobs([base], AGENTS), /exactly one/);
  assert.throws(
    () => validateJobs([{ ...base, daily_at: "07:30", every_minutes: 30 }], AGENTS),
    /exactly one/
  );
  assert.throws(
    () => validateJobs([{ ...base, agent: "nope", daily_at: "07:30" }], AGENTS),
    /unknown agent/
  );
  assert.throws(() => validateJobs([{ ...base, question: " ", daily_at: "07:30" }], AGENTS), /question/);
  assert.throws(
    () =>
      validateJobs(
        [
          { ...base, daily_at: "07:30" },
          { ...base, daily_at: "08:30" },
        ],
        AGENTS
      ),
    /duplicate/
  );
});

test("daily job: not due before its slot, due after, once per day", () => {
  const job = daily("07:30");
  const at = (h: number, m: number, day = 10) => new Date(2026, 0, day, h, m, 0, 0);

  assert.equal(isDue(job, undefined, at(7, 29)), false);
  assert.equal(isDue(job, undefined, at(7, 30)), true);
  // Server booted late: catches up the same day.
  assert.equal(isDue(job, undefined, at(15, 0)), true);
  // Already ran today after the slot.
  assert.equal(isDue(job, at(7, 31).toISOString(), at(15, 0)), false);
  // Yesterday's run does not satisfy today's slot.
  assert.equal(isDue(job, at(7, 31, 9).toISOString(), at(7, 30)), true);
  // …but not before today's slot.
  assert.equal(isDue(job, at(7, 31, 9).toISOString(), at(6, 0)), false);
});

test("interval job: due on first sight and after the interval", () => {
  const job: ScheduledJob = { id: "j", agent: "prior-auth", question: "q", every_minutes: 30 };
  const t0 = new Date(2026, 0, 10, 9, 0);
  assert.equal(isDue(job, undefined, t0), true);
  assert.equal(isDue(job, t0.toISOString(), new Date(t0.getTime() + 29 * 60_000)), false);
  assert.equal(isDue(job, t0.toISOString(), new Date(t0.getTime() + 30 * 60_000)), true);
});

test("disabled jobs are never due", () => {
  assert.equal(isDue({ ...daily("00:00"), enabled: false }, undefined, new Date()), false);
});

test("tick runs a due job once, as caller cron, and records the run", async () => {
  const calls: Array<{ question: string; caller: string }> = [];
  const clock = new Date(2026, 0, 10, 8, 0);
  const scheduler = createScheduler({
    jobs: [{ id: "triage", agent: "prior-auth", question: "triage the queue", daily_at: "07:30" }],
    runners: {
      "prior-auth": async (question, opts) => {
        calls.push({ question, caller: opts.caller });
        return { answer: "3 stale auths", cost_usd: 0.02 };
      },
    },
    now: () => clock,
  });

  const first = await scheduler.tick();
  assert.equal(first.length, 1);
  assert.equal(first[0].ok, true);
  assert.deepEqual(calls, [{ question: "triage the queue", caller: "cron" }]);

  // Same day, second tick: nothing to do.
  assert.deepEqual(await scheduler.tick(), []);
  assert.equal(calls.length, 1);

  assert.equal(readLastRuns().triage, clock.toISOString());
  const runs = readRecentRuns();
  assert.equal(runs.length, 1);
  assert.equal(runs[0].answer, "3 stale auths");
});

test("a failing run is recorded and not retried the same day", async () => {
  let attempts = 0;
  const scheduler = createScheduler({
    jobs: [{ id: "sweep", agent: "denials-appeals", question: "q", daily_at: "00:00" }],
    runners: {
      "denials-appeals": async () => {
        attempts++;
        throw new Error("api down");
      },
    },
    now: () => new Date(2026, 0, 10, 9, 0),
  });

  const [record] = await scheduler.tick();
  assert.equal(record.ok, false);
  assert.equal(record.error, "api down");
  await scheduler.tick();
  assert.equal(attempts, 1);
});

test("an agent-reported error marks the run as failed", async () => {
  const scheduler = createScheduler({
    jobs: [{ id: "b", agent: "medical-biller", question: "q", every_minutes: 60 }],
    runners: {
      "medical-biller": async () => ({
        answer: "Daily budget exhausted",
        cost_usd: 0,
        error: "budget_exhausted",
      }),
    },
  });
  const [record] = await scheduler.tick();
  assert.equal(record.ok, false);
  assert.equal(record.error, "budget_exhausted");
});

test("overlapping ticks do not double-run a job", async () => {
  let running = 0;
  let maxRunning = 0;
  let runs = 0;
  const scheduler = createScheduler({
    jobs: [{ id: "slow", agent: "prior-auth", question: "q", every_minutes: 5 }],
    runners: {
      "prior-auth": async () => {
        runs++;
        running++;
        maxRunning = Math.max(maxRunning, running);
        await new Promise((r) => setTimeout(r, 20));
        running--;
        return { answer: "", cost_usd: 0 };
      },
    },
  });
  await Promise.all([scheduler.tick(), scheduler.tick(), scheduler.tick()]);
  assert.equal(runs, 1);
  assert.equal(maxRunning, 1);
});
