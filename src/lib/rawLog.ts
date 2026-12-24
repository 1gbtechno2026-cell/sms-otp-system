import type { NextFunction, Request, Response } from "express";
import { config } from "../config.js";
import { RawMessageLog, type RawLogOutcome } from "../models/RawMessageLog.js";
import { safeEqual } from "./auth.js";

const MAX_BODY = 100_000;
const HEADER_ALLOWLIST = ["user-agent", "content-type", "content-length"]; // never Authorization / x-api-key

/** What a route handler tells the log about what it did (set on res.locals.rawLog). */
export interface RawLogExtra {
  parsed?: { sender: string; recipient: string; matched: boolean; operator: string; has_otp: boolean; parser?: string };
  otp_message_id?: unknown;
  error?: string;
}

export const isWebhookPath = (url: string) => /^\/(api\/)?sms\//.test(url);

const cap = (s: string) => (s.length > MAX_BODY ? s.slice(0, MAX_BODY) + "…[truncated]" : s);

function bodyText(req: Request): string | null {
  const raw = (req as Request & { rawBody?: string }).rawBody; // exact text, set in express.json verify
  if (typeof raw === "string") return raw.length ? cap(raw) : null;
  return req.body === undefined ? null : cap(JSON.stringify(req.body));
}

function base(req: Request) {
  const headers: Record<string, string> = {};
  for (const h of HEADER_ALLOWLIST) {
    const v = req.header(h);
    if (v) headers[h] = v;
  }
  return {
    received_at: new Date(),
    path: req.originalUrl.split("?")[0],
    method: req.method,
    ip: req.ip ?? "",
    headers,
    body: bodyText(req),
  };
}

export function outcomeFor(status: number, matched?: boolean): RawLogOutcome {
  if (status >= 200 && status < 300) return matched === false ? "unmatched_phone" : "stored";
  if (status >= 400 && status < 500) return "bad_payload";
  return "error";
}

/**
 * Place AFTER the Bearer check. Writes the entry first (so a crash still leaves a trace), then
 * completes it when the response finishes. A failure to log never affects the webhook.
 */
export function rawLog() {
  return (req: Request, res: Response, next: NextFunction) => {
    const started = Date.now();
    const pending = RawMessageLog.create(base(req)).then((d) => d._id, (err) => {
      console.error("[rawlog] write failed:", err instanceof Error ? err.message : "unknown");
      return null;
    });
    res.on("finish", () => {
      void pending.then(async (id) => {
        if (!id) return;
        const extra = (res.locals.rawLog ?? {}) as RawLogExtra;
        try {
          await RawMessageLog.updateOne(
            { _id: id },
            {
              $set: {
                outcome: outcomeFor(res.statusCode, extra.parsed?.matched),
                http_status: res.statusCode,
                error: extra.error ?? null,
                parsed: extra.parsed ?? null,
                otp_message_id: extra.otp_message_id ?? null,
                duration_ms: Date.now() - started,
              },
            }
          );
        } catch (err) {
          console.error("[rawlog] update failed:", err instanceof Error ? err.message : "unknown");
        }
      });
    });
    next();
  };
}

/**
 * Malformed JSON fails inside express.json, before the router (and its Bearer check) runs.
 * Log it only when the caller presented a valid token, so junk traffic can't fill the collection.
 */
export async function logParseFailure(req: Request, status: number, message: string) {
  const m = /^Bearer\s+(.+)$/i.exec(req.header("authorization") || "");
  if (!config.smsApiToken || !m || !safeEqual(m[1].trim(), config.smsApiToken)) return;
  try {
    await RawMessageLog.create({ ...base(req), outcome: "bad_payload", http_status: status, error: message });
  } catch (err) {
    console.error("[rawlog] write failed:", err instanceof Error ? err.message : "unknown");
  }
}
