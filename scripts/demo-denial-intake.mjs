// Run against a locally running dashboard. Re-running replays the same case.
const port = process.env.PORT || 3001;
const base = `http://127.0.0.1:${port}/api`;
const id = "DEMO-PT-INTAKE-01";
const service = {member:"DEMO-MEMBER-01", payer:"Juniper Sample Plan", service:"continued outpatient PT"};
const visit = {...service, date:"2026-12-01"};
const records = [
  ["denials-appeals", {...visit, kind:"denial", recordId:"NOTICE-01", reasonCode:"CO-50", deadline:"2026-12-31", requiresAuthorization:true}],
  ["denials-appeals", {...visit, kind:"visit", recordId:"NOTE-01", baselineMinutes:8, currentMinutes:18, goalMinutes:30, functionalGoal:"meal preparation", observedInstability:true, therapistAdjustedBalanceExercises:true}],
  ["prior-auth", {...service, kind:"authorization", recordId:"AUTH-01", status:"approved", from:"2026-11-20", through:"2026-12-15"}],
];
const headers = {"Content-Type":"application/json"};
if (process.env.AUTH_USER && process.env.AUTH_PASS) {
  headers.Authorization = "Basic " + Buffer.from(process.env.AUTH_USER + ":" + process.env.AUTH_PASS).toString("base64");
}
for (const [agent, record] of records) {
  const response = await fetch(`${base}/${agent}/cases/${id}/intake`, {method:"POST",headers,body:JSON.stringify(record)});
  if (!response.ok) throw new Error(`Intake returned ${response.status}: ${await response.text()}`);
  const detail = await response.json();
  console.log(id, record.recordId, detail.status, detail.events.at(-1).summary);
}
