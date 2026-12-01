import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import { loadRemittances, type EnrichedLine } from "./readRemittances.ts";

const round = (n: number) => Math.round(n * 100) / 100;

export const definition: Tool = {
  name: "revenue_summary",
  description:
    "Revenue-intelligence rollup over all remittance lines. Returns totals (billed, contracted, paid), total dollars left on the table to underpayments, the underpayment rate, and a per-payer breakdown ranked by underpaid dollars — so you can see which payers are systematically short-paying. Use this to brief the Founder/biller on revenue at risk before triaging individual lines with read_remittances.",
  input_schema: {
    type: "object" as const,
    properties: {},
  },
};

interface PayerStat {
  payer: string;
  lines: number;
  underpaid_lines: number;
  contracted_usd: number;
  paid_usd: number;
  underpaid_usd: number;
  underpaid_pct_of_contracted: number;
}

export async function handler() {
  try {
    const { as_of, lines } = loadRemittances();

    const total_billed = round(lines.reduce((s, l) => s + l.billed_amount, 0));
    const total_contracted = round(
      lines.reduce((s, l) => s + l.contracted_amount, 0)
    );
    const total_paid = round(lines.reduce((s, l) => s + l.paid_amount, 0));
    const total_underpaid = round(
      lines.reduce((s, l) => s + l.underpaid_amount, 0)
    );
    const underpaid_lines = lines.filter((l) => l.is_underpaid).length;

    // Per-payer breakdown.
    const byPayer = new Map<string, EnrichedLine[]>();
    for (const l of lines) {
      const arr = byPayer.get(l.payer) ?? [];
      arr.push(l);
      byPayer.set(l.payer, arr);
    }
    const payers: PayerStat[] = [...byPayer.entries()]
      .map(([payer, arr]) => {
        const contracted = arr.reduce((s, l) => s + l.contracted_amount, 0);
        const paid = arr.reduce((s, l) => s + l.paid_amount, 0);
        const underpaid = arr.reduce((s, l) => s + l.underpaid_amount, 0);
        return {
          payer,
          lines: arr.length,
          underpaid_lines: arr.filter((l) => l.is_underpaid).length,
          contracted_usd: round(contracted),
          paid_usd: round(paid),
          underpaid_usd: round(underpaid),
          underpaid_pct_of_contracted:
            contracted > 0 ? round(underpaid / contracted) : 0,
        };
      })
      .sort((a, b) => b.underpaid_usd - a.underpaid_usd);

    return {
      as_of,
      totals: {
        lines: lines.length,
        underpaid_lines,
        underpaid_rate:
          lines.length > 0 ? round(underpaid_lines / lines.length) : 0,
        billed_usd: total_billed,
        contracted_usd: total_contracted,
        paid_usd: total_paid,
        underpaid_usd: total_underpaid,
        // Of what the contracts entitle us to, the fraction not yet collected.
        collection_gap_pct:
          total_contracted > 0 ? round(total_underpaid / total_contracted) : 0,
      },
      by_payer: payers,
      note:
        "underpaid_usd is recoverable revenue: dollars the payer contractually owes but did not remit. Prioritize disputes by payer underpaid_usd, then by per-line underpaid_amount.",
    };
  } catch (err) {
    return { error: `Failed to build revenue summary: ${(err as Error).message}` };
  }
}
