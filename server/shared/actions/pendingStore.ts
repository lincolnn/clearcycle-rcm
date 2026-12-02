/**
 * Durable store for pending Action Center items.
 *
 * Pending actions used to live only in memory, so a server restart (or a
 * deploy) silently dropped every draft waiting for review. That is fine
 * when a human is watching the chat that produced the draft; it is not
 * fine for unattended (scheduled) runs, whose drafts may sit for hours
 * before anyone opens the Action Center.
 *
 * The store is one JSON file, rewritten atomically on every change. It
 * can contain PHI (draft letters), so it is written owner-only and the
 * directory is gitignored.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import type { Action } from "./confirmationGate.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Read at call time so tests can point it at a temp directory. */
export function actionStateDir(): string {
  return process.env.ACTION_STATE_DIR || join(__dirname, "state");
}

function pendingPath(): string {
  return join(actionStateDir(), "pending.json");
}

export function savePendingActions(actions: Action[]): void {
  const dir = actionStateDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `pending.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(actions, null, 2), { mode: 0o600 });
  renameSync(tmp, pendingPath());
}

export function loadPendingActions(): Action[] {
  const path = pendingPath();
  if (!existsSync(path)) return [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (a): a is Action =>
        !!a &&
        typeof a === "object" &&
        typeof (a as Action).action_id === "string" &&
        typeof (a as Action).action_type === "string" &&
        typeof (a as Action).expires_at === "string"
    );
  } catch {
    // A corrupt file must not stop the server from booting.
    return [];
  }
}
