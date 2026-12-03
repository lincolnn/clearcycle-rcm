# RCM Agents

Open-source revenue-cycle management agents for healthcare practices. A Medical Biller coordinates five specialists across the revenue cycle.

- **Pre-submission** checks a fictional claim against its encounter record.
- **Eligibility Verification** checks that coverage evidence matches the member, payer, service and date.

- **Prior Authorization** — triages the PA queue, flags stale submissions,
  identifies missing clinical documentation, proposes payer follow-ups.
- **Denials & Appeals** — classifies denials by CO-reason code, drafts
  first-level appeal letters, assembles appeals packets that bundle the
  letter with cited payer guidelines from a knowledge base.
- **Revenue Intelligence** — detects payer underpayments (where the
  remittance paid less than the contracted/allowed amount), quantifies
  recoverable revenue per payer, and drafts dispute letters to recover it.
- **Medical Biller** — an orchestrator that delegates to five
  specialists for a unified revenue-cycle view.

Every agent is **drafts-only and human-in-the-loop**: outputs land in an
Action Center for a human to review, edit, and approve before anything is
sent or filed. Nothing auto-executes.

The bundled cases and practice instructions describe Paper Lantern Sample Therapy, an invented practice. Its sample notices, policy clauses and contract rates are fictional.

## Try the denial demo

Review a fictional $145 physical therapy denial, open the cited policy clause, and edit or download the appeal. The demo runs in your browser without an account, installation, or API key. [Open the denial demo](https://clearcycle.ai/denial-demo)

## Contribute a synthetic case

**Billers:** What would you change before sending the appeal? Describe one decision the software should get right. Send a private suggestion directly from the demo without an account, or open a public GitHub issue. [Suggest a case in the demo](https://clearcycle.ai/denial-demo#suggest-case) · [Open a public issue](../../issues/new?title=Synthetic%20case%3A%20)

Include three things:

1. What the fictional denial says and which facts the biller has.
2. What you would do next.
3. Which detail supports that decision. If a policy matters, include a short, invented clause and label it fictional.

For example: “Sample Plan returned a claim for a missing rendering-provider identifier. The identifier is available in the fictional practice record. I would correct and resubmit because the notice identifies a missing field.”

Invent the case from scratch. Keep patient records, real identifiers, screenshots, and private payer documents out of issues and pull requests.

**Developers:** Start with the [missing-modifier example](server/eval/cases/denials-appeals/co16-is-resubmit-not-appeal.json). Add one JSON file under `server/eval/cases/denials-appeals/`, use its filename stem as the case ID, and include a prompt, the reason for the expected decision, and at least one check. Open a pull request describing the decision your case tests. To run just your case with a configured backend, use `npm run eval -- --case YOUR_CASE_ID`. This calls the model and uses API credit. [Evaluation guide](server/eval/README.md)

## Why this exists

Prior auth and denial appeals are where practices leak the most revenue to
process friction. These agents do the tedious 60% — reading payer guidelines
page by page, drafting appeals that cite the right paragraph, surfacing stale
auths before they age out — and hand a reviewed draft to a human for the
judgment call.

## Run a synthetic denial through review

With the dashboard server running, run `node scripts/demo-denial-intake.mjs` and open **Medical Biller → Denials & Appeals** and expand the case in the case list. The script posts an invented denial notice, visit note and approved authorization. Run it again to replay the records. The case timeline shows who owns the next step, the deadline from the notice and the appeal text for human review.

Send notices and visit records to `POST /api/denials-appeals/cases/:denial_id/intake`. Send authorization records to `POST /api/prior-auth/cases/:denial_id/intake`. The script contains complete example payloads. Keep the same case ID across handoffs and the same record ID when retrying an identical record. Changed contents under an existing record ID return HTTP 409.

The automatic drafting path covers the fictional Juniper PT-04 continued-therapy case. CO-197 waits for matching authorization evidence and prepares a reconsideration draft. CO-16 goes back to billing for correction. Other policies or unsupported evidence go to a human. An approved authorization must match the member, payer, service and service date. The case timeline persists on the local dashboard server. A ready draft stops at biller review.

## Architecture

```
server/
  prior_auth/         Prior-auth agent: agent loop, skills, tools
  denials_appeals/    Denials/appeals agent + knowledge base + case log
  revenue_intelligence/  Underpayment detection + revenue analytics
  billing_verification/  Pre-submission and eligibility reviewers
  medical_biller/     Orchestrator for the five specialists
  shared/
    actions/          Action Center: dispatcher, confirmation gate, drafts
    context/          Per-turn context assembly (canon + skills + memory)
    delegation/       Agent registry + delegation plumbing
    tools/            Cross-agent tools (humanize, ask_agent, memory, ...)
  canon/              Editable business context (mission, glossary, compliance)
  telemetry/          Per-turn token/cost logging + daily budget caps
  eval/               Evaluation harness + behavior cases
  routes/             Express routes (one per agent + telemetry/canon/skills)
src/                  React dashboard (Vite)
```

Each agent shares the same shape: a non-streaming agent loop (`agent.ts`), a
canon-driven system prompt (`system-prompt.ts`), a JSON skill library
(`skills/library/*.json`), and a set of tools (`tools/`). Agents talk to
Claude via the Anthropic API with prompt caching enabled.

### Key design properties

- **Drafts only.** No agent has a send/execute tool. The only path to an
  outbound action is a human approving it in the Action Center.
- **Canon-driven.** Durable business context lives in editable Markdown under
  `server/canon/`, not hardcoded in prompts. Edit canon, change behavior.
- **Evaluated.** `npm run eval` runs behavior cases against a live backend —
  anchoring the properties you'd be most upset to see drift (drafts-only,
  tool usage, grounding).
- **Cost-aware.** Every turn logs token usage + cost to telemetry. Optional
  per-agent daily budget caps short-circuit spend.

## Quick start

```bash
npm install
cp .env.example .env          # add your ANTHROPIC_API_KEY
npm run dev:all               # backend on :3001, dashboard on :5173
```

Then open http://localhost:5173.

Seed some synthetic denial cases to play with:

```bash
npm run seed
```

Ask an agent directly over HTTP:

```bash
curl -X POST http://127.0.0.1:3001/api/denials-appeals/ask \
  -H "Content-Type: application/json" \
  -d '{"question":"Classify the open denials and draft an appeal for the largest appealable one.","caller":"founder","depth":1}'
```

## Evaluation

```bash
npm run eval                       # all cases
npm run eval -- --agent prior-auth # one agent
npm run eval -- --tag smoke        # quick critical subset
```

The backend must be running. Each case fires a real agent turn (counts
against the Anthropic bill). See `server/eval/README.md`.

## Configuration

All config is environment variables — see `.env.example`. The only required
one is `ANTHROPIC_API_KEY`. Optional integrations (Gmail for the send_email
draft, Slack for appeals-packet delivery) degrade to no-ops when unset.

For deployment, build the dashboard with `npm run build` and run the backend
with `NODE_ENV=production`, `AUTH_USER`, and `AUTH_PASS`. Set
`DASHBOARD_ORIGIN` to the exact HTTPS dashboard origin. Terminate TLS at
a reverse proxy and forward HTTP and WebSocket traffic to the loopback
listener. Set `LISTEN_HOST` explicitly if the proxy requires a network listener.

## Compliance note

These agents are designed to operate on protected health information (PHI),
so treat them accordingly before pointing them at real patient data: sign
the relevant vendor BAAs (Anthropic, and any email/Slack integrations),
de-identify inputs where you can, and review your own HIPAA posture with
counsel. The synthetic fixtures shipped here
(`server/medical_biller/fixtures/`, `server/revenue_intelligence/fixtures/`,
`npm run seed`) use invented records and reference IDs — **do not** commit real PHI.
The `.gitignore` excludes the runtime case log and knowledge base by default.

## License

MIT — see [LICENSE](LICENSE).
