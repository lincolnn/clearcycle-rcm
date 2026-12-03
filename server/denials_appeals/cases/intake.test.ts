import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { rmSync } from "node:fs";
import express from "express";
import denials from "../../routes/denials-appeals.ts";
import priorAuth from "../../routes/prior-auth.ts";
import { gradeCase, loadCases } from "../../eval/runner.ts";

test("case intake routes wait for matching evidence and stage one cited appeal on replay", async t => {
  const app = express();
  app.use(express.json());
  app.use("/api/denials-appeals", denials);
  app.use("/api/prior-auth", priorAuth);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  const request = fetch;
  // Fail on any outbound integration, including an accidental payer send.
  const outbound = t.mock.method(globalThis, "fetch", () => { throw Error("Unexpected external request"); });
  const id = "test-" + randomUUID();
  t.after(() => rmSync(new URL(`../case_log/${id}.jsonl`, import.meta.url), {force:true}));
  const fields = {member:"DEMO-MEMBER", payer:"Juniper Sample Plan", service:"continued outpatient PT"};
  const encounter = {...fields, date:"2026-10-07"};
  const notice = {...encounter, kind:"denial", recordId:"N-1", reasonCode:"CO-50", deadline:"2026-11-20", requiresAuthorization:true};
  const note = {...encounter, kind:"visit", recordId:"V-1", baselineMinutes:8, currentMinutes:18, goalMinutes:30,
    functionalGoal:"meal preparation", observedInstability:true, therapistAdjustedBalanceExercises:true};
  const auth = {...fields, kind:"authorization", recordId:"A-1", status:"approved", from:"2026-10-01", through:"2026-10-31"};
  const post = (body: typeof notice | typeof note | typeof auth) => request(
    `${base}/api/${body.kind === "authorization" ? "prior-auth" : "denials-appeals"}/cases/${id}/intake`,
    {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body)}
  );
  await post(notice);
  await post(note);
  const waiting = await (await post({...auth, recordId:"A-other", member:"OTHER"})).json();
  assert.equal(waiting.events.at(-1).agent_id,"prior-auth");
  assert.match(waiting.events.find((e: {type:string}) => e.type === "review_handoff").summary,/2026-11-20/);
  assert.equal(waiting.events.some((e:{type:string}) => e.type === "review_draft"),false);
  const ready = await (await post(auth)).json();
  assert.equal(ready.status,"awaiting_approval");
  for (const response of await Promise.all([post(notice),post(note),post(auth),post(auth)])) assert.equal(response.status,200);
  const final = await (await request(`${base}/api/denials-appeals/cases/${id}`)).json();
  assert.deepEqual(final,ready);
  const drafts = final.events.filter((e:{type:string}) => e.type === "review_draft");
  assert.equal(drafts.length,1);
  const letter = drafts[0].metadata.draft;
  const [example] = loadCases({case_id:"co50-is-appealable"});
  assert.deepEqual(gradeCase(example,{answer:letter}).filter(check=>check.status==="fail"),[]);
  assert.match(letter,/A-1/);
  assert.equal((await post({...auth, status:"denied"})).status,409);
  assert.equal(outbound.mock.callCount(),0);
});

test("authorization arriving before a CO-197 notice can satisfy the handoff", async t => {
  const { ingestRecord } = await import("./intake.ts");
  const id = "test-" + randomUUID();
  t.after(() => rmSync(new URL(`../case_log/${id}.jsonl`, import.meta.url), {force:true}));
  const service = {member:"TEST-MEMBER", payer:"Sample Plan", service:"PT"};
  ingestRecord(id,{...service, kind:"authorization",recordId:"PA-9",status:"approved",from:"2026-11-01",through:"2026-11-20"});
  const detail = ingestRecord(id,{...service,kind:"denial",recordId:"N-9",reasonCode:"CO-197",date:"2026-11-20",
    deadline:"2026-12-01",requiresAuthorization:false});
  assert.equal(detail?.status,"awaiting_approval");
  assert.match(String(detail.events.at(-1)?.metadata?.draft),/PA-9/);
});

test("CO-16 routes to correction and unknown codes stop for manual classification", async t => {
  const { ingestRecord } = await import("./intake.ts");
  for (const [reasonCode, expected] of [["CO-16","correction and resubmission"],["OTHER","manual classification"]]) {
    const id = "test-" + randomUUID();
    t.after(() => rmSync(new URL(`../case_log/${id}.jsonl`, import.meta.url), {force:true}));
    const detail = ingestRecord(id,{kind:"denial",recordId:"NOTICE",member:"TEST-MEMBER", payer:"Sample Plan",service:"PT",
      date:"2026-11-20",deadline:"2026-12-01",reasonCode,requiresAuthorization:false});
    assert.ok(detail?.events.at(-1)?.summary.includes(expected));
    assert.ok(!detail.events.some(e=>e.type==="review_draft"));
  }
});
