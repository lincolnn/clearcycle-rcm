/**
 * Single entry point for assembling an agent's per-turn context.
 *
 * v2: relevance-filtered. Canon files in the always-include skeleton
 * are always loaded (orientation that the agent needs regardless of
 * the question). Other canon files are scored against the query and
 * capped at canonTopK. Memory is scored and capped at memoryTopK; if
 * no entry matches the query lexically, falls back to the N most
 * recent entries so the agent doesn't lose continuity on small-talk
 * turns.
 *
 * Skills are matched by the agent's own matcher and pass through
 * untouched — that path is already keyword-filtered upstream.
 */
import {
  loadAll as loadAllMemory,
  visibleTo,
  renderMemoryBlock,
} from "../memory/index.ts";
import { recordRetrieval } from "../memory/retrievals.ts";
import { renderUserProfileBlock } from "../memory/userProfile.ts";
import { filesForAgent, renderCanonBlock } from "../../canon/index.ts";
import { rankDocsAsync } from "../relevance.ts";

export interface SkillLike {
  id: string;
  name: string;
  instruction: string;
  example_q: string;
  example_a: string;
}

export interface BuildAgentContextInput {
  agent_id: string;
  /** The user's message (or delegated question) for this turn. */
  query: string;
  /** The agent's own skill matcher, passed in to avoid coupling. */
  matchSkills: (q: string) => SkillLike[];
  /**
   * When true, build a "Your Memory" block scoped to this agent.
   * Defaults to false so agents that didn't have memory before keep
   * their current behavior until callers opt them in.
   */
  includeMemory?: boolean;
  /**
   * Max canon files to include *beyond* the always-include skeleton.
   * Default 3. Tune per agent if needed.
   */
  canonTopK?: number;
  /**
   * Max memory entries to include when relevance matches. Default 10.
   */
  memoryTopK?: number;
  /**
   * Fallback number of most-recent memory entries to include when the
   * query matches nothing lexically. Default 5 (matches v1 behavior).
   */
  memoryRecencyFallback?: number;
  /**
   * Optional hard cap on the rendered memory block in tokens. When
   * set, entries are dropped from the tail until the block fits and
   * an "elided" footer is appended. Use this to bound prompt growth
   * as the memory pool scales.
   */
  memoryMaxTokens?: number;
}

export interface AgentContext {
  skillsBlock: string | undefined;
  memoryBlock: string | undefined;
  canonBlock: string | undefined;
  /** Bounded user-profile block (~1500 chars). Always included when non-empty. */
  userProfileBlock: string | undefined;
  /** Ids of the skills that matched — used for telemetry. */
  skillIdsUsed: string[];
  /**
   * Diagnostics for telemetry / debugging. Lets us measure how much
   * the relevance filter is shrinking context.
   */
  contextStats: {
    canonFilesTotal: number;
    canonFilesIncluded: number;
    memoryEntriesTotal: number;
    memoryEntriesIncluded: number;
    memorySource: "relevance" | "recency-fallback" | "none";
  };
}

/**
 * Canon files the agent always needs regardless of what the user
 * asked. Mission + time + glossary + compliance + the agent's own
 * persona doc. Anything else (strategy, people docs, future canon)
 * goes through the relevance filter.
 */
function alwaysIncludeCanonIds(agent_id: string): Set<string> {
  return new Set([
    "mission",
    "time-context",
    "glossary",
    "compliance",
    // Procedural guidance every agent should consider regardless of
    // the query. Skill authoring is a meta-rule about HOW the agent
    // grows, not a domain answer.
    "policies/skill-authoring",
    `agents/${agent_id}`,
  ]);
}

const DEFAULT_CANON_TOP_K = 3;
const DEFAULT_MEMORY_TOP_K = 10;
const DEFAULT_MEMORY_RECENCY_FALLBACK = 5;

function formatSkillsBlock(matched: SkillLike[]): string | undefined {
  if (matched.length === 0) return undefined;
  const sections = matched.map(
    (s) =>
      `### ${s.name}\n${s.instruction}\n\nExample:\nQ: ${s.example_q}\nA: ${s.example_a}`
  );
  return `## Relevant Skills\nUse the following learned patterns when forming your response.\n\n${sections.join("\n\n")}`;
}

export async function buildAgentContext(
  input: BuildAgentContextInput
): Promise<AgentContext> {
  const canonTopK = input.canonTopK ?? DEFAULT_CANON_TOP_K;
  const memoryTopK = input.memoryTopK ?? DEFAULT_MEMORY_TOP_K;
  const memoryFallback =
    input.memoryRecencyFallback ?? DEFAULT_MEMORY_RECENCY_FALLBACK;

  // --- Skills ---
  const matched = input.matchSkills(input.query);
  const skillIdsUsed = matched.map((s) => s.id);
  const skillsBlock = formatSkillsBlock(matched);

  // --- Canon (always-include + top-K relevance) ---
  const allCanon = filesForAgent(input.agent_id);
  const alwaysIds = alwaysIncludeCanonIds(input.agent_id);
  const alwaysIncluded = allCanon.filter((f) => alwaysIds.has(f.id));
  const candidates = allCanon.filter((f) => !alwaysIds.has(f.id));
  const ranked = await rankDocsAsync(input.query, candidates);
  const filteredCanon = ranked.slice(0, canonTopK).map((r) => r.doc);
  const canonFiles = [...alwaysIncluded, ...filteredCanon];
  const canonBlock = renderCanonBlock(canonFiles, input.agent_id);

  // --- Memory (relevance with recency fallback) ---
  let memoryBlock: string | undefined;
  let memoryEntriesTotal = 0;
  let memoryEntriesIncluded = 0;
  let memorySource: AgentContext["contextStats"]["memorySource"] = "none";

  if (input.includeMemory) {
    const visible = visibleTo(input.agent_id, loadAllMemory());
    memoryEntriesTotal = visible.length;
    if (visible.length > 0) {
      const rankedMem = await rankDocsAsync(input.query, visible);
      if (rankedMem.length > 0) {
        const picked = rankedMem.slice(0, memoryTopK).map((r) => r.doc);
        memoryBlock = renderMemoryBlock(
          picked,
          `top ${picked.length} by relevance`,
          input.memoryMaxTokens
        );
        memoryEntriesIncluded = picked.length;
        memorySource = "relevance";
        recordRetrieval({
          agent_id: input.agent_id,
          entries: picked,
          source: "relevance",
        });
      } else {
        // Nothing matched lexically — preserve continuity with the N
        // most recent entries (loadAll already sorts desc by updated_at).
        const recent = visible.slice(0, memoryFallback);
        memoryBlock = renderMemoryBlock(recent, undefined, input.memoryMaxTokens);
        memoryEntriesIncluded = recent.length;
        memorySource = "recency-fallback";
        recordRetrieval({
          agent_id: input.agent_id,
          entries: recent,
          source: "recency-fallback",
        });
      }
    }
  }

  // --- User profile (always included when non-empty) ---
  const userProfileBlock = renderUserProfileBlock();

  return {
    skillsBlock,
    memoryBlock,
    canonBlock,
    userProfileBlock,
    skillIdsUsed,
    contextStats: {
      canonFilesTotal: allCanon.length,
      canonFilesIncluded: canonFiles.length,
      memoryEntriesTotal,
      memoryEntriesIncluded,
      memorySource,
    },
  };
}
