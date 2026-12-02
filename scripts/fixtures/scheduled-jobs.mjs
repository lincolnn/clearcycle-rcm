// An isolated timetable in the disposable workflow server. The first run
// fits its synthetic budget; the second starts after the budget is spent.
import { readFileSync, writeFileSync } from "node:fs";
const file = "server/scheduler/jobs.json";
const sweep = JSON.parse(readFileSync(file, "utf8")).find(job => job.id === "underpayment-sweep");
writeFileSync(file, JSON.stringify([
  { ...sweep, daily_at: "00:00" },
  { ...sweep, id: "second-sweep", daily_at: "00:00" },
]));
process.env.SCHEDULER_ENABLED = "true";
process.env.REVENUE_INTELLIGENCE_DAILY_BUDGET_USD = "0.00004";
