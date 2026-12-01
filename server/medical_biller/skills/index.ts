import { readFileSync, readdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const LIBRARY_DIR = join(__dirname, "library");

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

let cached: Skill[] = [];
let lastLoaded = 0;
const TTL_MS = 60_000;

export function invalidateCache() {
  cached = [];
  lastLoaded = 0;
}

export function loadSkills(): Skill[] {
  const now = Date.now();
  if (cached.length > 0 && now - lastLoaded < TTL_MS) return cached;
  try {
    const files = readdirSync(LIBRARY_DIR).filter((f) => f.endsWith(".json"));
    const out: Skill[] = [];
    for (const f of files) {
      try {
        const s: Skill = JSON.parse(readFileSync(join(LIBRARY_DIR, f), "utf-8"));
        if (s.status === "active") out.push(s);
      } catch {
        // skip
      }
    }
    cached = out;
    lastLoaded = now;
    return out;
  } catch {
    return cached;
  }
}

export function matchSkills(query: string): Skill[] {
  const skills = loadSkills();
  const tokens = query.toLowerCase().split(/\s+/);
  const matched = skills.filter((skill) =>
    skill.trigger_keywords.some((kw) =>
      tokens.some((t) => t.includes(kw.toLowerCase()) || kw.toLowerCase().includes(t))
    )
  );
  if (matched.length === 0) return [];
  if (matched.length > 4) {
    matched.sort((a, b) => {
      const rA = a.avg_rating ?? -1;
      const rB = b.avg_rating ?? -1;
      if (rA !== rB) return rB - rA;
      return b.uses - a.uses;
    });
    return matched.slice(0, 4);
  }
  return matched;
}
