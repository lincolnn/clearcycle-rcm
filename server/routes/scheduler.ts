import { makeReviewer } from "../billing_verification/agent.ts";
import { Router } from "express";
import type { Server as SocketIOServer } from "socket.io";
import { runAgentAsk as askMedicalBiller } from "../medical_biller/agent.ts";
import { runAgentAsk as askPriorAuth } from "../prior_auth/agent.ts";
import { runAgentAsk as askDenialsAppeals } from "../denials_appeals/agent.ts";
import { runAgentAsk as askRevenueIntelligence } from "../revenue_intelligence/agent.ts";
import {
  createScheduler,
  isDue,
  loadJobs,
  readLastRuns,
  readRecentRuns,
  schedulerEnabled,
  type JobRunner,
  type ScheduledJob,
} from "../scheduler/index.ts";

const RUNNERS: Record<string, JobRunner> = {
  "medical-biller": askMedicalBiller,
  "pre-submission": makeReviewer("pre-submission"),
  "eligibility-verification": makeReviewer("eligibility-verification"),
  "prior-auth": askPriorAuth,
  "denials-appeals": askDenialsAppeals,
  "revenue-intelligence": askRevenueIntelligence,
};

const router = Router();
let jobs: ScheduledJob[] = [];

/**
 * Load the timetable and, when SCHEDULER_ENABLED=true, start ticking.
 * A malformed jobs file throws here so the server refuses to boot with a
 * timetable it would silently ignore.
 */
export function initScheduler(io: SocketIOServer): void {
  jobs = loadJobs(Object.keys(RUNNERS));
  if (!schedulerEnabled()) return;
  const scheduler = createScheduler({
    jobs,
    runners: RUNNERS,
    onRun: (record) => {
      // Briefing text can contain PHI; send only the outcome over the socket.
      io.emit("scheduler:run", {
        job_id: record.job_id,
        agent: record.agent,
        ok: record.ok,
        finished_at: record.finished_at,
      });
      console.log(
        `[scheduler] ${record.job_id} ${record.ok ? "ok" : `failed: ${record.error}`} ($${record.cost_usd.toFixed(4)})`
      );
    },
  });
  scheduler.start();
  console.log(`Scheduler: ENABLED (${jobs.filter((j) => j.enabled !== false).length} jobs)`);
}

// Read-only status: the timetable, when each job last started, and the
// most recent run results (including the briefing each run produced).
router.get("/", (_req, res) => {
  const lastRuns = readLastRuns();
  const now = new Date();
  res.json({
    enabled: schedulerEnabled(),
    jobs: jobs.map((job) => ({
      ...job,
      last_started_at: lastRuns[job.id] ?? null,
      due_now: schedulerEnabled() && isDue(job, lastRuns[job.id], now),
    })),
    recent_runs: readRecentRuns(20),
  });
});

export default router;
