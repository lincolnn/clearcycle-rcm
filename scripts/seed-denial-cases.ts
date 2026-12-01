/**
 * Seed realistic denial cases so the Cases UI has something to show
 * on first load. Idempotent — checks if a sentinel event ("seeded by
 * scripts/seed-denial-cases.ts" in metadata) is already present and
 * skips if so. Re-run safely after changing the lifecycle below.
 *
 * Usage:
 *   npx tsx scripts/seed-denial-cases.ts
 *   npx tsx scripts/seed-denial-cases.ts --reset   # wipe seed events first
 *
 * Seeds fictional lifecycle events for the bundled sample denial queue.
 */

import { readFileSync, writeFileSync, existsSync, unlinkSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import {
  appendEvent,
  readEvents,
  linkActionToDenial,
  type DenialEvent,
} from "../server/denials_appeals/cases/store.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const CASE_LOG_DIR = join(
  __dirname,
  "..",
  "server",
  "denials_appeals",
  "case_log"
);
const ACTIONS_INDEX = join(CASE_LOG_DIR, "_actions.json");
const SEED_TAG = "scripts/seed-denial-cases.ts";

const reset = process.argv.includes("--reset");

interface SeedEvent {
  ts: string;
  type: DenialEvent["type"];
  summary: string;
  agent_id?: string;
  action_id?: string;
  metadata?: Record<string, unknown>;
}

interface SeedCase {
  denial_id: string;
  payer: string;
  amount_usd: number;
  reason_code: string;
  patient_ref: string;
  appeal_action_id?: string;
  events: SeedEvent[];
}

const COMMON_PATIENT_META = (c: SeedCase) => ({
  payer: c.payer,
  amount_usd: c.amount_usd,
  reason_code: c.reason_code,
  patient_ref: c.patient_ref,
  seeded_by: SEED_TAG,
});

const CASES: SeedCase[] = [
  {
    "denial_id": "DEMO-DEN-01",
    "payer": "Juniper Sample Plan",
    "amount_usd": 145,
    "reason_code": "CO-50",
    "patient_ref": "DEMO-MEMBER-01",
    "appeal_action_id": "act_demo_01",
    "events": [
      {
        "ts": "2026-10-19T12:00:00.000Z",
        "type": "discovered",
        "summary": "Sample denial logged.",
        "agent_id": "denials-appeals"
      },
      {
        "ts": "2026-10-20T12:00:00.000Z",
        "type": "packet_drafted",
        "summary": "Reviewer prepared a sample letter about standing tolerance.",
        "agent_id": "denials-appeals",
        "action_id": "act_demo_01"
      },
      {
        "ts": "2026-10-21T12:00:00.000Z",
        "type": "packet_approved",
        "summary": "Reviewer approved the sample letter.",
        "agent_id": "founder",
        "action_id": "act_demo_01"
      },
      {
        "ts": "2026-10-22T12:00:00.000Z",
        "type": "packet_sent",
        "summary": "Sample submission recorded.",
        "agent_id": "founder",
        "action_id": "act_demo_01"
      },
      {
        "ts": "2026-10-23T12:00:00.000Z",
        "type": "appeal_outcome",
        "summary": "Fictional plan reversed the adjustment.",
        "agent_id": "founder",
        "metadata": {
          "outcome": "won",
          "recovered_usd": 145
        }
      }
    ]
  },
  {
    "denial_id": "DEMO-DEN-02",
    "payer": "Kite Sample Plan",
    "amount_usd": 85,
    "reason_code": "CO-197",
    "patient_ref": "DEMO-MEMBER-02",
    "appeal_action_id": "act_demo_02",
    "events": [
      {
        "ts": "2026-10-19T12:00:00.000Z",
        "type": "discovered",
        "summary": "Authorization mismatch logged.",
        "agent_id": "denials-appeals"
      },
      {
        "ts": "2026-10-20T12:00:00.000Z",
        "type": "packet_drafted",
        "summary": "Sample approval located for reviewer verification.",
        "agent_id": "denials-appeals",
        "action_id": "act_demo_02"
      }
    ]
  },
  {
    "denial_id": "DEMO-DEN-04",
    "payer": "Kite Sample Plan",
    "amount_usd": 30,
    "reason_code": "CO-45",
    "patient_ref": "DEMO-MEMBER-04",
    "events": [
      {
        "ts": "2026-10-19T12:00:00.000Z",
        "type": "discovered",
        "summary": "Contract adjustment logged.",
        "agent_id": "denials-appeals"
      },
      {
        "ts": "2026-10-20T12:00:00.000Z",
        "type": "appeal_outcome",
        "summary": "Reviewer accepted the example allowed fee.",
        "agent_id": "denials-appeals",
        "metadata": {
          "outcome": "withdrawn"
        }
      }
    ]
  }
];

function eventsAlreadySeeded(denial_id: string): boolean {
  const events = readEvents(denial_id);
  return events.some((e) => e.metadata?.seeded_by === SEED_TAG);
}

function removeSeedEvents(denial_id: string): number {
  const path = join(CASE_LOG_DIR, `${denial_id}.jsonl`);
  if (!existsSync(path)) return 0;
  const lines = readFileSync(path, "utf-8").split("\n");
  const kept: string[] = [];
  let removed = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const ev = JSON.parse(line) as DenialEvent;
      if (ev.metadata?.seeded_by === SEED_TAG) {
        removed++;
        continue;
      }
      kept.push(line);
    } catch {
      kept.push(line);
    }
  }
  if (kept.length > 0) {
    writeFileSync(path, kept.join("\n") + "\n", "utf-8");
  } else {
    unlinkSync(path);
  }
  return removed;
}

function pruneActionIndex() {
  if (!existsSync(ACTIONS_INDEX)) return;
  try {
    const idx = JSON.parse(readFileSync(ACTIONS_INDEX, "utf-8")) as Record<
      string,
      { denial_id: string }
    >;
    let changed = false;
    // Drop entries pointing to denials that no longer exist OR that
    // are leftover smoke-test entries.
    for (const [action_id, link] of Object.entries(idx)) {
      const pathExists = existsSync(
        join(CASE_LOG_DIR, `${link.denial_id}.jsonl`)
      );
      if (!pathExists || /smoke|test/i.test(action_id)) {
        delete idx[action_id];
        changed = true;
      }
    }
    if (changed) writeFileSync(ACTIONS_INDEX, JSON.stringify(idx, null, 2), "utf-8");
  } catch {
    // ignore
  }
}

function main() {
  let totalAppended = 0;
  let totalRemoved = 0;

  if (reset) {
    for (const c of CASES) totalRemoved += removeSeedEvents(c.denial_id);
    console.log(`[seed] reset removed ${totalRemoved} previously-seeded events`);
  }

  for (const c of CASES) {
    if (!reset && eventsAlreadySeeded(c.denial_id)) {
      console.log(`[seed] ${c.denial_id} already seeded — skipping`);
      continue;
    }
    for (const ev of c.events) {
      appendEvent({
        ts: ev.ts,
        denial_id: c.denial_id,
        type: ev.type,
        summary: ev.summary,
        agent_id: ev.agent_id,
        action_id: ev.action_id,
        metadata: { ...(ev.metadata ?? {}), ...COMMON_PATIENT_META(c) },
      });
      totalAppended++;
    }
    if (c.appeal_action_id) {
      linkActionToDenial(c.appeal_action_id, c.denial_id, {
        summary: `Appeals packet for ${c.denial_id}`,
        payer: c.payer,
        amount_usd: c.amount_usd,
        reason_code: c.reason_code,
      });
    }
    console.log(
      `[seed] ${c.denial_id} ← ${c.events.length} event(s) (${c.payer}, ${c.reason_code})`
    );
  }

  pruneActionIndex();
  console.log(
    `[seed] done. appended ${totalAppended}, removed ${totalRemoved}.`
  );
}

main();
