#!/usr/bin/env tsx
/**
 * Eval CLI entry. Loads .env, calls the runner against the live backend.
 *
 * Usage:
 *   npm run eval                       # all cases, all agents
 *   npm run eval -- --agent jennie     # one agent
 *   npm run eval -- --case daily-briefing
 *   npm run eval -- --tag smoke
 *   npm run eval -- --concurrency 1    # serialize (default 4)
 *
 * Backend must be running on localhost:$PORT (default 3001). The CLI
 * does NOT spawn it; deliberate so the runner targets the same process
 * the dashboard hits, including any in-flight prompt/canon edits.
 */

import dotenv from "dotenv";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
dotenv.config({ path: resolve(__dirname, "..", ".env"), override: true });

import { runEvals } from "../server/eval/runner.ts";
import type { CaseResult, RunSummary } from "../server/eval/schema.ts";

interface CliArgs {
  agent?: string;
  case_id?: string;
  tag?: string;
  concurrency?: number;
  json?: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const out: CliArgs = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--agent") out.agent = argv[++i];
    else if (a === "--case") out.case_id = argv[++i];
    else if (a === "--tag") out.tag = argv[++i];
    else if (a === "--concurrency") out.concurrency = Number(argv[++i]);
    else if (a === "--json") out.json = true;
  }
  return out;
}

const RED = "\x1b[31m";
const GREEN = "\x1b[32m";
const YELLOW = "\x1b[33m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";
const BOLD = "\x1b[1m";

function color(status: string): string {
  if (status === "pass") return GREEN;
  if (status === "fail") return RED;
  if (status === "warn") return YELLOW;
  return RESET;
}

function symbol(status: string): string {
  if (status === "pass") return "✓";
  if (status === "fail") return "✗";
  if (status === "warn") return "!";
  return "·";
}

function printResult(r: CaseResult) {
  const c = color(r.status);
  console.log(
    `${c}${symbol(r.status)}${RESET} ${BOLD}${r.agent}${RESET}/${r.case_id} ` +
      `${DIM}(${r.duration_ms}ms · $${r.cost_usd.toFixed(4)})${RESET}`
  );
  for (const ch of r.checks) {
    if (ch.status === "pass") continue; // only show non-passing details
    const cc = color(ch.status);
    console.log(`    ${cc}${symbol(ch.status)}${RESET} ${ch.name}`);
    if (ch.detail) console.log(`        ${DIM}${ch.detail}${RESET}`);
  }
  if (r.error) console.log(`    ${RED}error${RESET} ${r.error}`);
}

function printSummary(s: RunSummary) {
  console.log();
  console.log(BOLD + "Summary" + RESET);
  for (const r of s.cases) printResult(r);
  console.log();
  const totalColor =
    s.failed > 0 ? RED : s.warned > 0 ? YELLOW : GREEN;
  console.log(
    `${totalColor}${BOLD}${s.passed}/${s.total} pass${RESET}` +
      `${s.failed > 0 ? ` · ${RED}${s.failed} fail${RESET}` : ""}` +
      `${s.warned > 0 ? ` · ${YELLOW}${s.warned} warn${RESET}` : ""} ` +
      `${DIM}— $${s.total_cost_usd.toFixed(4)} total · run_id ${s.run_id}${RESET}`
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const summary = await runEvals({
    filter: { agent: args.agent, case_id: args.case_id, tag: args.tag },
    concurrency: args.concurrency,
  });

  if (args.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    printSummary(summary);
  }

  // Non-zero exit on fail so CI / git hooks can react.
  if (summary.failed > 0) process.exit(1);
  if (summary.total === 0) {
    console.error(
      `${YELLOW}No cases matched filter. Add cases under server/eval/cases/<agent>/.${RESET}`
    );
    process.exit(2);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
