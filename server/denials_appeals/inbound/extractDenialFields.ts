/**
 * Extract structured denial fields from raw PDF text via a single
 * Claude call with a tight schema. Used by the inbound Slack PDF
 * orchestrator before handing the data to the denials-appeals agent.
 *
 * This is a deterministic one-shot call — not an agent loop — so it
 * uses Haiku for cost. Returns either the parsed fields or a list of
 * which required fields were missing so the orchestrator can ask the
 * biller for the rest in-thread.
 */

import Anthropic from "@anthropic-ai/sdk";

let _client: Anthropic | null = null;
function getClient() {
  if (!_client) {
    _client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  }
  return _client;
}

const MODEL = process.env.DENIAL_EXTRACTOR_MODEL ?? "claude-haiku-4-5";

export interface ExtractedDenialFields {
  /** Identifier from the payer's letter: claim id, claim number, or
   *  EOB/EOR number. The orchestrator uses this as the denial_id for
   *  the case log. Required. */
  claim_id: string | null;
  /** Payer name as written on the letter. Required. */
  payer: string | null;
  /** Total denied amount in USD. Required. */
  denied_amount_usd: number | null;
  /** CARC / RARC code (CO-50, CO-197, CO-16, CO-45, etc.) the payer
   *  cited as the denial reason. Required. */
  reason_code: string | null;
  /** Verbatim reason text the payer wrote (1-2 sentences). */
  reason_text: string | null;
  /** ISO-8601 date the claim was denied. Optional. */
  denied_at: string | null;
  /** ISO-8601 date the appeal must be filed by. Optional. */
  appeal_deadline: string | null;
  /** De-identified patient reference if visible (initials, member id,
   *  patient ref). Never PHI in prompt logs. Optional. */
  patient_ref: string | null;
  /** 1-3 sentence summary of clinical context the agent might cite
   *  (diagnosis, duration, prior treatments). Optional. */
  clinical_context: string | null;
  /** True when the document looks like a workers'-comp / health-insurance
   *  denial. False if the PDF is something else (a receipt, a flyer). */
  looks_like_denial: boolean;
}

export interface ExtractionResult {
  ok: boolean;
  fields?: ExtractedDenialFields;
  missing_required?: string[];
  raw_excerpt: string;
  error?: string;
}

// Only claim_id and payer are *hard*-required — without them we can't
// even key a case file or address an appeal letter. Everything else is
// best-effort: if the extractor can't find a CARC code or dollar
// amount, the orchestrator drafts the packet anyway with placeholders
// and the bot asks the founder to fill in the gaps in-thread.
const REQUIRED_FIELDS: Array<keyof ExtractedDenialFields> = [
  "claim_id",
  "payer",
];

const SYSTEM_PROMPT = `You extract structured fields from payer denial letters (workers'-comp / health-insurance EOBs / appeal-decision letters / determination notices).

Real-world payer letters rarely contain explicit CARC codes — they almost always describe the denial in prose. You must INFER the appropriate CARC code from the prose using the mapping below. Same goes for dollar amounts: they may be in a tabular EOB, a footer total, or written out. Be aggressive about extracting what's there. Use null only when truly absent.

Return a single JSON object with these keys exactly:
  claim_id              string|null  — claim id, claim number, EOB/EOR number, document control number, or any unique reference from the letter. If the letter has multiple ids (e.g. "Claim #" and "Document Control #"), prefer the claim number.
  payer                 string|null  — payer name as written on the letter (e.g. "Juniper Sample Plan", "Kite Sample Plan", "Kite Sample Plan"). Extract from the letterhead, the From: address, or the payer's contact-info block.
  denied_amount_usd     number|null  — total denied amount in US dollars (number only, no $/commas). If multiple line items are denied, sum them. If no explicit total but line items appear with amounts, sum what's visible. Look for "Total denied", "Amount in dispute", "Charge", "Billed amount", or the largest dollar figure on the page.
  reason_code           string|null  — CARC/RARC code. Use the explicit code if present; otherwise INFER from prose using this mapping:
                                       * "not medically necessary" / "experimental" / "investigational" / "not a covered benefit" / "not approved under [guideline]"  →  CO-50
                                       * "no precertification" / "no authorization on file" / "service not authorized" / "missing pre-auth"                            →  CO-197
                                       * "missing information" / "incorrect coding" / "missing modifier" / "incomplete claim"                                          →  CO-16
                                       * "above allowed amount" / "above fee schedule" / "exceeds usual and customary" / "max benefit reached"                         →  CO-45
                                       * "duplicate claim" / "already paid"                                                                                            →  CO-18
                                       Only return null if the prose genuinely doesn't suggest any of the above.
  reason_text           string|null  — 1–2 sentence verbatim quote of the payer's stated reason (the actual prose, not your inference)
  denied_at             string|null  — ISO-8601 date (YYYY-MM-DD) the claim was denied / determination issued
  appeal_deadline       string|null  — ISO-8601 date the appeal must be filed by. If the letter says "within 60 days" or similar but no explicit date, compute it from denied_at if known.
  patient_ref           string|null  — patient initials, member id, account number, or other de-identified reference (never include the full patient name — first initial + last initial is fine)
  clinical_context      string|null  — 1–3 sentences summarizing diagnosis, duration, prior treatments — only if visible in the letter
  looks_like_denial     boolean      — true if this document is a denial / EOB / non-coverage notice / appeal-decision letter; false if it's clearly something else (a receipt, a flyer, a marketing letter, a benefits-summary statement with no denial)

Rules:
- Be aggressive about inference for reason_code — payers rarely print the literal CARC code; the prose mapping above is how a real biller reads these letters.
- For denied_amount_usd, scrape any dollar figure that looks like a denied/disputed/charged total. Strip currency symbols and commas before parsing as a number.
- If multiple claims are listed, extract the FIRST one and put a note in clinical_context (the orchestrator handles only one denial per PDF).
- looks_like_denial=false ONLY if the document is genuinely not a denial. Coverage-determination letters, appeal-decision letters, and EOBs with $0 paid all count as denials.
- Return ONLY the JSON object — no preface, no explanation, no markdown fences.
`;

function tryParseJson(s: string): ExtractedDenialFields | null {
  // Strip code fences if Claude added them despite the rule.
  const stripped = s
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  try {
    return JSON.parse(stripped) as ExtractedDenialFields;
  } catch {
    return null;
  }
}

function findMissing(f: ExtractedDenialFields): string[] {
  const missing: string[] = [];
  for (const k of REQUIRED_FIELDS) {
    const v = f[k];
    if (v === null || v === undefined) missing.push(k);
    if (typeof v === "string" && v.trim() === "") missing.push(k);
  }
  return missing;
}

export async function extractDenialFields(
  pdfText: string
): Promise<ExtractionResult> {
  const trimmed = pdfText.trim();
  // The first 3000 chars are returned to the caller as raw_excerpt
  // (used in the Slack thread "I read this" preview without leaking
  // the whole document).
  const raw_excerpt =
    trimmed.length > 3000 ? trimmed.slice(0, 3000) + "\n[…]" : trimmed;

  if (trimmed.length < 40) {
    return {
      ok: false,
      error: "PDF text was empty or too short to be a denial letter.",
      raw_excerpt,
    };
  }

  try {
    const response = await getClient().messages.create({
      model: MODEL,
      max_tokens: 1024,
      system: SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: `Document text:\n\n${trimmed}`,
        },
      ],
    });

    const textBlock = response.content.find((b) => b.type === "text");
    if (!textBlock || textBlock.type !== "text") {
      return {
        ok: false,
        error: "Claude returned no text block",
        raw_excerpt,
      };
    }
    const fields = tryParseJson(textBlock.text);
    if (!fields) {
      return {
        ok: false,
        error: "Claude response was not parseable JSON",
        raw_excerpt,
      };
    }
    if (fields.looks_like_denial === false) {
      return {
        ok: false,
        fields,
        raw_excerpt,
        error:
          "This document doesn't look like a denial letter (no claim id / no reason code / no denial language). Skipping.",
      };
    }
    const missing = findMissing(fields);
    if (missing.length > 0) {
      return { ok: false, fields, missing_required: missing, raw_excerpt };
    }
    return { ok: true, fields, raw_excerpt };
  } catch (err) {
    return {
      ok: false,
      error: `Claude extraction call failed: ${(err as Error).message}`,
      raw_excerpt,
    };
  }
}
