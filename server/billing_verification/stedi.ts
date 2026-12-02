import { z } from "zod";

const field = z.string().trim().min(1).max(80);
export const liveSubscriber = z.strictObject({
  payerId: field, memberId: field, firstName: field, lastName: field,
  dateOfBirth: z.iso.date(), serviceDate: z.iso.date(), serviceCode: z.string().regex(/^[A-Z0-9]{1,3}$/),
});

export function stediConfig(env: NodeJS.ProcessEnv = process.env) {
  const key = env.STEDI_ELIGIBILITY_API_KEY?.trim();
  const npi = env.STEDI_ELIGIBILITY_NPI?.trim();
  const practice = env.STEDI_ELIGIBILITY_PRACTICE_ID?.trim();
  return key && npi && /^\d{10}$/.test(npi) && practice ? { key, npi, practice } : null;
}

const period = z.object({ start: z.iso.date().optional(), end: z.iso.date().optional() });
const dates = z.object({ plan: period.optional(), benefit: period.optional(), eligibility: period.optional(), policy: period.optional() });
const payerResponse = z.object({
  id: z.string().min(1),
  subscriber: z.object({ memberId: z.string().optional(), dateOfBirth: z.iso.date().optional(), dates: dates.optional() }).optional(),
  errors: z.array(z.unknown()).default([]),
  warnings: z.array(z.unknown()).default([]),
  plans: z.array(z.object({ benefits: z.object({ statuses: z.array(z.object({
    status: z.string(), service: z.object({ system: z.string(), value: z.string() }).optional(),
    dates: dates.optional(),
  })).default([]) }) })).default([]),
});

export async function checkLiveCoverage(input: z.infer<typeof liveSubscriber>,
  config: NonNullable<ReturnType<typeof stediConfig>>, send = fetch) {
  const response = await send("https://healthcare.us.stedi.com/2026-06-01/eligibility-check", {
    method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(45000),
    headers: { Authorization: config.key, "Content-Type": "application/json" },
    body: JSON.stringify({
      payerId: input.payerId, provider: { npi: config.npi },
      subscriber: { memberId: input.memberId, dateOfBirth: input.dateOfBirth,
        name: { person: { firstName: input.firstName, lastName: input.lastName } } },
      encounter: { services: [{ system: "STC", value: input.serviceCode }], dates: { service: { start: input.serviceDate } } },
    }),
  });
  if (!response.ok) throw new Error("Stedi request failed");
  const result = payerResponse.parse(await response.json());
  const matching = result.plans.flatMap(plan => plan.benefits.statuses)
    .filter(row => row.service?.system === "STC" && row.service.value === input.serviceCode);
  const statuses = [...new Set(matching.map(row => row.status))];
  const inPeriod = matching.every(row => {
    const ranges = row.dates?.benefit ? [row.dates.benefit] : [row.dates?.plan ?? result.subscriber?.dates?.plan,
      row.dates?.eligibility ?? result.subscriber?.dates?.eligibility,
      row.dates?.policy ?? result.subscriber?.dates?.policy].filter(range => range !== undefined);
    return ranges.length > 0 && ranges.every(range => (range.start || range.end)
      && (!range.start || range.start <= input.serviceDate) && (!range.end || range.end >= input.serviceDate));
  });
  let status = "needs_review";
  let reason = "The payer did not confirm a single coverage status for this service.";
  if (result.errors.length || result.warnings.length) {
    reason = "The payer returned errors or warnings. Review the transaction in Stedi.";
  } else if ((result.subscriber?.memberId !== undefined && result.subscriber.memberId !== input.memberId) ||
      (result.subscriber?.dateOfBirth !== undefined && result.subscriber.dateOfBirth !== input.dateOfBirth)) {
    reason = "The returned subscriber details differ from the request. Review the transaction in Stedi.";
  } else if (matching.length && !inPeriod) {
    reason = "The returned coverage dates do not confirm the visit date.";
  } else if (statuses.length === 1 && ["ACTIVE_COVERAGE", "INACTIVE"].includes(statuses[0])) {
    status = statuses[0] === "ACTIVE_COVERAGE" ? "active" : "inactive";
    reason = `The payer reports ${status} coverage for STC ${input.serviceCode} on ${input.serviceDate}.`;
  }
  return { id: result.id, status, reason };
}
