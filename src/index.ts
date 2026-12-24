import express from "express";
import { config } from "./config.js";
import { connectDb } from "./db.js";
import { phonesRouter } from "./routes/phones.js";
import { otpsRouter, smsRouter } from "./routes/sms.js";

const app = express();
app.use(express.json({ limit: "1mb" }));

app.get("/health", (_req, res) => void res.json({ ok: true }));
// Webhook is reachable at both paths (same Bearer auth); /api/sms is an alias for forwarder apps configured with it.
app.use("/sms", smsRouter);
app.use("/api/sms", smsRouter);
app.use("/api/phones", phonesRouter);
app.use("/api/otps", otpsRouter);

// Malformed JSON etc.
app.use((err: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const status = err.status && err.status < 500 ? err.status : 500;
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
