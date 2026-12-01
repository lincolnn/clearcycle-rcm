/**
 * Shared skill refinement job.
 *
 * Reads each agent's skill library, picks underperforming skills via
 * the gating rules below, and asks Claude to rewrite each one. The
 * rewrite lands as a *proposal* in server/<agent_dir>/skills/proposed/
 * — never overwriting the live library. The founder reviews and
 * approves before promotion.
 *
 * Run via `npm run refine` (CLI) or wire to the scheduler. Use
 * --dry-run to see what *would* be refined without calling Claude.
 *
 * Cost: each refinement is one Sonnet call (~1.1K in / ~600 out).
 * Gating + 7-day cooldown means realistic monthly cost is well under
 * $1 across all four agents.
 */
import Anthropic from "@anthropic-ai/sdk";
import { readFileSync, readdirSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { getAgent } from "../delegation/registry.ts";
import {
  createSkillProposal,
  type SkillShape,
} from "./proposals/index.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const REFINE_MODEL = "claude-sonnet-4-20250514";
const REFINE_MAX_TOKENS = 2048;

const REQUIRED_FIELDS = [
  "id",
  "name",
  "version",
  "status",
  "trigger_keywords",
  "instruction",
  "example_q",
  "example_a",
];

/** Gating rules — when is a skill eligible for refinement? */
export function shouldRefine(skill: SkillShape): boolean {
  if (skill.status !== "active") return false;
  if (skill.uses < 10) return false;
  if (skill.avg_rating == null || skill.avg_rating >= 3.5) return false;
  if (skill.last_refined) {
    const daysSince =
      (Date.now() - new Date(skill.last_refined).getTime()) /
      (1000 * 60 * 60 * 24);
    if (daysSince < 7) return false;
  }
  return true;
}

/**
 * Pluggable LLM refiner. Tests inject a stub; production uses the
 * default Anthropic-backed implementation.
 */
export type RefineFn = (
  agent_id: string,
  skill: SkillShape
) => Promise<SkillShape | { error: string }>;

let _client: Anthropic | null = null;
function getClient(): Anthropic {
  if (!_client) {
    _client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  }
  return _client;
}

/**
 * Default refiner: ask Claude to rewrite the skill, parse the JSON
 * response, validate the required fields, and stamp provenance.
 */
export const defaultRefiner: RefineFn = async (agent_id, skill) => {
  const client = getClient();
  const prompt = `This ${agent_id} agent skill has an average rating of ${skill.avg_rating}/5 after ${skill.uses} uses. Rewrite it to be more effective.

Current skill:
${JSON.stringify(skill, null, 2)}

Return ONLY valid JSON matching the exact same schema. Keep the same id, increment the version by 1, set created_by to "refined", and set refined_from to "${skill.id}". Reset uses to 0, ratings to [], and avg_rating to null. Update the instruction, example_q, and example_a to be more effective. Preserve trigger_keywords unless they're clearly wrong.`;

  let response;
  try {
    response = await client.messages.create({
      model: REFINE_MODEL,
      max_tokens: REFINE_MAX_TOKENS,
      messages: [{ role: "user", content: prompt }],
    });
  } catch (err) {
    return { error: `Claude API error: ${(err as Error).message}` };
  }

  const text = response.content
    .filter((b) => b.type === "text")
    .map((b) => (b.type === "text" ? b.text : ""))
    .join("");

  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return { error: "No JSON found in response" };

  let parsed: SkillShape;
  try {
    parsed = JSON.parse(match[0]) as SkillShape;
  } catch (err) {
    return { error: `JSON parse failed: ${(err as Error).message}` };
  }

  for (const field of REQUIRED_FIELDS) {
    if (!(field in parsed)) {
      return { error: `Missing required field in refined skill: ${field}` };
    }
  }

  // Defense: even if the model returned drifted ids/version/provenance,
  // overwrite to what the contract requires.
  parsed.id = skill.id;
  parsed.version = skill.version + 1;
  parsed.created_by = "refined";
  parsed.refined_from = skill.id;
  parsed.uses = 0;
  parsed.ratings = [];
  parsed.avg_rating = null;
  parsed.last_used = null;
  // last_refined stamped on approval, not here

  return parsed;
};

export interface RefineResult {
  agent_id: string;
  skill_id: string;
  action: "would_refine" | "proposed" | "skipped" | "error";
  proposal_id?: string;
  reason?: string;
}

export async function refineAgentSkills(
  agent_id: string,
  opts: { dryRun?: boolean; refiner?: RefineFn } = {}
): Promise<RefineResult[]> {
  const reg = getAgent(agent_id);
  if (!reg?.skills_dir) {
    return [
      {
        agent_id,
        skill_id: "(none)",
        action: "skipped",
        reason: `${agent_id} has no skills_dir in registry`,
      },
    ];
  }
  const libDir = reg.skills_dir;
  if (!existsSync(libDir)) {
    return [
      {
        agent_id,
        skill_id: "(none)",
        action: "skipped",
        reason: `library dir does not exist: ${libDir}`,
      },
    ];
  }

  const refiner = opts.refiner ?? defaultRefiner;
  const files = readdirSync(libDir).filter((f) => f.endsWith(".json"));
  const results: RefineResult[] = [];

  for (const file of files) {
    const filePath = join(libDir, file);
    let skill: SkillShape;
    try {
      skill = JSON.parse(readFileSync(filePath, "utf-8")) as SkillShape;
    } catch {
      results.push({
        agent_id,
        skill_id: file,
        action: "skipped",
        reason: "invalid JSON",
      });
      continue;
    }

    if (!shouldRefine(skill)) {
      results.push({
        agent_id,
        skill_id: skill.id,
        action: "skipped",
        reason: `uses=${skill.uses}, avg_rating=${skill.avg_rating}, status=${skill.status}, last_refined=${skill.last_refined ?? "never"}`,
      });
      continue;
    }

    if (opts.dryRun) {
      results.push({
        agent_id,
        skill_id: skill.id,
        action: "would_refine",
        reason: `uses=${skill.uses}, avg_rating=${skill.avg_rating}`,
      });
      continue;
    }

    const refined = await refiner(agent_id, skill);
    if ("error" in refined) {
      results.push({
        agent_id,
        skill_id: skill.id,
        action: "error",
        reason: refined.error,
      });
      continue;
    }

    const proposal = createSkillProposal({
      proposing_agent: agent_id, // self-refinement
      target_agent: agent_id,
      kind: "refinement",
      target_skill_id: skill.id,
      target_skill_version: skill.version,
      proposed_skill: refined,
      rationale: `avg_rating ${skill.avg_rating} after ${skill.uses} uses`,
      evidence: { uses: skill.uses, avg_rating: skill.avg_rating ?? null },
    });
    if ("error" in proposal) {
      results.push({
        agent_id,
        skill_id: skill.id,
        action: "error",
        reason: proposal.error,
      });
      continue;
    }
    results.push({
      agent_id,
      skill_id: skill.id,
      action: "proposed",
      proposal_id: proposal.id,
    });
  }

  return results;
}

const DEFAULT_AGENT_ROSTER = [
  "jennie",
  "cfo",
  "sales-manager",
  "medical-biller",
];

export async function refineAllAgents(
  opts: {
    dryRun?: boolean;
    refiner?: RefineFn;
    agents?: string[];
  } = {}
): Promise<RefineResult[]> {
  const agents = opts.agents ?? DEFAULT_AGENT_ROSTER;
  const all: RefineResult[] = [];
  for (const a of agents) {
    const sub = await refineAgentSkills(a, opts);
    all.push(...sub);
  }
  return all;
}

// CLI entry point. Run with: npm run refine [-- --dry-run] [-- --agent <id>]
const isMain = process.argv[1]?.endsWith("refineSkills.ts");
if (isMain) {
  const dotenv = await import("dotenv");
  dotenv.config({
    path: join(__dirname, "..", "..", "..", ".env"),
  });

  const dryRun = process.argv.includes("--dry-run");
  const agentArgIdx = process.argv.indexOf("--agent");
  const agentArg =
    agentArgIdx >= 0 ? process.argv[agentArgIdx + 1] : undefined;

  console.log(
    `Running shared skill refinement (dry-run: ${dryRun}, agent: ${agentArg ?? "all"})...`
  );
  const results = agentArg
    ? await refineAgentSkills(agentArg, { dryRun })
    : await refineAllAgents({ dryRun });
  console.log("\nResults:");
  for (const r of results) {
    const tag = r.proposal_id ? ` → ${r.proposal_id}` : "";
    console.log(
      `  [${r.agent_id}] ${r.skill_id}: ${r.action}${r.reason ? ` — ${r.reason}` : ""}${tag}`
    );
  }
  console.log(`\nTotal: ${results.length} skills processed`);
}
