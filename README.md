# RCM Agents

Open-source revenue-cycle management agents for healthcare practices. The dashboard includes the following agents:

- **Prior Authorization** — triages the PA queue, flags stale submissions,
  identifies missing clinical documentation, proposes payer follow-ups.
- **Denials & Appeals** — classifies denials by CO-reason code, drafts
  first-level appeal letters, assembles appeals packets that bundle the
  letter with cited payer guidelines from a knowledge base.
- **Revenue Intelligence** — detects payer underpayments (where the
  remittance paid less than the contracted/allowed amount), quantifies
  recoverable revenue per payer, and drafts dispute letters to recover it.
- **Payment Reconciliation** — matches normalized remittances to claim lines, prepares supported disputes and tracks recoveries against deposit references.
- **Pre-submission Claim Reviewer** — compares the draft rendering-provider identifier with the encounter and checks recorded coverage.
- **Eligibility Verifier** — matches the payer response to the member, payer, service and date.
- **Medical Biller** — an orchestrator that fans out to the
  specialists for a unified revenue-cycle view.

Every agent is **drafts-only and human-in-the-loop**: outputs land in an
Action Center for a human to review, edit, and approve before anything is
sent or filed. Nothing auto-executes.

The bundled cases and practice instructions describe Paper Lantern Sample Therapy, an invented practice. Its sample notices, policy clauses and contract rates are fictional.

## Try the $25 payment recovery

With Node 24, run `npm ci`, `npm run build`, and `npm run server`. Open the dashboard at the address printed by the server and choose **Claim Worklist**. The reconciliation workflow runs locally without model credentials.

1. Download **Sample remittance** in the worklist and import the JSON file. Both fictional lines allow $100 and pay $75. One assigns $25 to the patient and reconciles. The other has a supported $25 shortfall.
2. Open **DEMO-CLAIM-02 / 1** to see the authorization evidence, assign a reviewer, or set a due date and blocker. Choose **Review dispute**, preview the evidence in Action Center and approve the draft.
3. Close Action Center and record a fictional payer submission reference. Approval prepares the draft. Recording an external submission moves the $25 into the disputed total.
4. Download and import **Sample recovery**. The agent matches the payer, claim, service line, original remittance trace and deposit reference. Recovered increases to $25. Reimport either example to check duplicate handling.

The three totals show cumulative stages of the same dollars. The importer accepts normalized JSON with integer cents and raw X12 835 files. Contract and deposit references come from the imported evidence. Payer submission and bank verification require external integrations. Missing contract or adjustment evidence routes the line to manual review. SQLite persists the payment ledger and assignments under `server/payment_reconciliation/state/`; configure `RECONCILIATION_DB` to use another path. The worklist also reads the existing authorization fixture and denial case store. A denied authorization can open a linked denial case for follow-up.

### Import a raw 835

In **Claim Worklist**, download **Sample 835 payment** and upload it with **Initial adjudication** selected. Open **DEMO-835-02 / 1**. The payer reported a $100 allowance and a $75 payment. The draft includes the $25 CO-45 adjustment for the reviewer to check. The other line records a $25 patient copay and reconciles. Approve the draft and record a fictional payer submission reference. Select **Recovery against 835-CHECK-150**, then upload **Sample 835 recovery**. The second check records $25 recovered. Replaying either file in its corresponding mode leaves the totals unchanged.

The endpoint accepts raw text at `POST /api/payment-reconciliation/import/835` with `Content-Type: application/edi-x12`. For an incremental recovery, supply the original payment trace in the `originalTrace` query parameter. The agent matches the originator, payee, claim, service-line reference, payer claim control number and procedure. Recovery reflects the payer-reported check or EFT.

Supported files contain one 5010 X221 or X221A1 transaction, up to 250 service lines and 2 MB. The importer checks envelope counts and identifiers, then balances service adjustments, claim totals and the BPR payment total in integer cents. Initial primary adjudications require service-level REF 6R and AMT B6. The importer handles PR-1/2/3 and CO-45. It uses B6 as the payer-reported allowance and shows the adjustment codes in the dispute draft. An incremental recovery requires a positive, unadjusted service payment. Reversals, provider-level adjustments, unsupported adjustment codes and unbalanced files are rejected as a whole for manual review. [X12 service-line balancing guidance](https://x12.org/resources/requests-for-interpretation/rfi-2601-claim-line-balancing-relationship-charged-allowed)

### Audit a payment against a contract

Open **Claim Worklist → Contract rates**. Import **Sample fee schedule**, then import **Sample contract payment** as an initial 835. On DEMO-RATE-02 the payer allowed and paid $75. The practice rate for the reported service date and unit is $100. Review the $25 dispute, record the submission, then import **Sample contract recovery** against the original trace.

The schedule supports fixed USD rates per whole paid unit, matched by 835 originator, payee and exact procedure with modifiers. Inclusive effective dates select the rate. Expected payment before patient responsibility is capped at the service charge. Overlapping rates are rejected. Rates apply to newly imported lines. Earlier adjudications retain their recorded evidence and decisions. Lines without a matching schedule continue through payer-allowance reconciliation.

## Try the practice workflows

**Denials & Appeals Recovery.** Open Claim Worklist → Denial intake. Download and import the sample notice. The fictional rule gives 30 calendar days from December 2, producing a January 1 filing deadline. The notice records the payer rule citation and appeal evidence. Prepare the appeal, open Action Center, and approve the packet. Record the external filing reference and date, then the payer response, decision and date. For the demo use December 3 and December 10, 2026. Import the December 15 sample appeal payment as an initial 835, then match its $145 to the won case. The case displays its own recovery amount and remittance trace. Filing windows in this version use an operator-supplied calendar-day rule anchored to receipt. Approval and submission are distinct steps.

**Insurance Pre-Authorization.** Open Practice Schedule, download the sample schedule and import it. On VISIT-01, record the missing visit-plan document reference and an authorization covering April 2030 for four units. The first visit uses two units. VISIT-02 brings the cumulative scheduled units to five and is flagged for review. Cancelled visits release their units. The specialist can read these scheduled visits alongside its prior-authorization queue.

**Reminders & No-Show Recovery.** Open the patient reminder link for VISIT-03. Confirm attendance or cancel. Cancellation creates offers for consenting waitlist entries matching the service and clinician. A patient can accept using their individual offer link. SQLite commits a single winner and closes competing offers. With SMS configured, cancellation submits offers for consenting entries with a phone number. Staff can also send a reminder for a visit with a phone number and explicit SMS consent. Carrier submissions with an uncertain result are marked for review. The synthetic schedule contains no phone numbers.

**AI Phone Answering.** In Practice Schedule, use booking code `7382901` and the transcript “Reschedule my appointment to Friday.” The appointment moves in the shared schedule. A request outside the supported rescheduling phrases goes to the staff callback queue with the caller’s words. To connect a Twilio voice number, configure the exact public HTTPS URL ending in `/clinic-channel/voice` as its POST webhook and set `TWILIO_VOICE_WEBHOOK_URL` and `TWILIO_AUTH_TOKEN`. Callers enter their appointment code by keypad, hear the available slot names and speak their request. The webhook verifies the carrier signature. [Twilio voice input](https://www.twilio.com/docs/voice/twiml/gather)

The SMS channel additionally reads `TWILIO_ACCOUNT_SID`, `TWILIO_SMS_FROM` and `CLINIC_PUBLIC_ORIGIN`. Schedule entries use E.164 `phone` values with `smsConsent: true` on visits or `consent: true` on waitlist entries. Patient reminder and offer URLs are private bearer links. The clinic database defaults to `server/clinic/state/schedule.sqlite`. The browser tests use synthetic callbacks and disposable databases.

## Try billing verification

In **Medical Biller → Review DEMO-DEN-03 before submission**, click **Run**. The original draft flags the missing rendering-provider identifier. The corrected draft passes both sample checks. **Verify visit coverage** shows the eligibility check independently. Both workflows run with the local backend and fictional evidence, without an API key. Free-form questions and Medical Biller delegation use the configured model.

### Live subscriber eligibility through Stedi

Set `STEDI_ELIGIBILITY_API_KEY`, `STEDI_ELIGIBILITY_NPI` and `STEDI_ELIGIBILITY_PRACTICE_ID` in the backend environment and restart the server. Each deployment serves one practice. Use a Stedi test key with a Stedi test subscriber for sandbox transactions. A production key sends a billable payer inquiry.

Open **Medical Biller → Eligibility Verifier → Live subscriber coverage**, enter the subscriber and visit details, and select **Check coverage with Stedi**. The form sends the inquiry directly through the backend. Chat and the DEMO-DEN-03 workflow use fictional records. The live result includes the Stedi transaction ID and flags incomplete, conflicting or undated evidence for review. [Stedi eligibility guide](https://www.stedi.com/docs/healthcare/eligibility-active-coverage-benefits)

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

## Architecture

```
server/
  prior_auth/         Prior-auth agent: agent loop, skills, tools
  denials_appeals/    Denials/appeals agent + knowledge base + case log
  revenue_intelligence/  Underpayment detection + revenue analytics
  billing_verification/  Pre-submission and eligibility verification agents
  medical_biller/     Orchestrator for the specialists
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
