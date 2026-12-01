import { Router } from "express";
import { runAgentAsk } from "../medical_biller/agent.ts";
import { loadSkills } from "../medical_biller/skills/index.ts";
import { isAuthorized, MAX_DELEGATION_DEPTH } from "../agents/authorization.ts";
import { setIO as setProposeIO } from "../medical_biller/tools/proposeAction.ts";
import type { Server as SocketIOServer } from "socket.io";

const router = Router();

export function initMedicalBiller(io: SocketIOServer) {
  setProposeIO(io);
}

// --- Health -----------------------------------------------------------------
router.get("/health", (_req, res) => {
  const skills = loadSkills();
  res.json({
    status: "ok",
    agent: "medical-biller",
    role: "Prior Auth & Denials/Appeals",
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
  const { question, caller, correlation_id, depth, chain } = req.body ?? {};

  if (!question || typeof question !== "string") {
    res.status(400).json({ error: "question is required" });
    return;
  }
  if (!caller || typeof caller !== "string") {
    res.status(400).json({ error: "caller is required" });
    return;
  }
  if (!isAuthorized("medical-biller", caller)) {
    res
      .status(403)
      .json({ error: `Caller ${caller} not authorized to ask medical-biller` });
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
      chain: Array.isArray(chain) ? chain : undefined,
    });
    res.json(result);
  } catch (err) {
    console.error("Medical Biller ask error:", err);
    res.status(500).json({ error: "Agent request failed" });
  }
});

export default router;
