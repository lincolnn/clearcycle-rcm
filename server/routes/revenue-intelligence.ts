import { Router } from "express";
import { runAgentAsk } from "../revenue_intelligence/agent.ts";
import { loadSkills } from "../revenue_intelligence/skills/index.ts";
import { isAuthorized, MAX_DELEGATION_DEPTH } from "../agents/authorization.ts";
import { setIO as setProposeIO } from "../revenue_intelligence/tools/proposeAction.ts";
import type { Server as SocketIOServer } from "socket.io";

const AGENT_ID = "revenue-intelligence";

const router = Router();

export function initRevenueIntelligence(io: SocketIOServer) {
  setProposeIO(io);
}

// --- Health -----------------------------------------------------------------
router.get("/health", (_req, res) => {
  const skills = loadSkills();
  res.json({
    status: "ok",
    agent: AGENT_ID,
    role: "Underpayment detection + revenue analytics — sub-agent of medical-biller",
    skills_loaded: skills.length,
    timestamp: new Date().toISOString(),
  });
});

// --- Skills -----------------------------------------------------------------
router.get("/skills", (_req, res) => {
  res.json({ skills: loadSkills() });
});

// --- Ask (internal) ---------------------------------------------------------
router.post("/ask", async (req, res) => {
  const { question, caller, correlation_id, depth } = req.body ?? {};

  if (!question || typeof question !== "string") {
    res.status(400).json({ error: "question is required" });
    return;
  }
  if (!caller || typeof caller !== "string") {
    res.status(400).json({ error: "caller is required" });
    return;
  }
  if (!isAuthorized(AGENT_ID, caller)) {
    res
      .status(403)
      .json({ error: `Caller ${caller} not authorized to ask ${AGENT_ID}` });
    return;
  }
  const d = typeof depth === "number" ? depth : 1;
  if (d > MAX_DELEGATION_DEPTH) {
    res.status(409).json({ error: "Max delegation depth exceeded" });
    return;
  }

  try {
    const result = await runAgentAsk(question, {
      caller,
      correlation_id: String(correlation_id ?? `corr_${Date.now()}`),
      depth: d,
    });
    res.json(result);
  } catch (err) {
    console.error("Revenue Intelligence ask error:", err);
    res.status(500).json({ error: "Agent request failed" });
  }
});

export default router;
