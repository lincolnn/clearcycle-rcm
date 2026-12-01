/**
 * Skill proposal store.
 *
 * Refinement jobs and agents propose skill rewrites here. Each
 * proposal sits as a JSON record with status:"pending" until the
 * founder approves or rejects it.
 *
 * Layout: proposals live alongside each agent's skill library at
 *   server/<agent_dir>/skills/proposed/<proposal_id>.json
 *
 * On approval the proposed_skill is written into the library at
 * server/<agent_dir>/skills/library/<skill_id>.json, replacing the
 * previous version. The previous version's id stays the same so
 * rating history references survive; we bump `version` and stamp
 * created_by:"refined" + refined_from:<original_id>.
 *
 * Like canon proposals, this module enforces no caller-side auth —
 * the founder is the only legitimate caller of approve/reject. Wire
 * any HTTP surface behind founder-only auth.
 */
import { isFileId } from "../../fileId.ts";
import {
  readFileSync,
  readdirSync,
  writeFileSync,
  existsSync,
  mkdirSync,
} from "fs";
import { join } from "path";
import { getAgent } from "../../delegation/registry.ts";

export type SkillProposalStatus = "pending" | "approved" | "rejected";

/**
 * Structural shape of a skill we care about for proposals. The full
 * Skill type lives in each agent's skills module; we use a structural
 * subtype here so this module isn't coupled to any one agent's typing.
 */
export interface SkillShape {
  id: string;
  name: string;
  version: number;
  status: string;
  trigger_keywords: string[];
  instruction: string;
  example_q: string;
  example_a: string;
  created_at: string;
  created_by: string;
  refined_from: string | null;
  uses: number;
  ratings?: unknown[];
  avg_rating?: number | null;
  last_used?: string | null;
  last_refined?: string | null;
}

/**
 * "refinement": rewriting an existing skill in target_agent's library
 * (target_skill_version is the current version; on approval the
 * previous version is archived and replaced)
 *
 * "new": adding a brand-new skill to target_agent's library
 * (target_skill_version is 0; on approval the skill is written for
 * the first time, no archive)
 */
export type SkillProposalKind = "refinement" | "new";

export interface SkillProposal {
  id: string;
  /**
   * The agent who created the proposal ("cfo", "jennie", etc.). May
   * differ from target_agent for cross-agent contributions —
   * e.g. Jennie proposing a new skill for CFO's library.
   */
  proposing_agent: string;
  /** Which agent's library this proposal targets ("cfo", "jennie", etc.). */
  target_agent: string;
  /** "refinement" of an existing skill, or a "new" skill to add. */
  kind: SkillProposalKind;
  /** Skill id (existing for refinement, new for novel proposals). */
  target_skill_id: string;
  /** Version of the skill at proposal time (0 for new skills). */
  target_skill_version: number;
  /** Full skill object that would be written on approval. */
  proposed_skill: SkillShape;
  /** Why this proposal was generated. */
  rationale: string;
  /** Evidence the proposer used (e.g. low-rated message ids, avg_rating). */
  evidence: {
    uses: number;
    avg_rating: number | null;
    low_rated_message_ids?: string[];
    notes?: string;
  };
  status: SkillProposalStatus;
  created_at: string;
  resolved_at?: string;
  resolution_note?: string;
}

function resolveAgentSkillsDir(agent_id: string): string | null {
  const reg = getAgent(agent_id);
  return reg?.skills_dir ?? null;
}

function resolveProposalsDir(agent_id: string): string | null {
  const skillsDir = resolveAgentSkillsDir(agent_id);
  if (!skillsDir) return null;
  // skillsDir ends in "library"; proposals go alongside it as "proposed".
  // server/cfo/skills/library  →  server/cfo/skills/proposed
  return join(skillsDir, "..", "proposed");
}

function ensureDir(dir: string) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

function generateId(target_agent: string, skill_id: string): string {
  const ts = Date.now().toString(36);
  return `skillprop-${target_agent}-${skill_id}-${ts}`;
}

export function createSkillProposal(input: {
  /** Defaults to target_agent when omitted (self-proposal / refinement). */
  proposing_agent?: string;
  target_agent: string;
  /** Defaults to "refinement" for back-compat with the original API. */
  kind?: SkillProposalKind;
  target_skill_id: string;
  target_skill_version: number;
  proposed_skill: SkillShape;
  rationale: string;
  evidence: SkillProposal["evidence"];
}): SkillProposal | { error: string } {
  const dir = resolveProposalsDir(input.target_agent);
  if (!dir) return { error: `Unknown target_agent: ${input.target_agent}` };
  ensureDir(dir);

  if (!isFileId(input.target_skill_id)) return { error: "Invalid skill id" };
  if (input.proposed_skill.id !== input.target_skill_id) {
    return {
      error: `proposed_skill.id (${input.proposed_skill.id}) must match target_skill_id (${input.target_skill_id})`,
    };
  }

  const kind: SkillProposalKind = input.kind ?? "refinement";
  const proposing_agent = input.proposing_agent ?? input.target_agent;

  // Cross-check: if kind is "new", the target file must not exist;
  // if "refinement", it should. Soft-warn rather than hard-fail so
  // admin tooling can still create reconciliation proposals when
  // state has drifted.
  const skillsDir = resolveAgentSkillsDir(input.target_agent);
  if (skillsDir) {
    const existing = existsSync(join(skillsDir, `${input.target_skill_id}.json`));
    if (kind === "new" && existing) {
      return {
        error: `kind:"new" but ${input.target_skill_id} already exists in ${input.target_agent} library — use kind:"refinement"`,
      };
    }
    if (kind === "refinement" && !existing) {
      return {
        error: `kind:"refinement" but ${input.target_skill_id} does not exist in ${input.target_agent} library — use kind:"new"`,
      };
    }
  }

  const id = generateId(input.target_agent, input.target_skill_id);
  const proposal: SkillProposal = {
    id,
    proposing_agent,
    target_agent: input.target_agent,
    kind,
    target_skill_id: input.target_skill_id,
    target_skill_version: input.target_skill_version,
    proposed_skill: input.proposed_skill,
    rationale: input.rationale,
    evidence: input.evidence,
    status: "pending",
    created_at: new Date().toISOString(),
  };

  writeFileSync(join(dir, `${id}.json`), JSON.stringify(proposal, null, 2));
  return proposal;
}

export function listSkillProposals(filter?: {
  agent?: string;
  status?: SkillProposalStatus;
  skill_id?: string;
}): SkillProposal[] {
  // If agent specified, only scan that agent's dir; otherwise scan all.
  const agents = filter?.agent
    ? [filter.agent]
    : ["jennie", "cfo", "sales-manager", "medical-biller"];

  const out: SkillProposal[] = [];
  for (const a of agents) {
    const dir = resolveProposalsDir(a);
    if (!dir || !existsSync(dir)) continue;
    let files: string[];
    try {
      files = readdirSync(dir).filter((f) => f.endsWith(".json"));
    } catch {
      continue;
    }
    for (const f of files) {
      try {
        const p = JSON.parse(
          readFileSync(join(dir, f), "utf-8")
        ) as SkillProposal;
        if (filter?.status && p.status !== filter.status) continue;
        if (filter?.skill_id && p.target_skill_id !== filter.skill_id) continue;
        out.push(p);
      } catch {
        // skip malformed
      }
    }
  }
  out.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  return out;
}

export function getSkillProposal(
  target_agent: string,
  proposal_id: string
): SkillProposal | undefined {
  const dir = resolveProposalsDir(target_agent);
  if (!dir || !isFileId(proposal_id)) return undefined;
  const path = join(dir, `${proposal_id}.json`);
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as SkillProposal;
  } catch {
    return undefined;
  }
}

/**
 * Approve a skill proposal. Writes proposed_skill into the agent's
 * skill library, replacing the previous version. Marks proposal
 * approved.
 *
 * Rollback strategy: the previous library content is captured in the
 * proposal record (under proposed_skill before this call), but we
 * also write a backup file at library/.archive/<skill_id>.v<n>.json
 * so the founder can revert without re-rating.
 */
export function approveSkillProposal(
  target_agent: string,
  proposal_id: string,
  resolution_note?: string
): SkillProposal | { error: string } {
  const proposal = getSkillProposal(target_agent, proposal_id);
  if (!proposal) return { error: `Unknown proposal: ${proposal_id}` };
  if (proposal.status !== "pending") {
    return { error: `Proposal ${proposal_id} is already ${proposal.status}` };
  }

  const skillsDir = resolveAgentSkillsDir(target_agent);
  if (!skillsDir) return { error: `Unknown target_agent: ${target_agent}` };
  if (!isFileId(proposal.target_skill_id)) return { error: "Invalid skill id" };
  const libPath = join(skillsDir, `${proposal.target_skill_id}.json`);
  const kind: SkillProposalKind = proposal.kind ?? "refinement";

  // Refinement requires the target to exist; new requires it not to exist.
  // Either way, on approval we end up writing libPath. Refinements
  // archive the previous version first.
  if (kind === "refinement") {
    if (!existsSync(libPath)) {
      return {
        error: `Target skill ${proposal.target_skill_id} no longer exists in ${target_agent} library`,
      };
    }
    const archiveDir = join(skillsDir, ".archive");
    ensureDir(archiveDir);
    const currentRaw = readFileSync(libPath, "utf-8");
    let currentSkill: SkillShape | null = null;
    try {
      currentSkill = JSON.parse(currentRaw) as SkillShape;
    } catch {
      // proceed even if archive parse fails — best-effort
    }
    const archiveName = currentSkill
      ? `${currentSkill.id}.v${currentSkill.version}.json`
      : `${proposal.target_skill_id}.pre-${proposal.id}.json`;
    writeFileSync(join(archiveDir, archiveName), currentRaw);
  } else {
    // kind === "new"
    if (existsSync(libPath)) {
      return {
        error: `Target skill ${proposal.target_skill_id} already exists in ${target_agent} library — kind:"new" cannot overwrite`,
      };
    }
  }

  const stamped: SkillShape = {
    ...proposal.proposed_skill,
    last_refined:
      kind === "refinement" ? new Date().toISOString() : null,
  };
  writeFileSync(libPath, JSON.stringify(stamped, null, 2));

  // Mark approved.
  const proposalsDir = resolveProposalsDir(target_agent)!;
  proposal.status = "approved";
  proposal.resolved_at = new Date().toISOString();
  if (resolution_note) proposal.resolution_note = resolution_note;
  writeFileSync(
    join(proposalsDir, `${proposal_id}.json`),
    JSON.stringify(proposal, null, 2)
  );

  return proposal;
}

export function rejectSkillProposal(
  target_agent: string,
  proposal_id: string,
  resolution_note?: string
): SkillProposal | { error: string } {
  const proposal = getSkillProposal(target_agent, proposal_id);
  if (!proposal) return { error: `Unknown proposal: ${proposal_id}` };
  if (proposal.status !== "pending") {
    return { error: `Proposal ${proposal_id} is already ${proposal.status}` };
  }
  proposal.status = "rejected";
  proposal.resolved_at = new Date().toISOString();
  if (resolution_note) proposal.resolution_note = resolution_note;
  const proposalsDir = resolveProposalsDir(target_agent)!;
  writeFileSync(
    join(proposalsDir, `${proposal_id}.json`),
    JSON.stringify(proposal, null, 2)
  );
  return proposal;
}

/** For tooling/UI that needs to know where proposals live for an agent. */
export function skillProposalsDir(agent_id: string): string | null {
  return resolveProposalsDir(agent_id);
}
