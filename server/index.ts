import { clinicChannels } from "./routes/clinic-channels.ts";
import { clinicRoutes } from "./routes/clinic.ts";
import { payments, Conflict } from "./payment_reconciliation/agent.ts";
import { paymentReconciliationRoutes } from "./routes/payment-reconciliation.ts";
import dotenv from "dotenv";
import { fileURLToPath } from "url";
import { dirname, resolve, join } from "path";
import { existsSync, readFileSync } from "fs";
import { createHash, timingSafeEqual } from "crypto";
import type { IncomingMessage } from "http";
import { delegationToken } from "./shared/delegation/token.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
process.umask(0o077);
dotenv.config({ path: resolve(__dirname, "..", ".env") });
import express from "express";
import type { Request, Response, NextFunction } from "express";
import cors from "cors";
import rateLimit from "express-rate-limit";
import { createServer } from "http";
import { Server as SocketIOServer } from "socket.io";
import medicalBillerRoutes, { initMedicalBiller } from "./routes/medical-biller.ts";
import { reviewers } from "./billing_verification/review.ts";
import { reviewerRoutes } from "./routes/billing-verification.ts";
import priorAuthRoutes, { initPriorAuth } from "./routes/prior-auth.ts";
import denialsAppealsRoutes, { initDenialsAppeals } from "./routes/denials-appeals.ts";
import revenueIntelligenceRoutes, {
  initRevenueIntelligence,
} from "./routes/revenue-intelligence.ts";
import schedulerRoutes, { initScheduler } from "./routes/scheduler.ts";
import { restorePendingActions, approveAction, rejectAction, getPendingActions } from "./shared/actions/confirmationGate.ts";
import telemetryRoutes from "./routes/telemetry.ts";
import canonRoutes from "./routes/canon.ts";
import skillsRoutes from "./routes/skills.ts";

const app = express();
const PORT = process.env.PORT || 3001;
const DASHBOARD_ORIGIN = new URL(process.env.DASHBOARD_ORIGIN || "http://localhost:5173").origin;
const AUTH_USER = process.env.AUTH_USER;
const AUTH_PASS = process.env.AUTH_PASS;
const AUTH_ENABLED = Boolean(AUTH_USER && AUTH_PASS);
if (Boolean(AUTH_USER) !== Boolean(AUTH_PASS) || (process.env.NODE_ENV === "production" && !AUTH_ENABLED)) {
  throw new Error("Configure both AUTH_USER and AUTH_PASS before starting the server");
}
const LISTEN_HOST = process.env.LISTEN_HOST || "127.0.0.1";
const localHosts = ["localhost", "127.0.0.1", "[::1]"];
if (!AUTH_ENABLED && !["127.0.0.1", "::1"].includes(LISTEN_HOST)) {
  throw new Error("Authentication is required for a network listener");
}
const localAuthorities = localHosts.map(host => host + ":" + PORT);
const allowedOrigins = new Set([DASHBOARD_ORIGIN, ...localAuthorities.map(host => "http://" + host)]);

function constantTimeEqual(a: string, b: string) {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}

function trustedRequest(req: IncomingMessage) {
  const host = req.headers.host ?? "";
  if (!AUTH_ENABLED && !localAuthorities.includes(host)) return false;
  const origin = req.headers.origin;
  const patientOrigin = process.env.CLINIC_PUBLIC_ORIGIN;
  if (AUTH_ENABLED && patientOrigin && req.url?.startsWith("/clinic-channel/") && origin === patientOrigin) return true;
  return origin === undefined || allowedOrigins.has(origin);
}

function authenticated(req: IncomingMessage) {
  if (!AUTH_ENABLED) return true;
  const match = /^Basic ([A-Za-z0-9+/]+=*)$/i.exec(req.headers.authorization ?? "");
  return !!match && constantTimeEqual(Buffer.from(match[1], "base64").toString(), AUTH_USER + ":" + AUTH_PASS);
}

const httpServer = createServer(app);
const io = new SocketIOServer(httpServer, {
  serveClient: false,
  cors: { origin: [...allowedOrigins] },
});

// Engine.IO can receive later polling and upgrade requests for an existing
// session. Apply the transport policy there as well as at the handshake.
io.engine.use((req, _res, next) => {
  if (!trustedRequest(req) || !authenticated(req)) return next(new Error("Access denied"));
  next();
});

app.disable("x-powered-by");
app.use((req, res, next) => {
  res.set({
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  });
  if (!trustedRequest(req)) return res.sendStatus(403);
  next();
});
app.use(cors({ origin: [...allowedOrigins] }));
app.use("/clinic-channel", clinicChannels);
app.use((req, res, next) => {
  if (authenticated(req)) return next();
  res.set("WWW-Authenticate", 'Basic realm="RCM Agents Dashboard"').sendStatus(401);
});

// --- Rate limiter on LLM-spend endpoints -----------------------------------
// Every /ask and /chat call hits the Anthropic API. Without a limiter,
// a curl loop (or a runaway client) can rack up serious spend before the
// per-agent daily budget catches it (the budget hits AFTER the request,
// not before). Default: 10 req/min/IP, override with AGENT_RATE_LIMIT_PER_MIN.
const ASK_RATE_LIMIT_PER_MIN = Number(process.env.AGENT_RATE_LIMIT_PER_MIN ?? 10);
if (!Number.isSafeInteger(ASK_RATE_LIMIT_PER_MIN) || ASK_RATE_LIMIT_PER_MIN < 1) {
  throw new Error("AGENT_RATE_LIMIT_PER_MIN must be a positive integer");
}
const askRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: ASK_RATE_LIMIT_PER_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: `rate limit exceeded — max ${ASK_RATE_LIMIT_PER_MIN} agent requests per minute per IP. Bump AGENT_RATE_LIMIT_PER_MIN if you need more headroom.`,
  },
});
app.post([/^\/api\/[^/]+\/(ask|chat)\/?$/i, "/api/eligibility-verification/live"], askRateLimiter);

const globalJson = express.json();
app.use((req, res, next) => {
  if (req.method === "POST" && /^\/api\/denials-appeals\/kb\/?$/i.test(req.path)) return next();
  return globalJson(req, res, next);
});

app.post(/^\/api\/[^/]+\/ask\/?$/i, (req, res, next) => {
  const { caller, depth, chain } = req.body ?? {};
  if (typeof caller === "string" && caller.startsWith("agent:") &&
      !constantTimeEqual(req.get("X-Delegation-Token") ?? "", delegationToken)) {
    return res.sendStatus(403);
  }
  if (depth !== undefined && (!Number.isSafeInteger(depth) || depth < 0)) {
    return res.status(400).json({ error: "Invalid delegation depth" });
  }
  if (chain !== undefined && (!Array.isArray(chain) || chain.length > 4 || !chain.every(x => typeof x === "string"))) {
    return res.status(400).json({ error: "Invalid delegation chain" });
  }
  next();
});

// Medical Biller — orchestrator over prior-auth + denials-appeals sub-agents
initMedicalBiller(io);
app.use("/api/medical-biller", medicalBillerRoutes);

for (const id of reviewers) app.use(`/api/${id}`, reviewerRoutes(id));

// Prior Auth Specialist — sub-agent of medical-biller
initPriorAuth(io);
app.use("/api/prior-auth", priorAuthRoutes);

// Denials & Appeals Specialist — sub-agent of medical-biller
initDenialsAppeals(io);
app.use("/api/denials-appeals", denialsAppealsRoutes);

// Revenue Intelligence Specialist — underpayment detection, sub-agent of biller
initRevenueIntelligence(io);
app.use("/api/revenue-intelligence", revenueIntelligenceRoutes);

function allPendingActions() {
  return [...getPendingActions(), ...payments().pending()];
}
app.use("/api/clinic", clinicRoutes);
app.use("/api/payment-reconciliation", paymentReconciliationRoutes(() =>
  io.emit("actions:snapshot", { actions: allPendingActions() })));

// Telemetry — read-only introspection across all agents
app.use("/api/telemetry", telemetryRoutes);

// Canon — shared business context, readable by all agents, editable via UI
app.use("/api/canon", canonRoutes);

// Skills — cross-agent view + editor for every agent's skill library
app.use("/api/skills", skillsRoutes);

// Founder review endpoints used by the dashboard. The transport guard above
// authenticates every read and decision before it reaches the action store.
app.use("/api/scheduler", schedulerRoutes);
restorePendingActions(io);
app.get("/api/cfo/actions/pending", (_req, res) => res.json({ actions: allPendingActions() }));
app.post("/api/cfo/action/approve", (req, res) => {
  const { action_id, confirmation_phrase } = req.body ?? {};
  if (typeof action_id === "string" && action_id.startsWith("recon:")) {
    const claim = payments().decide(action_id, true);
    io.emit("action:completed", { action_id, result: { action_type: "payment_dispute", summary: "Approved dispute for " + claim.claimId } });
    return res.json({ success: true });
  }
  const result = approveAction(action_id, confirmation_phrase, io);
  res.status(result.success ? 200 : 400).json(result);
});
app.post("/api/cfo/action/reject", (req, res) => {
  const { action_id, reason } = req.body ?? {};
  if (reason !== undefined && typeof reason !== "string") return res.sendStatus(400);
  if (typeof action_id === "string" && action_id.startsWith("recon:")) {
    payments().decide(action_id, false, reason);
    io.emit("action:rejected", { action_id, reason });
    return res.json({ success: true });
  }
  const result = rejectAction(action_id, reason);
  if (result.success) io.emit("action:rejected", { action_id, reason });
  res.status(result.success ? 200 : 400).json(result);
});

// Health check
app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

// --- Static dashboard (production) ----------------------------------------
// If `dist/` exists (produced by `npm run build`), serve it from the same
// origin as the API. This is the deployed-on-Mac-Mini shape. In local dev
// the Vite server on :5173 owns the UI and this block is a no-op.
const distDir = resolve(__dirname, "..", "dist");
const SERVE_STATIC = existsSync(distDir);
if (SERVE_STATIC) {
  // The offline demo ships as one HTML file. Authorize its bundled script
  // by content hash, keeping the dashboard's script policy same-origin.
  const demoPath = join(distDir, "denial-demo.html");
  const demoScripts = existsSync(demoPath)
    ? [...readFileSync(demoPath, "utf8").matchAll(/<script>([\s\S]*?)<\/script>/g)]
    : [];
  const demoHashes = demoScripts.map(([, code]) => "'sha256-" + createHash("sha256").update(code).digest("base64") + "'");
  app.use(express.static(distDir, {
    setHeaders(res, path) {
      if (path === demoPath && demoHashes.length) {
        const policy = String(res.getHeader("Content-Security-Policy"));
        res.setHeader("Content-Security-Policy", policy.replace("script-src 'self'", "script-src 'self' " + demoHashes.join(" ")));
      }
    },
  }));
  // SPA fallback: any non-API GET falls through to index.html so client-side
  // routes work after a hard refresh.
  app.use((req, res, next) => {
    if (req.method !== "GET") return next();
    if (req.path.startsWith("/api/")) return next();
    if (req.path.startsWith("/socket.io/")) return next();
    res.sendFile(join(distDir, "index.html"));
  });
}

// Socket.io connection handling
io.on("connection", (socket) => {
  console.log(`Dashboard connected: ${socket.id}`);
  // Seed this connection before subsequent action events on the same transport.
  socket.emit("actions:snapshot", { actions: allPendingActions() });

  socket.on("disconnect", () => {
    console.log(`Dashboard disconnected: ${socket.id}`);
  });
});

app.use((err: { status?: number }, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(err);
  if (err instanceof Conflict) return res.status(409).json({ success: false, error: err.message });
  const status = err.status && err.status >= 400 && err.status < 500 ? err.status : 500;
  res.status(status).json({ error: status === 500 ? "Internal server error" : "Request rejected" });
});

httpServer.listen(Number(PORT), LISTEN_HOST, () => {
  initScheduler(io);
  console.log(`Backend server running on http://${LISTEN_HOST}:${(httpServer.address() as import("net").AddressInfo).port}`);
  console.log(`Socket.io enabled for ${DASHBOARD_ORIGIN}`);
  if (!AUTH_ENABLED) {
    console.log(
      `Listening on loopback only (no Basic Auth). Set AUTH_USER + AUTH_PASS to expose beyond localhost.`
    );
  }
  console.log(
    `Dashboard UI: ${SERVE_STATIC ? `served from ${distDir}` : "dev mode (use vite on :5173)"}`
  );
  console.log(`Basic auth: ${AUTH_ENABLED ? "ENABLED" : "disabled"}`);
});
