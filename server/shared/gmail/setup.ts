/**
 * One-time Gmail OAuth setup. Run via `npm run setup-gmail`.
 *
 * Walks the Founder through the Google OAuth installed-app flow,
 * captures a refresh token, and prints it for pasting into .env.
 *
 * Prerequisites:
 *   1. Google Cloud project with the Gmail API enabled.
 *   2. OAuth 2.0 Client ID of type "Web application".
 *   3. Authorized redirect URI: http://localhost:53682/oauth2callback
 *   4. GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env (or env).
 *
 * After this script prints the refresh token, paste it into .env as
 * GOOGLE_REFRESH_TOKEN and restart the server.
 */
import { randomBytes } from "node:crypto";
import http from "http";
import { google } from "googleapis";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { gmailScopes } from "./client.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REDIRECT_PORT = 53682;
const REDIRECT_URI = `http://localhost:${REDIRECT_PORT}/oauth2callback`;

async function main() {
  // Load .env so the user doesn't have to export the vars manually.
  const dotenv = await import("dotenv");
  dotenv.config({ path: join(__dirname, "..", "..", "..", ".env") });

  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    console.error(
      "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set in .env first.\n\n" +
        "Setup steps:\n" +
        "  1. Create a Google Cloud project: https://console.cloud.google.com/\n" +
        "  2. Enable the Gmail API for the project.\n" +
        "  3. APIs & Services → Credentials → Create credentials → OAuth client ID.\n" +
        "  4. Application type: Web application.\n" +
        `  5. Add authorized redirect URI: ${REDIRECT_URI}\n` +
        "  6. Copy the Client ID and Client Secret into .env:\n" +
        "       GOOGLE_CLIENT_ID=...\n" +
        "       GOOGLE_CLIENT_SECRET=...\n" +
        "  7. Re-run `npm run setup-gmail`.\n"
    );
    process.exit(1);
  }

  const oauth = new google.auth.OAuth2(clientId, clientSecret, REDIRECT_URI);
  const state = randomBytes(32).toString("hex");
  const authUrl = oauth.generateAuthUrl({
    state,
    access_type: "offline",
    prompt: "consent", // force refresh-token re-issue
    scope: gmailScopes(),
  });

  console.log("\n" + "=".repeat(72));
  console.log("Gmail OAuth setup\n");
  console.log("1. Open this URL in your browser (signed in as the Founder):");
  console.log(`\n   ${authUrl}\n`);
  console.log(`2. Approve the consent screen — note this ONLY requests`);
  console.log(`   the gmail.compose scope. ClearCycle uses it to manage drafts.`);
  console.log(`3. After approving, your browser will redirect to:`);
  console.log(`   ${REDIRECT_URI}?code=...`);
  console.log(`   This script is listening on that port and will capture`);
  console.log(`   the code automatically.`);
  console.log("=".repeat(72) + "\n");
  console.log(`Listening on ${REDIRECT_URI} ...`);

  const code = await waitForCallback(state);

  console.log("\nGot authorization code. Exchanging for tokens...");
  const { tokens } = await oauth.getToken(code);
  if (!tokens.refresh_token) {
    console.error(
      "\nNo refresh_token returned. This usually happens when you've already\n" +
        "consented before — Google won't re-issue a refresh token unless you\n" +
        "revoke previous access first.\n\n" +
        "Fix: visit https://myaccount.google.com/connections, revoke the\n" +
        "ClearCycle / the practice app, then re-run this script."
    );
    process.exit(1);
  }

  console.log("\n" + "=".repeat(72));
  console.log("Success. Add this line to your .env:\n");
  console.log(`GOOGLE_REFRESH_TOKEN=${tokens.refresh_token}`);
  console.log("\nThen restart the backend (npm run server).");
  console.log("=".repeat(72) + "\n");
  process.exit(0);
}

function waitForCallback(state: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        if (!req.url) {
          res.writeHead(400);
          res.end("Bad request");
          return;
        }
        const u = new URL(req.url, `http://localhost:${REDIRECT_PORT}`);
        if (u.pathname !== "/oauth2callback") {
          res.writeHead(404);
          res.end("Not found");
          return;
        }
        if (req.method !== "GET" || u.searchParams.get("state") !== state) {
          res.writeHead(403);
          res.end("Invalid OAuth callback");
          return;
        }
        const code = u.searchParams.get("code");
        const err = u.searchParams.get("error");
        if (err) {
          res.writeHead(400);
          res.end("Authorization failed. You can close this tab.");
          server.close();
          reject(new Error(err));
          return;
        }
        if (!code) {
          res.writeHead(400);
          res.end("No code in callback. You can close this tab.");
          return;
        }
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(
          "<html><body style=\"font-family: -apple-system, sans-serif; padding: 40px; max-width: 420px;\"><h2>Authorization captured</h2><p>You can close this tab and return to your terminal.</p></body></html>"
        );
        server.close();
        resolve(code);
      } catch (e) {
        reject(e);
      }
    });
    server.listen(REDIRECT_PORT, "127.0.0.1");
    server.on("error", reject);
  });
}

main().catch((err) => {
  console.error("setup-gmail failed:", err);
  process.exit(1);
});
