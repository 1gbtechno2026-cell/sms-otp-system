import { createHash } from "node:crypto";
import { config } from "../config.js";
import { normalizePhone } from "../lib/phone.js";
import { OtpMessage } from "../models/OtpMessage.js";
import { Phone } from "../models/Phone.js";
import { parseSms } from "./otpParse.js";

// Dash after Incoming/Outgoing can be - – or —; SIM tag "(SIM1)" follows the sender.
const FORWARDER_PATTERN = /(?:Incoming|Outgoing)(?:\s+MMS)?\s*[-–—]\s*(.*?)\s*\(.*?Message:\s*:?\s*(.*)$/is;
// The device that RECEIVED the SMS is in `subject` ("...at the number 8796723446"); not the bank sender.
const SUBJECT_PHONE_PATTERN = /number\s*(\+?\d[\d\s-]{6,}\d)/i;

export class SmsPayloadError extends Error {}

interface ParsedPayload {
  sender: string;
  recipient: string;
  message: string;
  subject: string;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

export function parsePayload(raw: unknown): ParsedPayload {
  if (!raw || typeof raw !== "object") throw new SmsPayloadError("Unrecognized SMS payload shape");
  const body = raw as Record<string, unknown>;
  const message = str(body.message);
  const subject = str(body.subject);

  // Shape B — forwarder-app wrapped.
  const wrapped = FORWARDER_PATTERN.exec(message);
  if (wrapped) {
    const phoneHit = SUBJECT_PHONE_PATTERN.exec(subject);
    return {
      sender: wrapped[1].trim(),
      recipient: phoneHit ? normalizePhone(phoneHit[1]) : "",
      message: wrapped[2].trim(),
      subject,
    };
  }

  // Shape A — simple. `recipient` is an optional extra (shape A has no device number otherwise).
  const sender = str(body.sender);
  if (sender && message) {
    return { sender: sender.trim(), recipient: normalizePhone(str(body.recipient)), message, subject };
  }
  throw new SmsPayloadError("Unrecognized SMS payload shape");
}

export async function recordIncomingSms(rawBody: unknown) {
  const p = parsePayload(rawBody);
  const row = p.recipient ? await Phone.findOne({ phone: p.recipient, isActive: true }).lean() : null;
  const matched = Boolean(row);
  const operator = row?.operator ?? "";

  const parsed = parseSms(p.message, p.sender);
  const otp = parsed.otp;
  const receivedAt = new Date();
  const complete_message = JSON.stringify(rawBody);

  const doc: Record<string, unknown> = {
    sender: p.sender,
    recipient: p.recipient,
    operator,
    message: p.message,
    otp,
    card_last4: parsed.card_last4,
    amount: parsed.amount,
    parser: parsed.parser,
    matched,
    complete_message,
    received_at: receivedAt,
  };
  if (config.webhookDedupe) {
    doc.raw_hash = createHash("sha256").update(`${p.sender}\n${p.message}\n${p.subject}`).digest("hex");
  }

  let otpMessageId: unknown = null;
  try {
    otpMessageId = (await OtpMessage.create(doc))._id;
  } catch (err) {
    if ((err as { code?: number }).code !== 11000) throw err;
    console.log(`[sms] duplicate ignored phone=…${p.recipient.slice(-4)}`);
  }

  // Never log the OTP value, only whether one was found.
  console.log(`[sms] otp=${otp ? "yes" : "no"} phone=…${p.recipient.slice(-4)} matched=${matched} operator=${operator || "-"}`);
  return {
    matched,
    operator,
    receivedAt,
    otpMessageId,
    summary: { sender: p.sender, recipient: p.recipient, matched, operator, has_otp: Boolean(otp), parser: parsed.parser },
  };
}

export interface QueryOtpsInput {
  phone: string;
  since: Date;
  operator?: string;
  limit?: number;
  onlyWithOtp?: boolean;
}

/**
 * Returns rows for `phone` received at/after `since`, newest first.
 * Design choice: rows are returned REGARDLESS of whether the phone is registered (auditability);
 * each item carries `matched` so callers can tell. Operator mismatch => empty list, not an error.
 */
export async function queryOtps(q: QueryOtpsInput) {
  const phoneRow = await Phone.findOne({ phone: q.phone }).lean();
  const phoneOperator = phoneRow?.operator ?? "";

  const empty = { operator: phoneOperator, otps: [] as unknown[] };
  if (q.operator && phoneRow && phoneRow.operator !== q.operator) return empty;

  const filter: Record<string, unknown> = { recipient: q.phone, received_at: { $gte: q.since } };
  if (q.operator) filter.operator = q.operator;
  if (q.onlyWithOtp !== false) filter.otp = { $ne: null };

  const docs = await OtpMessage.find(filter)
    .sort({ received_at: -1 })
    .limit(Math.min(q.limit ?? 20, 100))
    .lean();

  return {
    operator: phoneOperator,
    otps: docs.map((d) => ({
      otp: d.otp,
      card_last4: d.card_last4,
      amount: d.amount,
      sender: d.sender,
      matched: d.matched,
      received_at: d.received_at.toISOString(),
    })),
  };
}
