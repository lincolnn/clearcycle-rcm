import { intakeRoute } from "../denials_appeals/cases/intake.ts";
import { Router } from "express";
import { runAgentAsk } from "../prior_auth/agent.ts";
import { loadSkills } from "../prior_auth/skills/index.ts";
import { isAuthorized, MAX_DELEGATION_DEPTH } from "../agents/authorization.ts";
import { setIO as setProposeIO } from "../prior_auth/tools/proposeAction.ts";
import type { Server as SocketIOServer } from "socket.io";

const router = Router();
router.post("/cases/:denial_id/intake", intakeRoute("prior-auth"));

export function initPriorAuth(io: SocketIOServer) {
  setProposeIO(io);
}

// --- Health -----------------------------------------------------------------
router.get("/health", (_req, res) => {
  const skills = loadSkills();
  res.json({
    status: "ok",
    agent: "prior-auth",
    role: "Prior Authorization workflow — sub-agent of medical-biller",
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
  if (!isAuthorized("prior-auth", caller)) {
    res
      .status(403)
      .json({ error: `Caller ${caller} not authorized to ask prior-auth` });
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
    console.error("Prior Auth ask error:", err);
    res.status(500).json({ error: "Agent request failed" });
  }
});

export default router;
