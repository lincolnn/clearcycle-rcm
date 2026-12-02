import { test } from "node:test";
import assert from "node:assert/strict";
import { checkLiveCoverage, liveSubscriber, stediConfig } from "./stedi.ts";

const input = { payerId: "001", memberId: "TEST-MEMBER", firstName: "Test", lastName: "Subscriber",
  dateOfBirth: "1999-02-01", serviceDate: "2026-11-01", serviceCode: "35" };
const config = { key: "test-key", npi: "1999999984", practice: "test-practice" };
const active = { service: { system: "STC", value: "35" }, status: "ACTIVE_COVERAGE" };
const result = { id: "ec_test", subscriber: { memberId: "TEST-MEMBER", dates: { plan: { start: "2026-01-01" } } },
  plans: [{ benefits: { statuses: [active] } }] };

test("Stedi subscriber request and minimized active response", async () => {
  const verdict = await checkLiveCoverage(input, config, async (url, options) => {
    assert.equal(url, "https://healthcare.us.stedi.com/2026-06-01/eligibility-check");
    assert.equal(options?.redirect, "error");
    assert.equal(new Headers(options?.headers).get("Authorization"), config.key);
    const request = JSON.parse(String(options?.body));
    assert.deepEqual(request, { payerId: "001", provider: { npi: config.npi },
      subscriber: { memberId: input.memberId, dateOfBirth: input.dateOfBirth,
        name: { person: { firstName: input.firstName, lastName: input.lastName } } },
      encounter: { services: [{ system: "STC", value: "35" }], dates: { service: { start: input.serviceDate } } } });
    return Response.json(result);
  });
  assert.equal(verdict.status, "active");
  assert.deepEqual(Object.keys(verdict).sort(), ["id", "reason", "status"]);
});

test("payer evidence must resolve this service and visit date", async () => {
  const inactive = { ...active, status: "INACTIVE" };
  const check = async (payload: unknown) => (await checkLiveCoverage(input, config, async () => Response.json(payload))).status;
  const withRows = (...rows: unknown[]) => ({ ...result, plans: [{ benefits: { statuses: rows } }] });
  assert.equal(await check(withRows(inactive)), "inactive");
  for (const payload of [withRows(), withRows(active, inactive), { ...result, warnings: [{}] },
    { ...result, subscriber: { ...result.subscriber, dateOfBirth: "1980-01-01" } },
    { ...result, subscriber: { ...result.subscriber, memberId: "DIFFERENT" } },
    { ...result, errors: [{}] }, { ...result, subscriber: {} }, withRows({ ...active, service: { system: "STC", value: "30" } }),
    withRows({ ...active, dates: { benefit: { end: "2026-08-01" } } })]) {
    assert.equal(await check(payload), "needs_review");
  }
  await assert.rejects(checkLiveCoverage(input, config, async () => new Response("", { status: 429 })));
  await assert.rejects(check({}));
});

test("server controls credentials and practice, subscriber dates are validated", () => {
  assert.equal(stediConfig({}), null);
  assert.equal(stediConfig({ STEDI_ELIGIBILITY_API_KEY: "key", STEDI_ELIGIBILITY_NPI: "1999999984" }), null);
  assert.equal(liveSubscriber.safeParse({ ...input, dateOfBirth: "2026-02-31" }).success, false);
  assert.equal(liveSubscriber.safeParse({ ...input, npi: "9999999999" }).success, false);
});
