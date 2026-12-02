import { checkLiveCoverage, liveSubscriber, stediConfig } from "../billing_verification/stedi.ts";
import { Router } from "express";
import { isAuthorized, MAX_DELEGATION_DEPTH } from "../agents/authorization.ts";
import { makeReviewer } from "../billing_verification/agent.ts";
import { runReview, type Reviewer } from "../billing_verification/review.ts";

export function reviewerRoutes(id: Reviewer) {
  const router = Router();
  const ask = makeReviewer(id);
  router.get("/health", (_req, res) => res.json({ status: "ok", agent: id }));
  router.get("/skills", (_req, res) => res.json({ skills: [] }));
  if (id === "eligibility-verification") {
    router.get("/live", (_req, res) => {
      const config = stediConfig();
      res.json({ enabled: Boolean(config), practice: config?.practice });
    });
    router.post("/live", async (req, res) => {
      const config = stediConfig();
      if (!config) return res.status(503).json({ error: "Stedi eligibility is not configured for this practice." });
      const input = liveSubscriber.safeParse(req.body);
      if (!input.success) return res.status(400).json({ error: "Check the subscriber fields, dates and service type code." });
      try {
        res.json(await checkLiveCoverage(input.data, config));
      } catch {
        res.status(502).json({ error: "No usable response from Stedi. Check the transaction in Stedi before retrying." });
      }
    });
  }
  router.post("/review", (req, res) => {
    const result = runReview(id, req.body ?? {});
    res.status("error" in result ? 400 : 200).json(result);
  });
  router.post("/ask", async (req, res) => {
    const { caller, question, depth = 1, correlation_id } = req.body ?? {};
    if (typeof question !== "string" || !question.trim()) return res.status(400).json({ error: "Question required" });
    if (!isAuthorized(id, caller)) return res.sendStatus(403);
    if (depth > MAX_DELEGATION_DEPTH) return res.sendStatus(409);
    try {
      res.json(await ask(question, { caller, depth, correlation_id: String(correlation_id ?? Date.now()) }));
    } catch {
      res.status(500).json({ error: "Agent request failed" });
    }
  });
  return router;
}
