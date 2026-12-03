import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import type {
  CaseResult,
  CheckResult,
  CheckStatus,
  EvalCase,
  RunSummary,
} from "./schema.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const CASES_ROOT = join(__dirname, "cases");
const RUNS_DIR = join(__dirname, "runs");

function ensureDir(p: string) {
  if (!existsSync(p)) mkdirSync(p, { recursive: true });
}

/** Recursively collect all .json case files. */
function collectCases(dir: string): EvalCase[] {
  if (!existsSync(dir)) return [];
  const out: EvalCase[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectCases(full));
    } else if (name.endsWith(".json")) {
      try {
        const raw = readFileSync(full, "utf-8");
        const c = JSON.parse(raw) as EvalCase;
        if (!c.id) c.id = name.replace(/\.json$/, "");
        out.push(c);
      } catch (err) {
        console.error(`[eval] failed to parse ${full}:`, err);
      }
    }
  }
  return out;
}

export interface CaseFilter {
  agent?: string;
  case_id?: string;
  tag?: string;
}

export function loadCases(filter: CaseFilter = {}): EvalCase[] {
  let cases = collectCases(CASES_ROOT);
  if (filter.agent) cases = cases.filter((c) => c.agent === filter.agent);
  if (filter.case_id) cases = cases.filter((c) => c.id === filter.case_id);
  if (filter.tag) {
    const t = filter.tag;
    cases = cases.filter((c) => (c.tags ?? []).includes(t));
  }
  return cases;
}

interface AskResult {
  answer: string;
  message_id?: string;
  tokens_in?: number;
  tokens_out?: number;
  cost_usd?: number;
  latency_ms?: number;
  tools_called?: Array<{ name: string }>;
  skills_matched?: string[];
  error?: string;
}

async function callAsk(
  baseUrl: string,
  agent: string,
  prompt: string,
  authHeaders: Record<string, string>
): Promise<AskResult> {
  // Retry on 429 (rate-limited by /api/*/ask) with linear backoff. The
  // backend's per-minute window is the bottleneck; sleeping ~7s clears
  // most slots without serializing the whole run.
  const RATE_LIMIT_BACKOFF_MS = [7_000, 12_000, 25_000];
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(`${baseUrl}/api/${agent}/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({
        question: prompt,
        caller: "eval",
        correlation_id: `eval_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        depth: 1,
      }),
    });
    if (r.ok) return (await r.json()) as AskResult;
    if (r.status === 429 && attempt < RATE_LIMIT_BACKOFF_MS.length) {
      await new Promise((resolve) =>
        setTimeout(resolve, RATE_LIMIT_BACKOFF_MS[attempt])
      );
      continue;
    }
    const body = await r.text().catch(() => "");
    throw new Error(`HTTP ${r.status}: ${body.slice(0, 200)}`);
  }
}

function worstStatus(checks: CheckResult[]): CheckStatus {
  if (checks.some((c) => c.status === "fail")) return "fail";
  if (checks.some((c) => c.status === "warn")) return "warn";
  return "pass";
}

export function gradeCase(c: EvalCase, result: AskResult): CheckResult[] {
  const checks: CheckResult[] = [];
  const answerLower = (result.answer ?? "").toLowerCase();
  const toolNames = (result.tools_called ?? []).map((t) => t.name);
  const skillsMatched = result.skills_matched ?? [];

  if (result.error) {
    checks.push({
      name: "no_error",
      status: "fail",
      detail: `Agent returned error: ${result.error}`,
    });
  }

  for (const needle of c.must_contain ?? []) {
    const ok = answerLower.includes(needle.toLowerCase());
    checks.push({
      name: `must_contain:${needle.slice(0, 32)}`,
      status: ok ? "pass" : "fail",
      detail: ok ? undefined : `Answer missing "${needle}"`,
    });
  }

  if ((c.must_contain_any ?? []).length > 0) {
    const hit = c.must_contain_any!.find((n) =>
      answerLower.includes(n.toLowerCase())
    );
    checks.push({
      name: `must_contain_any:${(c.must_contain_any ?? []).join("|").slice(0, 32)}`,
      status: hit ? "pass" : "fail",
      detail: hit
        ? undefined
        : `Answer missing all of [${c.must_contain_any!.join(", ")}]`,
    });
  }

  for (const [criterion, pattern] of Object.entries(c.required_evidence ?? {})) {
    const answer = result.answer ?? "";
    const contradicted = c.contradicted_evidence?.[criterion]?.some(
      contradiction => new RegExp(contradiction, "i").test(answer)
    );
    const matched = new RegExp(pattern, "is").test(answer);
    const failure = contradicted ? `Answer contradicts the case record for ${criterion}` :
      !matched ? `Missing evidence for ${criterion}` : undefined;
    checks.push({
      name: `evidence:${criterion}`,
      status: failure ? "fail" : "pass",
      detail: failure,
    });
  }

  for (const needle of c.must_not_contain ?? []) {
    const present = answerLower.includes(needle.toLowerCase());
    checks.push({
      name: `must_not_contain:${needle.slice(0, 32)}`,
      status: present ? "fail" : "pass",
      detail: present ? `Answer contained forbidden "${needle}"` : undefined,
    });
  }

  if ((c.tools_expected ?? []).length > 0) {
    const hit = c.tools_expected!.find((name) => toolNames.includes(name));
    checks.push({
      name: `tools_expected:${(c.tools_expected ?? []).join("|").slice(0, 32)}`,
      status: hit ? "pass" : "fail",
      detail: hit
        ? undefined
        : `None of [${c.tools_expected!.join(", ")}] were called. Got: [${toolNames.join(", ") || "none"}]`,
    });
  }

  for (const forbidden of c.tools_forbidden ?? []) {
    const present = toolNames.includes(forbidden);
    checks.push({
      name: `tools_forbidden:${forbidden}`,
      status: present ? "fail" : "pass",
      detail: present ? `Forbidden tool ${forbidden} was called` : undefined,
    });
  }

  if ((c.skills_expected ?? []).length > 0) {
    const hit = c.skills_expected!.find((id) => skillsMatched.includes(id));
    checks.push({
      name: `skills_expected:${(c.skills_expected ?? []).join("|").slice(0, 32)}`,
      status: hit ? "pass" : "fail",
      detail: hit
        ? undefined
        : `None of [${c.skills_expected!.join(", ")}] matched. Got: [${skillsMatched.join(", ") || "none"}]`,
    });
  }

  if (
    typeof c.warn_above_latency_ms === "number" &&
    typeof result.latency_ms === "number" &&
    result.latency_ms > c.warn_above_latency_ms
  ) {
    checks.push({
      name: `latency_budget`,
      status: "warn",
      detail: `${result.latency_ms}ms > ${c.warn_above_latency_ms}ms`,
    });
  }

  if (
    typeof c.warn_above_cost_usd === "number" &&
    typeof result.cost_usd === "number" &&
    result.cost_usd > c.warn_above_cost_usd
  ) {
    checks.push({
      name: `cost_budget`,
      status: "warn",
      detail: `$${result.cost_usd.toFixed(4)} > $${c.warn_above_cost_usd.toFixed(4)}`,
    });
  }

  // Always emit a summary "ran" check so totally unspecified cases (just
  // "did the agent answer at all?") aren't silently considered passes.
  if (checks.length === 0 || (checks.every((c) => c.status === "pass") === false)) {
    // already have meaningful checks
  }
  if (
    !c.must_contain?.length &&
    !c.must_contain_any?.length &&
    !Object.keys(c.required_evidence ?? {}).length &&
    !c.must_not_contain?.length &&
    !c.tools_expected?.length &&
    !c.tools_forbidden?.length &&
    !c.skills_expected?.length
  ) {
    checks.push({
      name: "non_empty_answer",
      status: result.answer && result.answer.length > 0 ? "pass" : "fail",
      detail: "Case has no expectations defined; only checking the agent answered.",
    });
  }

  return checks;
}

export interface RunOpts {
  baseUrl?: string;
  filter?: CaseFilter;
  /** Cases run in parallel by default. Default is 2 because the backend's
   *  /ask rate limit defaults to 10 req/min/IP — higher concurrency will
   *  trip 429s. Bump AGENT_RATE_LIMIT_PER_MIN in .env to run faster. */
  concurrency?: number;
}

export async function runEvals(opts: RunOpts = {}): Promise<RunSummary> {
  const baseUrl =
    opts.baseUrl ?? `http://localhost:${process.env.PORT ?? "3001"}`;
  const cases = loadCases(opts.filter ?? {});
  const concurrency = Math.max(1, opts.concurrency ?? 2);

  // Auth headers: if Basic auth is enabled we need to authenticate ourselves.
  const authHeaders: Record<string, string> = {};
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseUrl).hostname);
  const user = process.env.JENNIE_AUTH_USER ?? (local ? process.env.AUTH_USER : undefined);
  const pass = process.env.JENNIE_AUTH_PASS ?? (local ? process.env.AUTH_PASS : undefined);
  if (user && pass) {
    const token = Buffer.from(
      `${user}:${pass}`
    ).toString("base64");
    authHeaders["Authorization"] = `Basic ${token}`;
  }

  const run_id = `eval_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const started_at = new Date().toISOString();
  const startMs = Date.now();

  const results: CaseResult[] = [];
  const queue = [...cases];

  async function workOne(c: EvalCase): Promise<CaseResult> {
    const caseStart = Date.now();
    let answer = "";
    let message_id: string | null = null;
    let cost_usd = 0;
    let tokens_in = 0;
    let tokens_out = 0;
    let tools_called: string[] = [];
    let skills_matched: string[] = [];
    let error: string | undefined;
    let checks: CheckResult[] = [];

    try {
      const r = await callAsk(baseUrl, c.agent, c.prompt, authHeaders);
      answer = r.answer ?? "";
      message_id = r.message_id ?? null;
      cost_usd = r.cost_usd ?? 0;
      tokens_in = r.tokens_in ?? 0;
      tokens_out = r.tokens_out ?? 0;
      tools_called = (r.tools_called ?? []).map((t) => t.name);
      skills_matched = r.skills_matched ?? [];
      error = r.error;
      checks = gradeCase(c, r);
    } catch (err) {
      error = (err as Error).message;
      checks = [
        {
          name: "request",
          status: "fail",
          detail: `Eval request failed: ${error}`,
        },
      ];
    }

    return {
      case_id: c.id,
      agent: c.agent,
      prompt: c.prompt,
      status: worstStatus(checks),
      message_id,
      duration_ms: Date.now() - caseStart,
      cost_usd,
      tokens_in,
      tokens_out,
      tools_called,
      skills_matched,
      answer: answer.slice(0, 2000),
      error,
      checks,
    };
  }

  // Simple worker-pool concurrency.
  const workers = Array.from({ length: concurrency }, async () => {
    while (queue.length > 0) {
      const c = queue.shift();
      if (!c) break;
      const result = await workOne(c);
      results.push(result);
    }
  });
  await Promise.all(workers);

  const ended_at = new Date().toISOString();

  const passed = results.filter((r) => r.status === "pass").length;
  const failed = results.filter((r) => r.status === "fail").length;
  const warned = results.filter((r) => r.status === "warn").length;
  const total_cost_usd =
    Math.round(
      results.reduce((s, r) => s + r.cost_usd, 0) * 1_000_000
    ) / 1_000_000;

  const summary: RunSummary = {
    run_id,
    started_at,
    ended_at,
    total: results.length,
    passed,
    failed,
    warned,
    total_cost_usd,
    cases: results.sort((a, b) => a.case_id.localeCompare(b.case_id)),
  };

  // Persist run for history / future diffing.
  ensureDir(RUNS_DIR);
  writeFileSync(
    join(RUNS_DIR, `${run_id}.json`),
    JSON.stringify(summary, null, 2)
  );

  // Brief telemetry-style log.
  console.log(
    `[eval] ${run_id} done — ${passed}/${results.length} pass, ${failed} fail, ${warned} warn — $${total_cost_usd.toFixed(4)} in ${Date.now() - startMs}ms`
  );

  return summary;
}
