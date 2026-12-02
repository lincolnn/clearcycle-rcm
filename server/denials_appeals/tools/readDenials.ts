import { importedDenials } from "../../denials_appeals/cases/appeal.ts";
import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
// Single source of truth: the medical_biller fixture. When this becomes
// a real sample clearinghouse remittance call, swap the path or replace with an
// HTTP fetch — the rest of this agent stays unchanged.
const FIXTURE_PATH = join(
  __dirname,
  "..",
  "..",
  "medical_biller",
  "fixtures",
  "denials.json"
);

export const definition: Tool = {
  name: "read_denials",
  description:
    "Read the denied-claims queue. Returns one row per denial with id, claim_id, patient_ref, payer, denied_at, amount_usd, reason_code (CO-50, CO-197, CO-16, CO-45, etc.), reason_text, appeal_deadline, clinical_summary, appealable (boolean), and notes. Today this is a local fixture; swap for sample clearinghouse remittance data when available.",
  input_schema: {
    type: "object" as const,
    properties: {},
  },
};

export async function handler() {
  try {
    const raw = readFileSync(FIXTURE_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    const imported = importedDenials();
    const ids = new Set(imported.map(n => n.id));
    const denials = [...parsed.denials.filter((n: {id:string}) => !ids.has(n.id)), ...imported];
    return {
      source: imported.length ? "fixture and imported notices" : "fixture",
      as_of: parsed.as_of,
      row_count: denials.length,
      denials,
    };
  } catch (err) {
    return { error: `Failed to read denials: ${(err as Error).message}` };
  }
}
