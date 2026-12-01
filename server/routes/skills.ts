import { Router } from "express";
import {
  listAllSkills,
  getSkill,
  editSkill,
  knownAgentIds,
  type EditableFields,
} from "../skills/registry.ts";

const router = Router();

// GET /api/skills — list every skill across every agent, tagged by agent_id.
router.get("/", (_req, res) => {
  const skills = listAllSkills();
  res.json({
    count: skills.length,
    agents: knownAgentIds(),
    skills,
  });
});

// GET /api/skills/:agent/:id — one skill
router.get("/:agent/:id", (req, res) => {
  const s = getSkill(req.params.agent, req.params.id);
  if (!s) {
    res.status(404).json({ error: "not found" });
    return;
  }
  res.json(s);
});

// PUT /api/skills/:agent/:id — update editable fields
router.put("/:agent/:id", (req, res) => {
  const patch = req.body as EditableFields;
  if (!patch || typeof patch !== "object") {
    res.status(400).json({ error: "body required" });
    return;
  }
  if (Array.isArray(patch) || [patch.name, patch.instruction, patch.example_q, patch.example_a]
    .some(value => value != null && typeof value !== "string")) {
    res.status(400).json({ error: "Invalid skill fields" });
    return;
  }
  // Validate trigger_keywords if present.
  if (
    patch.trigger_keywords != null &&
    (!Array.isArray(patch.trigger_keywords) ||
      !patch.trigger_keywords.every((t) => typeof t === "string"))
  ) {
    res.status(400).json({ error: "trigger_keywords must be string[]" });
    return;
  }
  if (
    patch.status != null &&
    !["active", "deprecated", "pending_review"].includes(patch.status)
  ) {
    res.status(400).json({ error: "invalid status" });
    return;
  }
  const updated = editSkill(req.params.agent, req.params.id, patch);
  if (!updated) {
    res.status(404).json({ error: "not found" });
    return;
  }
  res.json(updated);
});

export default router;
