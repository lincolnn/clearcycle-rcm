/**
 * Gmail client — single-account, drafts-only.
 *
 * Reads OAuth credentials from env:
 *   GOOGLE_CLIENT_ID
 *   GOOGLE_CLIENT_SECRET
 *   GOOGLE_REFRESH_TOKEN
 *
 * One-time setup: run `npm run setup-gmail` to interactively obtain a
 * refresh token for your-workspace@example.com (see setup.ts).
 *
 * Hard rule: this module never sends. It only creates and (optionally)
 * deletes drafts. The `gmail.send` scope is intentionally NOT requested.
 */
import { google, gmail_v1 } from "googleapis";
import { OAuth2Client } from "google-auth-library";

const SCOPES = ["https://www.googleapis.com/auth/gmail.compose"];

let _gmail: gmail_v1.Gmail | null = null;
let _oauth: OAuth2Client | null = null;

export interface GmailConfigStatus {
  configured: boolean;
  reason?: string;
}

export function gmailConfigStatus(): GmailConfigStatus {
  const id = process.env.GOOGLE_CLIENT_ID;
  const secret = process.env.GOOGLE_CLIENT_SECRET;
  const refresh = process.env.GOOGLE_REFRESH_TOKEN;
  if (!id) return { configured: false, reason: "GOOGLE_CLIENT_ID not set" };
  if (!secret) return { configured: false, reason: "GOOGLE_CLIENT_SECRET not set" };
  if (!refresh) return { configured: false, reason: "GOOGLE_REFRESH_TOKEN not set — run `npm run setup-gmail` once" };
  return { configured: true };
}

export function gmailScopes(): string[] {
  return [...SCOPES];
}

/**
 * Build a fresh OAuth2 client. Each request uses an in-memory access
 * token that the library auto-refreshes from the stored refresh token.
 */
export function getOAuthClient(): OAuth2Client {
  if (_oauth) return _oauth;
  const status = gmailConfigStatus();
  if (!status.configured) {
    throw new Error(`Gmail not configured: ${status.reason}`);
  }
  _oauth = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    "http://localhost:53682/oauth2callback" // setup-gmail uses this; production uses refresh token only
  );
  _oauth.setCredentials({
    refresh_token: process.env.GOOGLE_REFRESH_TOKEN,
  });
  return _oauth;
}

function getGmail(): gmail_v1.Gmail {
  if (_gmail) return _gmail;
  _gmail = google.gmail({ version: "v1", auth: getOAuthClient() });
  return _gmail;
}

/** RFC 822 message → base64url for Gmail API drafts.create. */
function buildRawMessage(input: {
  to: string;
  subject: string;
  body: string;
  from?: string;
  cc?: string | string[];
}): string {
  const fields = [input.to, input.from, input.subject, ...[input.cc ?? []].flat()];
  if (fields.some(value => value !== undefined && (typeof value !== "string" || /[\r\n\0]/.test(value)))) {
    throw new Error("Invalid email header");
  }
  const headers = [
    `To: ${input.to}`,
    `Subject: ${input.subject}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: 7bit",
  ];
  const ccList = Array.isArray(input.cc)
    ? input.cc.filter((s) => s && s.trim()).join(", ")
    : (input.cc ?? "").trim();
  if (ccList) {
    // Insert Cc right after To so Gmail/clients render the recipient list cleanly.
    headers.splice(1, 0, `Cc: ${ccList}`);
  }
  if (input.from) headers.unshift(`From: ${input.from}`);
  const message = headers.join("\r\n") + "\r\n\r\n" + input.body;
  return Buffer.from(message, "utf-8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export interface CreatedDraft {
  /** Gmail draft id (string id, NOT the same as the message id). */
  draft_id: string;
  /** Underlying message id (also a string Gmail id). */
  message_id: string;
  /** Direct link to open this draft in Gmail. */
  gmail_url: string;
  /** Recipient email (echoed back for the audit trail). */
  to: string;
  /** Subject (echoed back). */
  subject: string;
  /** CC list (joined with ", "), if any. */
  cc?: string;
}

/**
 * Direct link to the created draft. Gmail's web UI doesn't have a
 * stable per-draft deep link, but #drafts/<message_id> works reliably
 * — it scrolls the drafts list to the matching thread.
 */
export function gmailDraftUrl(message_id: string): string {
  return `https://mail.google.com/mail/u/0/#drafts/${message_id}`;
}

/**
 * Create a draft in the configured Gmail account. Throws on failure;
 * callers should catch and fall back to a compose-URL preview.
 */
export async function createDraft(input: {
  to: string;
  subject: string;
  body: string;
  cc?: string | string[];
}): Promise<CreatedDraft> {
  const gmail = getGmail();
  const raw = buildRawMessage(input);
  const r = await gmail.users.drafts.create({
    userId: "me",
    requestBody: {
      message: { raw },
    },
  });
  const draft_id = r.data.id;
  const message_id = r.data.message?.id;
  if (!draft_id || !message_id) {
    throw new Error("Gmail returned no draft/message id");
  }
  const ccJoined = Array.isArray(input.cc)
    ? input.cc.filter((s) => s && s.trim()).join(", ")
    : input.cc;
  return {
    draft_id,
    message_id,
    gmail_url: gmailDraftUrl(message_id),
    to: input.to,
    subject: input.subject,
    cc: ccJoined && ccJoined.trim() ? ccJoined : undefined,
  };
}

/**
 * Delete a draft. Used when the Founder rejects the proposal in the
 * Action Center. Best-effort — deletion failure should not break the
 * reject flow.
 */
export async function deleteDraft(draft_id: string): Promise<void> {
  const gmail = getGmail();
  await gmail.users.drafts.delete({ userId: "me", id: draft_id });
}
