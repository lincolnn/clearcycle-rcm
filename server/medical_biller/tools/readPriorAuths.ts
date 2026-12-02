import { clinic } from "../../clinic/scheduling.ts";
import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const FIXTURE_PATH = join(__dirname, "..", "fixtures", "prior-auths.json");

export const definition: Tool = {
  name: "read_prior_auths",
  description:
    "Read the prior-authorization queue. Returns one row per pending, approved, pended, or denied prior auth with id, patient_ref, payer, submitted_at, status, days_outstanding, required_docs, docs_on_file, and notes. Today this is a local fixture; swap for sample clearinghouse/clearinghouse API when available.",
  input_schema: {
    type: "object" as const,
    properties: {},
  },
};

export async function handler(_input: Record<string, unknown>) {
  try {
    const raw = readFileSync(FIXTURE_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    return {
      source: "fixture",
      as_of: parsed.as_of,
      row_count: parsed.prior_auths.length,
      prior_auths: parsed.prior_auths,
      scheduled_visits: clinic().authorizationQueue(),
    };
  } catch (err) {
    return { error: `Failed to read prior auths: ${(err as Error).message}` };
  }
}
