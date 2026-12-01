import { readFileSync, readdirSync, existsSync, statSync } from "fs";
import { dirname, join, relative } from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const CANON_ROOT = __dirname;

export type Confidentiality = "public" | "internal" | "founder-only";

export interface CanonFrontmatter {
  confidentiality: Confidentiality;
  audience: string[]; // [all] or list of agent ids
  owner: string;
  updated?: string;
}

export interface CanonFile {
  /** Path relative to canon root, no leading slash, no extension. */
  id: string;
  /** Human-readable title derived from first H1 or filename. */
  title: string;
  frontmatter: CanonFrontmatter;
  body: string;
  /** Full markdown including frontmatter. Useful when editing. */
  raw: string;
}

const DEFAULT_FRONTMATTER: CanonFrontmatter = {
  confidentiality: "internal",
  audience: ["all"],
  owner: "founder",
};

// Tiny YAML-ish parser for our limited frontmatter shape. Avoids a
// dependency on gray-matter; supports scalar and [a, b, c] array values.
export function parseFrontmatter(raw: string): {
  meta: CanonFrontmatter;
  body: string;
} {
  if (!raw.startsWith("---")) {
    return { meta: { ...DEFAULT_FRONTMATTER }, body: raw };
  }
  const end = raw.indexOf("\n---", 3);
  if (end < 0) {
    return { meta: { ...DEFAULT_FRONTMATTER }, body: raw };
  }
  const block = raw.slice(3, end).trim();
  const body = raw.slice(end + 4).replace(/^\n/, "");

  const meta: Partial<CanonFrontmatter> = {};
  for (const line of block.split("\n")) {
    const m = /^([a-z_]+):\s*(.*)$/i.exec(line.trim());
    if (!m) continue;
    const [, key, valueRaw] = m;
    const value = valueRaw.trim();
    if (key === "audience") {
      const arr = value
        .replace(/^\[|\]$/g, "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      meta.audience = arr.length ? arr : ["all"];
    } else if (
      key === "confidentiality" &&
      (value === "public" || value === "internal" || value === "founder-only")
    ) {
      meta.confidentiality = value;
    } else if (key === "owner" || key === "updated") {
      (meta as Record<string, string>)[key] = value;
    }
  }

  return { meta: { ...DEFAULT_FRONTMATTER, ...meta } as CanonFrontmatter, body };
}

function firstH1(body: string): string | null {
  const m = /^#\s+(.+)$/m.exec(body);
  return m?.[1]?.trim() ?? null;
}

/** Recursively collect all .md paths under canon root. */
function collectMarkdown(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectMarkdown(full));
    } else if (name.endsWith(".md")) {
      out.push(full);
    }
  }
  return out;
}

// Cache with TTL — mirrors the skills-library pattern.
let cache: CanonFile[] = [];
let lastLoadedAt = 0;
const CACHE_TTL_MS = 60_000;

export function invalidateCache() {
  cache = [];
  lastLoadedAt = 0;
}

/** Absolute filesystem path for a canon file id (e.g. "agents/cfo"). */
export function canonFilePath(id: string): string {
  return join(CANON_ROOT, `${id}.md`);
}

/** Root directory of canon files — exposed for sibling modules. */
export function canonRoot(): string {
  return CANON_ROOT;
}

export function loadAll(): CanonFile[] {
  const now = Date.now();
  if (cache.length > 0 && now - lastLoadedAt < CACHE_TTL_MS) return cache;

  try {
    if (!existsSync(CANON_ROOT)) return cache;
    const paths = collectMarkdown(CANON_ROOT);
    const files: CanonFile[] = [];
    for (const p of paths) {
      try {
        const raw = readFileSync(p, "utf-8");
        const { meta, body } = parseFrontmatter(raw);
        const rel = relative(CANON_ROOT, p).replace(/\.md$/, "");
        // Skip the README — it's documentation for humans, not for agents.
        if (rel === "README") continue;
        files.push({
          id: rel,
          title: firstH1(body) ?? rel,
          frontmatter: meta,
          body,
          raw,
        });
      } catch {
        // skip unreadable files
      }
    }
    cache = files;
    lastLoadedAt = now;
    return files;
  } catch {
    return cache;
  }
}

export function getOne(id: string): CanonFile | undefined {
  return loadAll().find((f) => f.id === id);
}

/**
 * Files an agent is permitted to see. Filters by:
 * - audience matches the agent id or is [all]
 * - (public + internal + founder-only all shown to agents —
 *   confidentiality is about *outputs*, not *inputs*)
 */
export function filesForAgent(agent_id: string): CanonFile[] {
  return loadAll().filter((f) => {
    const a = f.frontmatter.audience;
    return a.includes("all") || a.includes(agent_id);
  });
}

/**
 * Render an arbitrary list of canon files into the standard
 * "## Company Canon" block. Caller picks which files; this just
 * applies the canonical ordering and formatting. Returns undefined
 * when the list is empty so the caller can omit the block entirely.
 */
export function renderCanonBlock(
  files: CanonFile[],
  agent_id: string
): string | undefined {
  if (files.length === 0) return undefined;

  // Order matters: orientation first, then agent-specific. Files not
  // in the predefined order land at the end alphabetically.
  const order = [
    "mission",
    "glossary",
    "time-context",
    "compliance",
    "strategy",
    "people/internal",
    "people/external-key",
    `agents/${agent_id}`,
  ];
  const sorted = [...files].sort((a, b) => {
    const ai = order.indexOf(a.id);
    const bi = order.indexOf(b.id);
    if (ai === -1 && bi === -1) return a.id.localeCompare(b.id);
    if (ai === -1) return 1;
    if (bi === -1) return -1;
    return ai - bi;
  });

  const sections = sorted.map((f) => {
    const tag =
      f.frontmatter.confidentiality === "founder-only"
        ? " [FOUNDER-ONLY — do not include in external drafts]"
        : "";
    return `### ${f.title} (${f.id})${tag}\n${f.body.trim()}`;
  });

  return `## Company Canon\nThis is the current, authoritative context about the practice.\nYou read canon; you never silently write to it. If you think something\nbelongs in canon, propose the edit via the confirmation gate.\n\n${sections.join("\n\n")}`;
}

/**
 * Compose a "## Company Canon" block with every file the agent is
 * permitted to see. Equivalent to v1 behavior; used by the builder's
 * fallback path and by anything else that wants the full block.
 */
export function buildCanonBlock(agent_id: string): string | undefined {
  return renderCanonBlock(filesForAgent(agent_id), agent_id);
}

/**
 * Return distinctive strings from founder-only files that, if they
 * appear in a draft, should flag the action for confidentiality review.
 */
export function founderOnlyFingerprints(): string[] {
  const files = loadAll().filter(
    (f) => f.frontmatter.confidentiality === "founder-only"
  );
  const prints: string[] = [];
  for (const f of files) {
    // Use non-trivial lines (>= 25 chars, alphanumeric majority) as
    // fingerprints. Skip markdown syntax lines.
    for (const line of f.body.split("\n")) {
      const t = line.trim();
      if (t.length < 25) continue;
      if (t.startsWith("#") || t.startsWith(">")) continue;
      if (t.startsWith("-") || t.startsWith("*")) continue;
      if (t.startsWith("*(")) continue; // placeholder lines
      prints.push(t);
    }
  }
  return prints;
}

/**
 * Scan a text blob for founder-only fingerprints. Returns the matching
 * snippets (if any) — used by the action pre-flight.
 */
export function scanForConfidential(text: string): string[] {
  const hay = text.toLowerCase();
  const prints = founderOnlyFingerprints();
  const hits: string[] = [];
  for (const p of prints) {
    if (hay.includes(p.toLowerCase())) hits.push(p);
  }
  return hits;
}
