// Loaded only into the disposable test backend. No payer traffic leaves it.
import assert from "node:assert/strict";
Object.assign(process.env, {
  STEDI_ELIGIBILITY_API_KEY: "synthetic-test-key",
  STEDI_ELIGIBILITY_NPI: "1999999984",
  STEDI_ELIGIBILITY_PRACTICE_ID: "Fictional Therapy",
});

globalThis.fetch = async (url, options) => {
  assert.equal(String(url), "https://healthcare.us.stedi.com/2026-06-01/eligibility-check");
  assert.equal(options.method, "POST");
  assert.equal(new Headers(options.headers).get("authorization"), "synthetic-test-key");
  const { provider, subscriber, encounter, payerId } = JSON.parse(options.body);
  assert.equal(payerId, "DEMO");
  assert.equal(provider.npi, "1999999984");
  assert.equal(encounter.dates.service.start, "2026-11-15");
  assert.equal(encounter.services[0].value, "35");
  assert.equal(subscriber.dateOfBirth, "1990-01-12");
  assert.equal(subscriber.name.person.lastName, "Example");
  const id = subscriber.memberId;
  if (id === "OUTAGE") return new Response(null, { status: 503 });
  const service = { system: "STC", value: "35" };
  const row = { service, status: id === "INACTIVE" ? "INACTIVE" : "ACTIVE_COVERAGE" };
  if (id === "BENEFIT") row.dates = { benefit: { start: "2026-11-01", end: "2026-11-30" } };
  if (id === "WRONG-SERVICE") row.service.value = "30";
  return Response.json({
    id: "ec_" + id,
    subscriber: { memberId: id === "MISMATCH" ? "OTHER" : id,
      dates: { plan: { start: "2026-01-01", end: id === "BENEFIT" ? "2026-10-31" : "2026-12-31" } } },
    plans: [{ benefits: { statuses: [row] } }],
  });
};
