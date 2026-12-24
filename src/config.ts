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
} as const;

export type ConfigKey = keyof typeof config;
