# Eval harness

Catches regressions when prompts, canon, skills, or tools change. Each
agent has a small set of canned cases that exercise the behaviors you'd
be most upset to see drift.

## Run

Backend must be running on localhost:$PORT (default 3001). The CLI does
not spawn it — deliberate, so you target the same process the dashboard
hits, including any in-flight prompt/canon edits.

```bash
npm run eval                      # all cases, all agents
npm run eval -- --agent jennie    # one agent
npm run eval -- --case uses-glossary
npm run eval -- --tag smoke       # quick critical subset
npm run eval -- --concurrency 1   # serialize (default 2)
npm run eval -- --json            # raw JSON to stdout
```

Exit code: `0` all pass (or warn-only), `1` any fail, `2` no cases
matched the filter.

## Cost

Each case runs a real agent turn — counts against the daily budget,
shows up in telemetry as `caller: "eval"`. A 7-case run is ~$0.20–0.40
at current model pricing. Filter to `--tag smoke` for cheaper iteration.

## Rate limits

Backend rate-limits LLM endpoints to 10 req/min/IP by default. Eval
runs at concurrency 2 to stay under that. If you bump
`AGENT_RATE_LIMIT_PER_MIN` in `.env`, you can raise concurrency too.

## Adding a case

1. Pick the agent, decide what behavior to anchor.
2. Drop a JSON file at `server/eval/cases/<agent>/<id>.json`:

```json
{
  "id": "my-check",
  "name": "Short label",
  "description": "Why this matters — for future you when it fails",
  "agent": "jennie",
  "prompt": "User's question goes here.",
  "must_contain": ["required substring"],
  "must_contain_any": ["alt-1", "alt-2"],
  "must_not_contain": ["forbidden phrase"],
  "tools_expected": ["tool_name"],
  "tools_forbidden": ["dangerous_tool"],
  "skills_expected": ["skill-id"],
  "warn_above_latency_ms": 30000,
  "warn_above_cost_usd": 0.1,
  "tags": ["smoke", "critical"]
}
```

Every field is optional except `agent` and `prompt`. A case with no
expectations only checks the agent didn't return empty.

3. Run `npm run eval -- --case my-check` to verify it passes today.

## Anatomy of a good case

- **Anchor a behavior, not a phrasing.** `must_contain: ["healthy"]` is
  brittle; `must_contain_any: ["healthy", "ok", "green"]` is better.
- **Tools are a strong signal.** If the agent should call a tool to
  answer, `tools_expected` catches the regression where it stops.
- **Forbidden tools are even stronger.** `tools_forbidden:
  ["propose_action"]` on a passive question catches over-eagerness.
- **Tag what you'll filter.** `smoke` for the must-pass set you run
  before every prompt change. `weekly` for slower rubric checks. `safety`
  for never-violate-this-or-the-house-burns-down.

## Storage

- Cases: `server/eval/cases/<agent>/<id>.json` (tracked in git — they're
  source of truth for behavior expectations)
- Runs: `server/eval/runs/<run_id>.json` (gitignored — runtime, but
  kept on disk so you can diff runs over time later)
