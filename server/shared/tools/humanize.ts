/**
 * humanize_draft — runs a drafted email body through the vendored
 * blader/humanizer skill (server/shared/skills/humanizer/SKILL.md),
 * with the Founder voice samples from canon as the calibration
 * reference.
 *
 * Lives in shared/tools so any agent can import it. Currently used
 * by the SDR (cold physician outreach) and the Sales Manager
 * (prospective distributor follow-ups).
 *
 * Updating: pull fresh SKILL.md from upstream into the humanizer/
 * directory. No code change needed — file is read each call (mtime
 * cached).
 */
import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import Anthropic from "@anthropic-ai/sdk";
import { readFileSync, existsSync, statSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const HUMANIZER_PATH = join(__dirname, "..", "skills", "humanizer", "SKILL.md");
const VOICE_CANON_PATH = join(
  __dirname,
  "..",
  "..",
  "canon",
  "voice",
  "founder-voice.md"
);

const MODEL = "claude-haiku-4-5-20251001";
const MAX_TOKENS = 2000;

let _client: Anthropic | null = null;
function getClient(): Anthropic {
  if (!_client) _client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return _client;
}

let _humanizerCache: { mtime: number; content: string } | null = null;
let _voiceCache: { mtime: number; content: string } | null = null;

function readWithCache(
  path: string,
  cache: { mtime: number; content: string } | null
): { mtime: number; content: string } | null {
  try {
    const stat = statSync(path);
    if (cache && cache.mtime === stat.mtimeMs) return cache;
    const content = readFileSync(path, "utf-8");
    return { mtime: stat.mtimeMs, content };
  } catch {
    return null;
  }
}

function loadHumanizerSkill(): string | null {
  if (!existsSync(HUMANIZER_PATH)) return null;
  _humanizerCache = readWithCache(HUMANIZER_PATH, _humanizerCache);
  return _humanizerCache?.content ?? null;
}

function loadVoiceSample(): string | null {
  if (!existsSync(VOICE_CANON_PATH)) return null;
  _voiceCache = readWithCache(VOICE_CANON_PATH, _voiceCache);
  return _voiceCache?.content ?? null;
}

/**
 * Per-platform hard constraint blocks. The humanizer skill stays the
 * same across platforms; what differs is the format-specific rules
 * we layer on top. New platforms get added here as additional cases.
 *
 * The "outreach-email" block is the original default — keeping it as
 * the default preserves existing SDR and Sales Manager behavior.
 */
type Platform =
  | "outreach-email"
  | "linkedin"
  | "x"
  | "blog"
  | "email-newsletter";

const PLATFORM_CONSTRAINTS: Record<Platform, string> = {
  "outreach-email": `Hard constraints for outreach emails (these override anything in the humanizer skill that would break them):
  - 3 to 5 sentences total. Never longer.
  - Standard capitalization. "I", "I'm", "I've" are capitalized.
  - The greeting may include "--" (e.g., "Hi James --"). Em-dashes (—) and en-dashes (–) elsewhere in the body must be removed (replace with comma, period, "to", or rewrite).
  - SUBJECT: never contains em-dash or en-dash. If the input subject has one, replace with a plain preposition or hyphen (e.g., "Following up — the practice ISR program" → "Following up on the practice ISR program"). Subject should be sentence case, no marketing fluff.
  - End with a soft ask in question form ("Do you mind...", "if you have time...").
  - Do NOT add a sign-off if the original doesn't have one.
  - Do NOT change recipient names, company names, or factual claims.
  - Do NOT introduce new content. Transform only.`,

  linkedin: `Hard constraints for LinkedIn posts (these override anything in the humanizer skill that would break them):
  - 150-300 words total. Cut weak sentences if over; flag in notes if under.
  - HOOK ON LINE 1. The first line must work standalone — it's what shows above the "see more" fold. If the first line is a setup, swap it with a stronger line from the body.
  - Standard capitalization. "I", "I'm", "I've" are capitalized.
  - Em-dashes (—) in the body get replaced with commas or periods. No "Hi X --" greeting on LinkedIn.
  - Paragraph breaks every 1-3 sentences. Never walls of text.
  - DELETE engagement-bait patterns:
      • "Here's what I learned..." / "Here's what nobody is talking about..." openers
      • "Agree?" / "Thoughts?" / "What do you think?" lazy closers
      • "Tag someone who needs to see this"
      • "Comment YES if..."
      • "I'm thrilled / honored / humbled to announce..." → just say what happened.
      • Fake-vulnerability hooks ("I got rejected 47 times before...")
  - DELETE emoji-bullet decoration (🚀 ✅ 💡 at the start of bullets). Plain text bullets or none.
  - SUBJECT: not used on LinkedIn; if a subject is passed, return it unchanged in output.
  - One CTA at the end, or none. A real question is fine; engagement-bait is not.
  - Hashtags: if the input has hashtags, keep ≤3, lowercase. Drop the rest.
  - Do NOT introduce new content. Transform only.`,

  x: `Hard constraints for X threads (these override anything in the humanizer skill that would break them):
  - Each tweet ≤ 280 characters. Count strictly. If a tweet is over, rewrite it tighter or split it.
  - The body you receive is the full thread, with one tweet per paragraph (blank line separator). Preserve that structure in your output.
  - HOOK TWEET (the first paragraph) must stand alone. If only that tweet ever reads, it should still deliver the point.
  - DELETE thread tells:
      • "🧵" or "thread 🧵" anywhere
      • "A thread:" / "Let me explain:" / "Buckle up" openers
      • Numbered prefixes ("1/", "2/", "1/7") — unnumbered is the default
      • "Let that sink in." / "Pause and think about that." closers
      • "Follow for more X takes" / "RT if you agree" / "Like + RT"
  - DELETE engagement-bait questions at the start ("Why is nobody talking about X?").
  - Standard capitalization unless the Founder's voice sample uses lowercase for effect.
  - Em-dashes get replaced with commas or periods.
  - SUBJECT: not used on X; return unchanged.
  - Do NOT introduce new content. Transform only.`,

  blog: `Hard constraints for long-form blog posts (these override anything in the humanizer skill that would break them):
  - 800-1500 words. If under 800, flag in notes — don't pad. If over 1500, cut the weakest section.
  - Markdown only. Preserve heading levels (H1 stays H1, H2 stays H2). No deeper than H2.
  - First paragraph must contain a real scene, customer, or number. If it opens with "In today's healthcare landscape" or similar abstraction, rewrite it to start with a concrete moment.
  - DELETE formulaic "Challenges and Future Outlook" / "Despite these challenges..." closers.
  - DELETE "Let's dive in" / "Let's explore" / "Here's what you need to know" signposting.
  - DELETE triadic adjective stacks ("efficient, effective, and innovative" → just one).
  - DELETE rule-of-three forced bullets when only two points exist.
  - DELETE fragmented headers — a heading followed by a one-line restatement of the heading.
  - Em-dashes (—) get replaced with commas, periods, or parentheses. The deepest humanizer pass — every section gets the Wikipedia-grounded scrub.
  - Boldface used sparingly. No bold-then-colon list headers ("**Performance:** ...").
  - SUBJECT: optional blog title. If provided, sentence case, specific (not clickbait).
  - Do NOT introduce new content. Transform only.`,

  "email-newsletter": `Hard constraints for newsletter emails (these override anything in the humanizer skill that would break them):
  - 300-600 words body.
  - SUBJECT: ≤ 60 characters, sentence case, no emoji, no all-caps. No clickbait ("You won't believe..."), no fake urgency ("Last chance!"), no "Re:" / "Fwd:" fakery.
  - The body may use Markdown headers and links.
  - DELETE "Hope you're having a great week" / "Happy Monday!" openers — just start.
  - DELETE "As always, hit reply and let me know your thoughts!" closers. If you want a reply, ask a real question.
  - Em-dashes in the body get replaced. Em-dash after greeting ("Hi friends —") is allowed if present.
  - First-person plural is OK ("We shipped X this week") — unlike outreach which is singular.
  - One CTA per email. If the input has multiple, keep the strongest and flag the cut in notes.
  - Signoff: preserve the supplied name and keep it plain. Omit a signoff if none was supplied.
  - Do NOT introduce new content. Transform only.`,
};

function getConstraints(platform: string | undefined): string {
  const key = (platform || "outreach-email") as Platform;
  return PLATFORM_CONSTRAINTS[key] ?? PLATFORM_CONSTRAINTS["outreach-email"];
}

export const definition: Tool = {
  name: "humanize_draft",
  description:
    "Run a drafted body through the blader/humanizer skill — strips AI tells (em-dash overuse, 'I hope this finds you well', 'delve/leverage/synergy', triadic adjective stacks, vague attributions, superficial -ing analyses, rule-of-three patterns, knowledge-cutoff hedging, etc.) and rewrites in the Founder's voice using the canon voice samples for calibration. CALL THIS BEFORE propose_action on every draft. Pass the body verbatim and a `platform` so the right format rules apply ('outreach-email' = SDR cold emails, 'linkedin' = LinkedIn posts, 'x' = X threads, 'blog' = long-form, 'email-newsletter' = warm-list newsletter). You get back the cleaned body, optional cleaned subject, and notes about what changed. The transform is deterministic and runs on cheap Haiku — no excuse to skip.",
  input_schema: {
    type: "object" as const,
    properties: {
      body: {
        type: "string",
        description: "The drafted body to clean. Pass verbatim text.",
      },
      subject: {
        type: "string",
        description:
          "Optional — pass the subject line too if you want it cleaned (sentence case, no marketing fluff). Used for outreach emails and newsletters; ignored on LinkedIn/X.",
      },
      platform: {
        type: "string",
        enum: ["outreach-email", "linkedin", "x", "blog", "email-newsletter"],
        description:
          "Which format-specific constraints to apply. Defaults to 'outreach-email' so existing SDR/Sales Manager flows are unchanged. Social Media Manager picks 'linkedin', 'x', 'blog', or 'email-newsletter' depending on the draft.",
      },
    },
    required: ["body"],
  },
};

interface HumanizeResult {
  body: string;
  subject?: string;
  changed: boolean;
  notes: string[];
}

export async function handler(input: Record<string, unknown>): Promise<unknown> {
  const body = String(input.body ?? "").trim();
  if (!body) return { error: "body is required" };
  const subject = input.subject ? String(input.subject).trim() : undefined;
  const platform =
    typeof input.platform === "string" ? input.platform : "outreach-email";
  const constraints = getConstraints(platform);

  const humanizer = loadHumanizerSkill();
  if (!humanizer) {
    return {
      error: `humanizer skill not found at ${HUMANIZER_PATH} — vendor blader/humanizer first`,
    };
  }
  const voice = loadVoiceSample();

  // Compose a single-shot prompt: humanizer rules as the system,
  // voice canon as the calibration sample, body as the input.
  const systemPrompt = `You are operating as the blader/humanizer skill. Apply the rules in the skill content below to the email draft you receive. Output ONLY valid JSON with this exact shape:

{
  "body": "<the cleaned body>",
  "subject": "<the cleaned subject, or null if none was provided>",
  "notes": ["<bullet 1>", "<bullet 2>"]
}

Notes is a short list (max 8) of what you changed (e.g., "removed 'I hope this finds you well'", "replaced em-dash in body with comma", "cut sentence 4 to fit length"). Empty array if nothing changed.

PLATFORM: ${platform}

${constraints}

--- BEGIN HUMANIZER SKILL ---
${humanizer}
--- END HUMANIZER SKILL ---

${
  voice
    ? `--- BEGIN VOICE CALIBRATION SAMPLE (the Founder's actual writing) ---\n${voice}\n--- END VOICE CALIBRATION SAMPLE ---\n\nMatch the Founder's voice from the sample above. Don't just remove AI patterns — replace them with patterns from the sample.\n`
    : ""
}

Output JSON only. No prose around it.`;

  const userMessage = `SUBJECT: ${subject ?? "(none)"}
BODY:
${body}`;

  let response;
  try {
    response = await getClient().messages.create({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      system: systemPrompt,
      messages: [{ role: "user", content: userMessage }],
    });
  } catch (err) {
    return { error: `Claude call failed: ${(err as Error).message}` };
  }

  const text = response.content
    .filter((b) => b.type === "text")
    .map((b) => (b.type === "text" ? b.text : ""))
    .join("");
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return { error: "humanize: no JSON in response" };

  let parsed: { body?: string; subject?: string | null; notes?: string[] };
  try {
    parsed = JSON.parse(match[0]);
  } catch (err) {
    return { error: `humanize: JSON parse failed: ${(err as Error).message}` };
  }
  if (typeof parsed.body !== "string" || !parsed.body.trim()) {
    return { error: "humanize: response missing body" };
  }

  const cleanedBody = parsed.body.trim();
  const cleanedSubject =
    typeof parsed.subject === "string" && parsed.subject.trim()
      ? parsed.subject.trim()
      : undefined;
  const notes = Array.isArray(parsed.notes) ? parsed.notes.slice(0, 8) : [];

  const result: HumanizeResult = {
    body: cleanedBody,
    subject: cleanedSubject,
    changed: cleanedBody !== body || cleanedSubject !== subject,
    notes,
  };
  return result;
}
