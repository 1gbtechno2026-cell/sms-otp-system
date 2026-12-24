import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { config } from "./config.js";
import { connectDb } from "./db.js";
import { isWebhookPath, logParseFailure } from "./lib/rawLog.js";
import { accountsRouter } from "./routes/accounts.js";
import { adminRouter } from "./routes/admin.js";
import { logsRouter } from "./routes/logs.js";
import { otpRequestsRouter } from "./routes/otpRequests.js";
import { phonesRouter } from "./routes/phones.js";
import { otpsRouter, smsRouter } from "./routes/sms.js";

const app = express();
app.set("trust proxy", true); // behind Hostinger's proxy: log the real client IP
app.use(
  express.json({
    limit: "1mb",
    // Keep the raw text of webhook bodies so even unparseable JSON can be logged.
    verify: (req, _res, buf) => {
      if (isWebhookPath((req as express.Request).originalUrl)) (req as { rawBody?: string }).rawBody = buf.toString("utf8").slice(0, 100_000);
    },
  })
);

// Never cache API responses (they can contain OTPs); basic hardening headers everywhere.
app.use((req, res, next) => {
  res.set({ "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY" });
  if (!req.path.startsWith("/app")) res.set("Cache-Control", "no-store");
  next();
});

app.get("/health", (_req, res) => void res.json({ ok: true }));
// Webhook is reachable at both paths (same Bearer auth); /api/sms is an alias for forwarder apps configured with it.
app.use("/sms", smsRouter);
app.use("/api/sms", smsRouter);
app.use("/api/phones", phonesRouter);
app.use("/api/otps", otpsRouter);
app.use("/api/logs", logsRouter);
app.use("/api/admin", adminRouter);
app.use("/api/accounts", accountsRouter);
app.use("/api/otp-requests", otpRequestsRouter);

// The web UI (built from /web) is served by this same app: one deployment, no CORS.
const here = path.dirname(fileURLToPath(import.meta.url));
const webDist = path.resolve(here, "../web/dist");
if (fs.existsSync(path.join(webDist, "index.html"))) {
  const csp = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'";
  app.use("/app", (_req, res, next) => (res.set("Content-Security-Policy", csp), next()), express.static(webDist));
  app.get("/app/*", (_req, res) => res.sendFile(path.join(webDist, "index.html")));
  app.get("/", (_req, res) => res.redirect("/app/"));
} else {
  console.warn("[server] web/dist not found — UI disabled (API only)");
}

// Malformed JSON etc.
app.use((err: Error & { status?: number }, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const status = err.status && err.status < 500 ? err.status : 500;
  if (isWebhookPath(req.originalUrl)) void logParseFailure(req, status, err.message);
  res.status(status).json({ success: false, message: status === 400 ? "Invalid request body" : "Internal error" });
});

// No top-level await: hosts like Hostinger (LiteSpeed lsnode) load the entry with require(),
// which refuses modules containing top-level await.
async function main() {
  await connectDb();
  app.listen(config.port, () => {
    console.log(`[server] listening on :${config.port}`);
    if (!config.smsApiToken) console.warn("[server] SMS_API_TOKEN unset — /sms/receive returns 503");
    if (!config.apiKey) console.warn("[server] API_KEY unset — /api/* returns 503");
  });
}

main().catch((err) => {
  console.error("[server] failed to start:", err instanceof Error ? err.message : err);
  process.exit(1);
});
