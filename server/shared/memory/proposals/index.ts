/**
 * Memory consolidation proposal store.
 *
 * The consolidate job produces two flavors of proposals:
 *
 *   - "merge":   two near-duplicate entries → one canonical entry,
 *                originals archived. Founder approves.
 *   - "promote": one stable, recurring entry → a skill in the right
 *                agent's library, source entry archived. Founder
 *                approves. Triggered when an entry has been merged
 *                multiple times (recurring pattern) or shows
 *                imperative framing ("always X when Y").
 *
 * Same shape as canon/proposals/ and shared/skills/proposals/ —
 * pending → approved/rejected, founder-gated, archive on approval.
 */
import { isFileId } from "../../fileId.ts";
import {
  readFileSync,
  readdirSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  unlinkSync,
} from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import {
  loadAll as loadAllMemory,
  writeEntry,
  entriesDir,
  type MemoryEntry,
} from "../index.ts";
import { getAgent } from "../../delegation/registry.ts";
import type { SkillShape } from "../../skills/proposals/index.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROPOSALS_DIR = __dirname;

export type MemoryProposalStatus = "pending" | "approved" | "rejected";
export type MemoryProposalKind = "merge" | "promote" | "thread_summary";

export interface MemoryProposal {
  id: string;
  kind: MemoryProposalKind;
  /**
   * Ids of the entries this proposal touches.
   *   merge:   the originals to be merged (≥2)
   *   promote: the single source entry to be promoted (1)
   */
  target_entry_ids: string[];
  /**
   * For "merge": the new merged entry to write. Omitted for "promote".
   */
  proposed_entry?: Omit<MemoryEntry, "id" | "created_at" | "updated_at">;
  /**
   * For "promote": the skill draft to land in target_agent's library.
   * Omitted for "merge".
   */
  proposed_skill?: SkillShape;
  /**
   * For "promote": which agent's library receives the skill. Required
   * for promote, ignored for merge.
   */
  target_agent?: string;
  /** Why this consolidation was generated. */
  rationale: string;
  evidence: {
    similarity?: number;
    /** For promote: how many times the entry's lineage has been merged. */
    merge_count?: number;
    /** For promote: how many times the entry has been retrieved into agent context. */
    retrievals_total?: number;
    /** For promote: which trigger fired. */
    trigger?: "recurring" | "imperative" | "frequent_use";
    notes?: string;
  };
  status: MemoryProposalStatus;
  created_at: string;
  resolved_at?: string;
  resolution_note?: string;
  /**
   * For "thread_summary": the conversation this entry was extracted
   * from. Lets us trace provenance ("why is this in memory?") and
   * lets the scan detect which conversations have already been
   * summarized.
   */
  source_conversation_id?: string;
}

function ensureDir() {
  if (!existsSync(PROPOSALS_DIR)) mkdirSync(PROPOSALS_DIR, { recursive: true });
}

function generateId(target_ids: string[]): string {
  const ts = Date.now().toString(36);
  const slug = target_ids.slice(0, 2).join("-").replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 40);
  return `memprop-${slug}-${ts}`;
}

function proposalPath(id: string): string {
  return join(PROPOSALS_DIR, `${id}.json`);
}

/** True if there's already a pending proposal touching any of these ids. */
export function hasOverlappingPending(target_entry_ids: string[]): boolean {
  ensureDir();
  let files: string[];
  try {
    files = readdirSync(PROPOSALS_DIR).filter((f) => f.endsWith(".json"));
  } catch {
    return false;
  }
  const targetSet = new Set(target_entry_ids);
  for (const f of files) {
    try {
      const p = JSON.parse(
        readFileSync(join(PROPOSALS_DIR, f), "utf-8")
      ) as MemoryProposal;
      if (p.status !== "pending") continue;
      for (const id of p.target_entry_ids) {
        if (targetSet.has(id)) return true;
      }
    } catch {
      // skip malformed
    }
  }
  return false;
}

export function createMemoryProposal(input: {
  kind: MemoryProposalKind;
  target_entry_ids: string[];
  proposed_entry?: MemoryProposal["proposed_entry"];
  proposed_skill?: MemoryProposal["proposed_skill"];
  target_agent?: string;
  rationale: string;
  evidence: MemoryProposal["evidence"];
  source_conversation_id?: string;
}): MemoryProposal | { error: string } {
  ensureDir();

  if (!input.target_entry_ids.every(isFileId) || (input.proposed_skill && !isFileId(input.proposed_skill.id))) {
    return { error: "Invalid entry or skill id" };
  }

  if (input.kind === "merge") {
    if (input.target_entry_ids.length < 2) {
      return { error: "merge proposals require at least 2 target_entry_ids" };
    }
    if (!input.proposed_entry) {
      return { error: "merge proposals require proposed_entry" };
    }
  } else if (input.kind === "promote") {
    if (input.target_entry_ids.length !== 1) {
      return { error: "promote proposals require exactly 1 target_entry_id" };
    }
    if (!input.proposed_skill) {
      return { error: "promote proposals require proposed_skill" };
    }
    if (!input.target_agent) {
      return { error: "promote proposals require target_agent" };
    }
    if (!getAgent(input.target_agent)) {
      return { error: `unknown target_agent: ${input.target_agent}` };
    }
  } else if (input.kind === "thread_summary") {
    if (input.target_entry_ids.length !== 0) {
      return {
        error: "thread_summary proposals reference a conversation, not existing entries",
      };
    }
    if (!input.proposed_entry) {
      return { error: "thread_summary proposals require proposed_entry" };
    }
    if (!input.source_conversation_id) {
      return { error: "thread_summary proposals require source_conversation_id" };
    }
  }

  if (hasOverlappingPending(input.target_entry_ids)) {
    return {
      error: `a pending proposal already references one of these entry ids — resolve it first`,
    };
  }

  // Verify all target entries actually exist in the live pool.
  // thread_summary has no targets, so this loop is a no-op for that kind.
  const allEntries = loadAllMemory();
  const liveIds = new Set(allEntries.map((e) => e.id));
  for (const id of input.target_entry_ids) {
    if (!liveIds.has(id)) {
      return { error: `target entry not found in pool: ${id}` };
    }
  }

  // For thread_summary, derive a stable id slug from the source convo
  // so debugging the proposals dir is easier.
  const idSlug =
    input.kind === "thread_summary" && input.source_conversation_id
      ? [`from-${input.source_conversation_id}`]
      : input.target_entry_ids;
  const id = generateId(idSlug);
  const proposal: MemoryProposal = {
    id,
    kind: input.kind,
    target_entry_ids: input.target_entry_ids,
    proposed_entry: input.proposed_entry,
    proposed_skill: input.proposed_skill,
    target_agent: input.target_agent,
    rationale: input.rationale,
    evidence: input.evidence,
    status: "pending",
    created_at: new Date().toISOString(),
    source_conversation_id: input.source_conversation_id,
  };

  writeFileSync(proposalPath(id), JSON.stringify(proposal, null, 2));
  return proposal;
}

export function getMemoryProposal(id: string): MemoryProposal | undefined {
  if (!isFileId(id)) return undefined;
  const p = proposalPath(id);
  if (!existsSync(p)) return undefined;
  try {
    return JSON.parse(readFileSync(p, "utf-8")) as MemoryProposal;
  } catch {
    return undefined;
  }
}

export function listMemoryProposals(filter?: {
  status?: MemoryProposalStatus;
  kind?: MemoryProposalKind;
}): MemoryProposal[] {
  ensureDir();
  let files: string[];
  try {
    files = readdirSync(PROPOSALS_DIR).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  const out: MemoryProposal[] = [];
  for (const f of files) {
    try {
      const p = JSON.parse(
        readFileSync(join(PROPOSALS_DIR, f), "utf-8")
      ) as MemoryProposal;
      if (filter?.status && p.status !== filter.status) continue;
      if (filter?.kind && p.kind !== filter.kind) continue;
      out.push(p);
    } catch {
      // skip malformed
    }
  }
  out.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  return out;
}

/**
 * Approve a merge proposal. Writes the new merged entry to the pool,
 * archives the originals (moves them to entries/.archive/), marks
 * the proposal approved.
 */
export function approveMemoryProposal(
  id: string,
  resolution_note?: string
): MemoryProposal | { error: string } {
  const proposal = getMemoryProposal(id);
  if (!proposal) return { error: `Unknown proposal: ${id}` };
  if (proposal.status !== "pending") {
    return { error: `Proposal ${id} is already ${proposal.status}` };
  }

  if (!proposal.target_entry_ids.every(isFileId) || (proposal.proposed_skill && !isFileId(proposal.proposed_skill.id))) {
    return { error: "Invalid entry or skill id" };
  }

  if (proposal.kind === "merge") {
    if (!proposal.proposed_entry) {
      return { error: `merge proposal ${id} missing proposed_entry` };
    }
    // Verify all originals still exist before mutating anything.
    const dir = entriesDir();
    for (const targetId of proposal.target_entry_ids) {
      if (!existsSync(join(dir, `${targetId}.json`))) {
        return {
          error: `original entry no longer exists: ${targetId} — proposal stale, please reject`,
        };
      }
    }

    // Compute merge_count for the surviving entry: max(parents) + 1.
    // Reading from disk before archive so we always see fresh values.
    let parentMergeCountMax = 0;
    for (const targetId of proposal.target_entry_ids) {
      try {
        const raw = readFileSync(join(dir, `${targetId}.json`), "utf-8");
        const parent = JSON.parse(raw) as MemoryEntry;
        const c = parent.merge_count ?? 0;
        if (c > parentMergeCountMax) parentMergeCountMax = c;
      } catch {
        // best effort — if a parent is unreadable, treat its count as 0
      }
    }

    // Write the merged entry.
    writeEntry({
      kind: proposal.proposed_entry.kind,
      title: proposal.proposed_entry.title,
      body: proposal.proposed_entry.body,
      tags: proposal.proposed_entry.tags,
      related_agents: proposal.proposed_entry.related_agents,
      scope: proposal.proposed_entry.scope,
      merge_count: parentMergeCountMax + 1,
    });

    // Archive the originals.
    const archiveDir = join(dir, ".archive");
    if (!existsSync(archiveDir)) mkdirSync(archiveDir, { recursive: true });
    for (const targetId of proposal.target_entry_ids) {
      const src = join(dir, `${targetId}.json`);
      const dst = join(archiveDir, `${targetId}.merged-into-${proposal.id}.json`);
      try {
        const content = readFileSync(src, "utf-8");
        writeFileSync(dst, content);
        unlinkSync(src);
      } catch {
        // best-effort; if one archive fails, others still proceed
      }
    }
  } else if (proposal.kind === "thread_summary") {
    if (!proposal.proposed_entry) {
      return { error: `thread_summary proposal ${id} missing proposed_entry` };
    }
    // Just write the new entry — no merge, no archival of any source.
    // Provenance lives in the proposal record itself via
    // source_conversation_id.
    writeEntry({
      kind: proposal.proposed_entry.kind,
      title: proposal.proposed_entry.title,
      body: proposal.proposed_entry.body,
      tags: proposal.proposed_entry.tags,
      related_agents: proposal.proposed_entry.related_agents,
      scope: proposal.proposed_entry.scope,
    });
  } else if (proposal.kind === "promote") {
    if (!proposal.proposed_skill || !proposal.target_agent) {
      return { error: `promote proposal ${id} missing proposed_skill or target_agent` };
    }
    const sourceId = proposal.target_entry_ids[0];
    const dir = entriesDir();
    if (!existsSync(join(dir, `${sourceId}.json`))) {
      return {
        error: `source entry no longer exists: ${sourceId} — proposal stale, please reject`,
      };
    }

    // Resolve the agent's skill library directory.
    const reg = getAgent(proposal.target_agent);
    if (!reg?.skills_dir) {
      return { error: `agent ${proposal.target_agent} has no skills_dir` };
    }
    const libPath = join(reg.skills_dir, `${proposal.proposed_skill.id}.json`);
    if (existsSync(libPath)) {
      return {
        error: `skill ${proposal.proposed_skill.id} already exists in ${proposal.target_agent} library — pick a different id or refine instead`,
      };
    }
    if (!existsSync(reg.skills_dir)) mkdirSync(reg.skills_dir, { recursive: true });

    // Write the promoted skill, stamping refined_from with the source
    // entry id so audit chains stay traceable.
    const skill = {
      ...proposal.proposed_skill,
      created_by: "promoted",
      refined_from: sourceId,
    };
    writeFileSync(libPath, JSON.stringify(skill, null, 2));

    // Archive the source memory entry — it lives on as the skill now.
    const archiveDir = join(dir, ".archive");
    if (!existsSync(archiveDir)) mkdirSync(archiveDir, { recursive: true });
    const src = join(dir, `${sourceId}.json`);
    const dst = join(
      archiveDir,
      `${sourceId}.promoted-to-${proposal.target_agent}-${proposal.proposed_skill.id}.json`
    );
    try {
      const content = readFileSync(src, "utf-8");
      writeFileSync(dst, content);
      unlinkSync(src);
    } catch {
      // skill was already written; the entry just lingers — log via resolution_note
    }
  }

  proposal.status = "approved";
  proposal.resolved_at = new Date().toISOString();
  if (resolution_note) proposal.resolution_note = resolution_note;
  writeFileSync(proposalPath(id), JSON.stringify(proposal, null, 2));
  return proposal;
}

export function rejectMemoryProposal(
  id: string,
  resolution_note?: string
): MemoryProposal | { error: string } {
  const proposal = getMemoryProposal(id);
  if (!proposal) return { error: `Unknown proposal: ${id}` };
  if (proposal.status !== "pending") {
    return { error: `Proposal ${id} is already ${proposal.status}` };
  }
  proposal.status = "rejected";
  proposal.resolved_at = new Date().toISOString();
  if (resolution_note) proposal.resolution_note = resolution_note;
  writeFileSync(proposalPath(id), JSON.stringify(proposal, null, 2));
  return proposal;
}

/**
 * True if at least one proposal (any status) already references the
 * given conversation as its source. Used by the summarize scan to
 * skip conversations that have already been processed — independent
 * of whether the founder has approved or rejected the proposals yet.
 */
export function hasProposalForConversation(conversation_id: string): boolean {
  ensureDir();
  let files: string[];
  try {
    files = readdirSync(PROPOSALS_DIR).filter((f) => f.endsWith(".json"));
  } catch {
    return false;
  }
  for (const f of files) {
    try {
      const p = JSON.parse(
        readFileSync(join(PROPOSALS_DIR, f), "utf-8")
      ) as MemoryProposal;
      if (p.source_conversation_id === conversation_id) return true;
    } catch {
      // skip malformed
    }
  }
  return false;
}

export function memoryProposalsDir(): string {
  return PROPOSALS_DIR;
}
