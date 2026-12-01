/**
 * User profile — bounded curated memory for the Founder.
 *
 * Adapted from the cc-self-improve / Hermes pattern. A single text
 * file with hard char limit. Stores durable user-facing facts:
 * preferences, communication style, identity, workflow habits.
 *
 * Distinct from the existing per-entry MemoryEntry pool:
 *   - Pool: structured entries (decisions, threads, facts) about the
 *     world and ongoing work.
 *   - Profile: short list of facts about the user themselves.
 *
 * Storage: server/shared/memory/USER.md (gitignored — runtime state).
 *
 * Budget pressure: add() FAILS when over the cap and returns
 * current_entries so the caller (the agent) can decide what to merge
 * or remove. This forces the agent to confront the budget instead of
 * silently truncating.
 *
 * Substring-based replace/remove: agents don't track entry IDs.
 * Operations match against unique substrings in entry text. Ambiguous
 * matches return a list so the agent can pick a more specific one.
 */
import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
} from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const USER_PROFILE_PATH = join(__dirname, "USER.md");

/** Hard char limit on the entries (separators excluded). */
export const USER_PROFILE_LIMIT = 1500;

const HEADER_MARKER = "<!-- managed by userProfile.ts -->";
const SEPARATOR = "§";

export interface ProfileResult {
  success: boolean;
  message?: string;
  error?: string;
  entries?: string[];
  current_entries?: string[];
  matching_entries?: string[];
  used?: number;
  limit?: number;
  percent?: number;
  removed?: string;
  replaced?: string;
}

function ensureDir() {
  const dir = dirname(USER_PROFILE_PATH);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

function entriesChars(entries: string[]): number {
  return entries.reduce((sum, e) => sum + e.length, 0);
}

function readEntries(): string[] {
  if (!existsSync(USER_PROFILE_PATH)) return [];
  const text = readFileSync(USER_PROFILE_PATH, "utf-8");
  // Strip the managed header.
  let body = text;
  const markerIdx = text.indexOf(HEADER_MARKER);
  if (markerIdx >= 0) {
    // Skip the marker line + the title line + a blank line.
    const after = text.slice(markerIdx);
    const lines = after.split("\n");
    // lines[0] is the marker, lines[1] is the "# USER PROFILE..." title,
    // lines[2] is blank. Real body starts at lines[3].
    body = lines.slice(3).join("\n");
  }
  return body
    .split(`\n${SEPARATOR}\n`)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

function writeEntries(entries: string[]): void {
  ensureDir();
  const used = entriesChars(entries);
  const pct = Math.round((used / USER_PROFILE_LIMIT) * 100);
  const header =
    `${HEADER_MARKER}\n` +
    `# USER PROFILE [${pct}% — ${used.toLocaleString()}/${USER_PROFILE_LIMIT.toLocaleString()} chars]\n` +
    `\n`;
  const body = entries.length > 0 ? entries.join(`\n${SEPARATOR}\n`) + "\n" : "";
  writeFileSync(USER_PROFILE_PATH, header + body);
}

export function viewUserProfile(): ProfileResult {
  const entries = readEntries();
  const used = entriesChars(entries);
  return {
    success: true,
    entries,
    used,
    limit: USER_PROFILE_LIMIT,
    percent: Math.round((used / USER_PROFILE_LIMIT) * 100),
  };
}

export function addUserFact(content: string): ProfileResult {
  const trimmed = content.trim();
  if (!trimmed) return { success: false, error: "Empty content rejected." };
  const entries = readEntries();
  if (entries.includes(trimmed)) {
    return {
      success: true,
      message: "Duplicate entry — no change.",
      used: entriesChars(entries),
      limit: USER_PROFILE_LIMIT,
    };
  }
  const newTotal = entriesChars(entries) + trimmed.length;
  if (newTotal > USER_PROFILE_LIMIT) {
    return {
      success: false,
      error:
        `User profile at ${entriesChars(entries)}/${USER_PROFILE_LIMIT} chars. ` +
        `Adding this entry (${trimmed.length} chars) would exceed the limit. ` +
        `Use replace_user_fact to merge with an existing entry, or remove_user_fact ` +
        `to drop something stale, then retry.`,
      current_entries: entries,
      used: entriesChars(entries),
      limit: USER_PROFILE_LIMIT,
    };
  }
  entries.push(trimmed);
  writeEntries(entries);
  return {
    success: true,
    message: "Added.",
    used: entriesChars(entries),
    limit: USER_PROFILE_LIMIT,
    percent: Math.round((entriesChars(entries) / USER_PROFILE_LIMIT) * 100),
  };
}

export function replaceUserFact(
  oldSubstring: string,
  newContent: string
): ProfileResult {
  const entries = readEntries();
  const matches = entries
    .map((e, i) => ({ e, i }))
    .filter(({ e }) => e.includes(oldSubstring));
  if (matches.length === 0) {
    return {
      success: false,
      error: `No entry contains substring: "${oldSubstring}"`,
      current_entries: entries,
    };
  }
  if (matches.length > 1) {
    return {
      success: false,
      error: `${matches.length} entries match "${oldSubstring}". Use a more specific substring.`,
      matching_entries: matches.map((m) => m.e),
    };
  }
  const trimmed = newContent.trim();
  if (!trimmed) {
    return {
      success: false,
      error: "Empty replacement rejected. Use remove_user_fact to delete.",
    };
  }
  const idx = matches[0].i;
  const delta = trimmed.length - entries[idx].length;
  const newTotal = entriesChars(entries) + delta;
  if (newTotal > USER_PROFILE_LIMIT) {
    return {
      success: false,
      error:
        `Replacement would push profile to ${newTotal}/${USER_PROFILE_LIMIT} chars. ` +
        `Shorten the replacement or remove other entries first.`,
      current_entries: entries,
    };
  }
  const replaced = entries[idx];
  entries[idx] = trimmed;
  writeEntries(entries);
  return {
    success: true,
    message: "Replaced.",
    replaced,
    used: entriesChars(entries),
    limit: USER_PROFILE_LIMIT,
    percent: Math.round((entriesChars(entries) / USER_PROFILE_LIMIT) * 100),
  };
}

export function removeUserFact(oldSubstring: string): ProfileResult {
  const entries = readEntries();
  const matches = entries
    .map((e, i) => ({ e, i }))
    .filter(({ e }) => e.includes(oldSubstring));
  if (matches.length === 0) {
    return {
      success: false,
      error: `No entry contains substring: "${oldSubstring}"`,
      current_entries: entries,
    };
  }
  if (matches.length > 1) {
    return {
      success: false,
      error: `${matches.length} entries match "${oldSubstring}". Use a more specific substring.`,
      matching_entries: matches.map((m) => m.e),
    };
  }
  const idx = matches[0].i;
  const removed = entries.splice(idx, 1)[0];
  writeEntries(entries);
  return {
    success: true,
    message: "Removed.",
    removed,
    used: entriesChars(entries),
    limit: USER_PROFILE_LIMIT,
    percent: Math.round((entriesChars(entries) / USER_PROFILE_LIMIT) * 100),
  };
}

/**
 * Render the profile as a system-prompt block. Returns undefined when
 * the profile is empty so callers can omit the block. Format mirrors
 * the cc-self-improve header so the budget-pressure signal is visible
 * to the agent.
 */
export function renderUserProfileBlock(): string | undefined {
  const entries = readEntries();
  if (entries.length === 0) return undefined;
  const used = entriesChars(entries);
  const pct = Math.round((used / USER_PROFILE_LIMIT) * 100);
  const header = `## User Profile [${pct}% — ${used}/${USER_PROFILE_LIMIT} chars]
Durable facts about the Founder you've learned across sessions. Use these
to maintain continuity. When you learn something new and durable about
the Founder, save it via the user-profile tools — proactively, no need
to ask permission.`;
  return `${header}\n\n${entries.map((e) => `- ${e}`).join("\n")}`;
}

/** For tests / inspection. */
export function userProfilePath(): string {
  return USER_PROFILE_PATH;
}
