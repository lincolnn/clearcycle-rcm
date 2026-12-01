import { writeFileSync, mkdirSync, existsSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { invalidateCache } from "./index.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const CANON_ROOT = __dirname;

/**
 * Write a canon file. `id` is the path relative to canon root, without
 * extension (e.g. "mission", "people/internal").
 *
 * `raw` must already include the YAML frontmatter. Callers (API layer)
 * are responsible for enforcing any edit policy — this is a raw write.
 */
export function writeCanonFile(id: string, raw: string): void {
  // Prevent path traversal.
  if (id.includes("..") || id.startsWith("/") || id.startsWith("\\")) {
    throw new Error("Invalid canon id");
  }
  const target = join(CANON_ROOT, `${id}.md`);
  if (!target.startsWith(CANON_ROOT)) {
    throw new Error("Path escapes canon root");
  }
  const parent = dirname(target);
  if (!existsSync(parent)) {
    mkdirSync(parent, { recursive: true });
  }
  writeFileSync(target, raw);
  invalidateCache();
}
