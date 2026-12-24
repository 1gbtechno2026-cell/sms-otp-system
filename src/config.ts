import "dotenv/config";

export const config = {
  port: Number(process.env.PORT) || 4000,
  mongoUri: process.env.MONGO_URI || "mongodb://localhost:27017/sms-otp",
  /** Bearer token the Android forwarder sends. Unset => webhook returns 503. */
  smsApiToken: process.env.SMS_API_TOKEN || "",
  /** x-api-key clients send to /api/*. Unset => API returns 503. */
  apiKey: process.env.API_KEY || "",
  /** Opt-in: drop byte-identical webhook retries (unique raw_hash). Default off = full audit trail. */
  webhookDedupe: String(process.env.WEBHOOK_DEDUPE || "false").toLowerCase() === "true",
  /** Raw webhook log retention in days (raw bodies contain OTPs). 0 = keep forever. */
  rawLogTtlDays: Number(process.env.RAW_LOG_TTL_DAYS ?? 30) || 0,
  /** Admin UI login password. Unset => admin login returns 503 (API key still works for scripts). */
  adminPassword: process.env.ADMIN_PASSWORD || "",
  /** Signs the admin session cookie. Unset => a random one per boot (sessions end on restart). */
  sessionSecret: process.env.SESSION_SECRET || "",
  /** An OTP that arrived up to this many seconds BEFORE the lookup started may still be returned. */
  otpLookbackSeconds: Number(process.env.OTP_LOOKBACK_SECONDS ?? 30) || 0,
  otpRequestTtlMinutes: Number(process.env.OTP_REQUEST_TTL_MINUTES) || 5,
  otpRequestIpLimit: Number(process.env.OTP_REQUEST_IP_LIMIT) || 30, // per 10 min
  adminLoginIpLimit: Number(process.env.ADMIN_LOGIN_IP_LIMIT) || 10, // per 15 min
} as const;

export type ConfigKey = keyof typeof config;
