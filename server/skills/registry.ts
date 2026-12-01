/**
 * Cross-agent skill registry.
 *
 * Every agent owns its own skill library on disk under
 * `server/<agent>/skills/library/*.json`. This module is the single
 * read/write surface when you want to operate on *all* agents' skills
 * at once (e.g. the Skills dashboard).
 *
 * Agents still own their own skill-matching at query time — this module
 * is for human curation, not runtime.
 *
 * To register a new agent's skill library, extend AGENT_SKILL_DIRS and
 * AGENT_CACHE_INVALIDATORS below.
 */

import { isFileId } from "../shared/fileId.ts";
import { readFileSync, readdirSync, writeFileSync, existsSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { invalidateCache as invalidatePriorAuth } from "../prior_auth/skills/index.ts";
import { invalidateCache as invalidateDenialsAppeals } from "../denials_appeals/skills/index.ts";
import { invalidateCache as invalidateMedicalBiller } from "../medical_biller/skills/index.ts";
import { invalidateCache as invalidateRevenueIntelligence } from "../revenue_intelligence/skills/index.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const SERVER_ROOT = join(__dirname, "..");

export interface Skill {
  id: string;
  name: string;
  version: number;
  status: "active" | "deprecated" | "pending_review";
  trigger_keywords: string[];
  instruction: string;
  example_q: string;
  example_a: string;
  created_at: string;
  created_by: "seed" | "agent" | "refined";
  refined_from: string | null;
  uses: number;
  ratings: { message_id: string; rating: number; timestamp: string }[];
  avg_rating: number | null;
  last_used: string | null;
  last_refined: string | null;
}

export interface SkillWithAgent extends Skill {
  agent_id: string;
}

/** Map agent id → filesystem path to their skill library directory. */
const AGENT_SKILL_DIRS: Record<string, string> = {
  "medical-biller": join(SERVER_ROOT, "medical_biller", "skills", "library"),
  "prior-auth": join(SERVER_ROOT, "prior_auth", "skills", "library"),
  "denials-appeals": join(SERVER_ROOT, "denials_appeals", "skills", "library"),
  "revenue-intelligence": join(
    SERVER_ROOT,
    "revenue_intelligence",
    "skills",
    "library"
  ),
};

/** Per-agent cache invalidators — called after a write. */
const AGENT_CACHE_INVALIDATORS: Record<string, (() => void) | undefined> = {
  "medical-biller": invalidateMedicalBiller,
  "prior-auth": invalidatePriorAuth,
  "denials-appeals": invalidateDenialsAppeals,
  "revenue-intelligence": invalidateRevenueIntelligence,
};

export function knownAgentIds(): string[] {
  return Object.keys(AGENT_SKILL_DIRS);
}

export function skillPath(agent_id: string, skill_id: string): string | null {
  const dir = AGENT_SKILL_DIRS[agent_id];
  if (typeof dir !== "string" || !isFileId(skill_id)) return null;
  return join(dir, `${skill_id}.json`);
}

export function listSkillsForAgent(agent_id: string): Skill[] {
  const dir = AGENT_SKILL_DIRS[agent_id];
  if (!dir || !existsSync(dir)) return [];
  const out: Skill[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    try {
      const raw = readFileSync(join(dir, f), "utf-8");
      out.push(JSON.parse(raw) as Skill);
    } catch {
      // skip malformed
    }
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

export function listAllSkills(): SkillWithAgent[] {
  const out: SkillWithAgent[] = [];
  for (const agent_id of knownAgentIds()) {
    for (const s of listSkillsForAgent(agent_id)) {
      out.push({ ...s, agent_id });
    }
  }
  return out;
}

export function getSkill(
  agent_id: string,
  skill_id: string
): SkillWithAgent | null {
  const path = skillPath(agent_id, skill_id);
  if (!path || !existsSync(path)) return null;
  try {
    const raw = readFileSync(path, "utf-8");
    return { ...(JSON.parse(raw) as Skill), agent_id };
  } catch {
    return null;
  }
}

/**
 * Fields a human editor can change via the Skills dashboard. Other
 * fields (ratings, uses, avg_rating, timestamps) are system-managed.
 */
export interface EditableFields {
  name?: string;
  status?: "active" | "deprecated" | "pending_review";
  trigger_keywords?: string[];
  instruction?: string;
  example_q?: string;
  example_a?: string;
}

/**
 * Apply an edit to a skill. Bumps `version` and rewrites the file.
 * Returns the updated skill or null if not found. Invalidates the
 * agent's runtime cache so the next query picks up the change.
 */
export function editSkill(
  agent_id: string,
  skill_id: string,
  patch: EditableFields
): SkillWithAgent | null {
  const path = skillPath(agent_id, skill_id);
  if (!path || !existsSync(path)) return null;

  let skill: Skill;
  try {
    skill = JSON.parse(readFileSync(path, "utf-8")) as Skill;
  } catch {
    return null;
  }

  const prevVersion = skill.version ?? 1;
  const updated: Skill = {
    ...skill,
    ...(patch.name != null ? { name: patch.name } : {}),
    ...(patch.status != null ? { status: patch.status } : {}),
    ...(patch.trigger_keywords != null
      ? { trigger_keywords: patch.trigger_keywords }
      : {}),
    ...(patch.instruction != null ? { instruction: patch.instruction } : {}),
    ...(patch.example_q != null ? { example_q: patch.example_q } : {}),
    ...(patch.example_a != null ? { example_a: patch.example_a } : {}),
    version: prevVersion + 1,
  };

  writeFileSync(path, JSON.stringify(updated, null, 2));

  const invalidate = AGENT_CACHE_INVALIDATORS[agent_id];
  if (invalidate) invalidate();

  return { ...updated, agent_id };
}
