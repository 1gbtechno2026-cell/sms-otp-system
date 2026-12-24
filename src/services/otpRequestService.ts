import { createHash, randomBytes } from "node:crypto";
import { config } from "../config.js";
import { Limiter } from "../lib/rateLimit.js";
import { getDummyHash, verifyPassword } from "../lib/password.js";
import { Account } from "../models/Account.js";
import { OtpMessage } from "../models/OtpMessage.js";
import { OtpRequest } from "../models/OtpRequest.js";

/** Wrong passwords per phone (known or not, so locking never reveals which phones exist). */
export const failures = new Limiter(5, 15 * 60_000);

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export type StartResult =
  | { ok: true; token: string; started_at: Date; expires_at: Date }
  | { ok: false; reason: "invalid" | "locked"; retryAfter?: number };

export async function startOtpRequest(phone: string, password: string, ip: string, since?: Date): Promise<StartResult> {
  if (failures.blocked(phone)) return { ok: false, reason: "locked", retryAfter: failures.retryAfterSec(phone) };

  const account = await Account.findOne({ phone }).lean();
  const good = await verifyPassword(password, account?.passwordHash ?? (await getDummyHash()));
  if (!account || !account.isActive || !good) {
    failures.add(phone);
    return { ok: false, reason: "invalid" };
  }
  failures.clear(phone);
  await Account.updateOne({ phone }, { $set: { lastUsedAt: new Date() } });

  const now = new Date();
  const lookbackFloor = new Date(now.getTime() - config.otpLookbackSeconds * 1000);
  // A caller may say when its own process began, but never earlier than 10 min or later than now.
  const since_at = since ? new Date(Math.min(now.getTime(), Math.max(since.getTime(), now.getTime() - 10 * 60_000))) : lookbackFloor;
  const token = randomBytes(32).toString("base64url");
  const expires_at = new Date(now.getTime() + config.otpRequestTtlMinutes * 60_000);
  await OtpRequest.create({ tokenHash: sha(token), phone, ip, status: "waiting", started_at: now, since_at, expires_at });
  return { ok: true, token, started_at: now, expires_at };
}

export type PollResult =
  | { status: "not_found" }
  | { status: "waiting"; expires_at: Date }
  | { status: "expired" }
  | { status: "received"; delivered: false } // already handed out earlier: shown once only
  | { status: "received"; delivered: true; otp: string; card_last4: string | null; amount: string | null; sender: string; received_at: Date };

export async function pollOtpRequest(token: string): Promise<PollResult> {
  const req = await OtpRequest.findOne({ tokenHash: sha(token) });
  if (!req) return { status: "not_found" };
  if (req.status === "received") return { status: "received", delivered: false };
  if (req.status === "expired" || req.expires_at.getTime() <= Date.now()) {
    if (req.status === "waiting") await OtpRequest.updateOne({ _id: req._id, status: "waiting" }, { $set: { status: "expired" } });
    return { status: "expired" };
  }

  const candidates = await OtpMessage.find({ recipient: req.phone, otp: { $ne: null }, received_at: { $gte: req.since_at } })
    .sort({ received_at: -1 })
    .limit(10)
    .lean();
  for (const c of candidates) {
    try {
      const claimed = await OtpRequest.findOneAndUpdate(
        { _id: req._id, status: "waiting" },
        { $set: { status: "received", consumed_at: new Date(), otp_message_id: c._id } }
      );
      if (!claimed) return { status: "received", delivered: false }; // a parallel poll won
      return { status: "received", delivered: true, otp: c.otp as string, card_last4: c.card_last4, amount: c.amount, sender: c.sender, received_at: c.received_at };
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err; // that OTP already went to another request: try the next
    }
  }
  return { status: "waiting", expires_at: req.expires_at };
}
