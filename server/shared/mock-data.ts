// Invented October snapshot for Paper Lantern Sample Therapy.
// The two sample plans each processed twenty claims during the period.
const plans = [
  { payer: "Juniper Sample Plan", denial_rate_pct: 10, count: 2, value: 215 },
  { payer: "Kite Sample Plan", denial_rate_pct: 10, count: 2, value: 115 },
];

export function getDenialMetrics(month?: string, payer?: string) {
  const trend = [{ month: "2026-10", denial_rate_pct: 10, count: 4 }];
  const base = {
    denial_rate_pct: 10,
    denial_count: 4,
    denied_value: 330,
    by_payer: plans,
    by_reason_code: [
      { code: "CO-50", reason: "Progress documentation", count: 1, pct: 25 },
      { code: "CO-197", reason: "Authorization mismatch", count: 1, pct: 25 },
      { code: "CO-16", reason: "Missing provider field", count: 1, pct: 25 },
      { code: "CO-45", reason: "Above sample allowance", count: 1, pct: 25 },
    ],
    trend,
  };
  if (payer) {
    return plans.find((p) => p.payer.toLowerCase() === payer.toLowerCase())
      ?? { error: `No denial data for "${payer}"` };
  }
  if (month) {
    const found = trend.find((t) => t.month === month);
    return found ? { ...base, ...found } : { error: `No denial data for ${month}` };
  }
  return base;
}

export function getReimbursementRates(payer?: string) {
  const rates = [
    { payer: "Juniper Sample Plan", allowance: 100 },
    { payer: "Kite Sample Plan", allowance: 65 },
  ].map((plan) => ({
    payer: plan.payer,
    payer_type: "fictional",
    cpt_codes: [{ code: "97530", description: "Sample therapeutic activity", rate: plan.allowance }],
    avg_days_to_payment: 20,
    denial_rate_pct: 10,
    prior_auth_required: true,
  }));
  if (!payer) return rates;
  const matches = rates.filter((r) => r.payer.toLowerCase() === payer.toLowerCase());
  return matches.length ? matches : { error: `No sample reimbursement rates for "${payer}"` };
}
