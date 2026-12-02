import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const FIXTURE_PATH = join(__dirname, "..", "fixtures", "remittances.json");

// Tolerance below which a contracted-vs-paid gap is treated as rounding,
// not a real underpayment.
const UNDERPAY_TOLERANCE_CENTS = 100;

export interface RemittanceLine {
  id: string;
  claim_id: string;
  patient_ref: string;
  payer: string;
  cpt: string;
  description?: string;
  service_date: string;
  remit_date: string;
  billed_amount: number;
  contracted_amount: number;
  paid_amount: number;
  status: string;
}

export interface EnrichedLine extends RemittanceLine {
  /** contracted_amount - paid_amount, floored at 0. */
  underpaid_amount: number;
  /** underpaid_amount / contracted_amount, 0..1. */
  underpaid_pct: number;
  is_underpaid: boolean;
}

export function enrich(line: RemittanceLine): EnrichedLine {
  const gapCents = Math.round(line.contracted_amount * 100) - Math.round(line.paid_amount * 100);
  const underpaid_amount = gapCents > UNDERPAY_TOLERANCE_CENTS ? gapCents / 100 : 0;
  const underpaid_pct =
    line.contracted_amount > 0
      ? Math.round((underpaid_amount / line.contracted_amount) * 1000) / 1000
      : 0;
  return {
    ...line,
    underpaid_amount,
    underpaid_pct,
    is_underpaid: underpaid_amount > 0,
  };
}

export function loadRemittances(): { as_of: string; lines: EnrichedLine[] } {
  const raw = readFileSync(FIXTURE_PATH, "utf-8");
  const parsed = JSON.parse(raw) as {
    as_of: string;
    remittances: RemittanceLine[];
  };
  return { as_of: parsed.as_of, lines: parsed.remittances.map(enrich) };
}

export const definition: Tool = {
  name: "read_remittances",
  description:
    "Read payer remittance lines (the data behind underpayment tracking). Each line carries billed_amount, contracted_amount (the payer's allowed amount per contract), and paid_amount (what they actually remitted). The tool computes underpaid_amount (contracted - paid, beyond a $1 tolerance) and underpaid_pct per line. Filter with `underpaid_only:true` to see only short-paid lines, `payer` to scope to one payer, and `min_underpaid` to threshold by dollar gap. Today this reads a local fixture; swap for a clearinghouse/835 ERA feed when available.",
  input_schema: {
    type: "object" as const,
    properties: {
      underpaid_only: {
        type: "boolean",
        description: "If true, return only lines where the payer paid less than the contracted amount.",
      },
      payer: {
        type: "string",
        description: "Optional payer name filter (case-insensitive substring, e.g. 'United').",
      },
      min_underpaid: {
        type: "number",
        description: "Only return lines with underpaid_amount >= this dollar value.",
      },
      limit: {
        type: "number",
        description: "Max rows to return (default 50, hard cap 200).",
      },
    },
  },
};

export async function handler(input: Record<string, unknown>) {
  try {
    const { as_of, lines } = loadRemittances();
    let out = lines;

    if (input.underpaid_only === true) out = out.filter((l) => l.is_underpaid);
    if (typeof input.payer === "string" && input.payer.trim()) {
      const needle = input.payer.toLowerCase();
      out = out.filter((l) => l.payer.toLowerCase().includes(needle));
    }
    if (typeof input.min_underpaid === "number") {
      out = out.filter((l) => l.underpaid_amount >= (input.min_underpaid as number));
    }
    // Most underpaid first — surfaces the highest-recovery lines.
    out.sort((a, b) => b.underpaid_amount - a.underpaid_amount);

    const limit = Math.min(Number(input.limit) || 50, 200);
    return {
      source: "fixture",
      as_of,
      row_count: out.length,
      total_underpaid_usd:
        Math.round(out.reduce((s, l) => s + l.underpaid_amount, 0) * 100) / 100,
      lines: out.slice(0, limit),
    };
  } catch (err) {
    return { error: `Failed to read remittances: ${(err as Error).message}` };
  }
}
