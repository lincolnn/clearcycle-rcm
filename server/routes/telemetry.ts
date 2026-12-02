import { Router } from "express";
import { loadEvents, summarize } from "../telemetry/query.ts";
import { checkBudget } from "../telemetry/budget.ts";

const router = Router();

// List known agent ids. Kept in sync with AGENT_REGISTRY by convention.
const KNOWN_AGENTS = [
  "medical-biller",
  "pre-submission",
  "eligibility-verification",
  "prior-auth",
  "denials-appeals",
  "revenue-intelligence",
];

// GET /api/telemetry/events
// Query params: agent, since (hours, default 24), source, limit
router.get("/events", (req, res) => {
  const agent_id = req.query.agent ? String(req.query.agent) : undefined;
  const source = req.query.source ? String(req.query.source) : undefined;
  const sinceHours = Number(req.query.since ?? 24);
  const limit = Number(req.query.limit ?? 100);
  if (!Number.isFinite(sinceHours) || sinceHours <= 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
    return res.status(400).json({ error: "Invalid telemetry range or limit (1–1000)" });
  }
  const since_ts = Date.now() - sinceHours * 3_600_000;

  const events = loadEvents({ agent_id, source, since_ts, limit });
  res.json({ count: events.length, events });
});

// GET /api/telemetry/summary
// Returns per-agent summaries over a window (default 24h).
router.get("/summary", (req, res) => {
  const window = Number(req.query.window ?? 24);
  if (!Number.isFinite(window) || window <= 0) return res.status(400).json({ error: "Invalid window" });
  const onlyAgent = req.query.agent ? String(req.query.agent) : null;
  const agents = onlyAgent ? [onlyAgent] : KNOWN_AGENTS;

  const summaries = agents.map((id) => summarize(id, window));
  res.json({ window_hours: window, agents: summaries });
});

// GET /api/telemetry/budgets
// Returns today's budget status per agent.
router.get("/budgets", (_req, res) => {
  const budgets = KNOWN_AGENTS.map((id) => checkBudget(id));
  res.json({ budgets });
});

export default router;
