/**
 * Pulling the OTP and the card's last 4 out of a bank SMS.
 *
 * Its own module because the set of banks grows: every provider phrases this
 * differently, so new formats arrive as data, and each one needs a regression
 * test rather than a tweak to a pattern that four other banks depend on.
 *
 * TWO RULES, both learned from real messages:
 *
 * 1. NEVER fall back to "the first 4-8 digit run". Real messages are full of
 *    digit runs that are not the OTP:
 *
 *      RuPay Card 817546****7845 Use OTP 620673      <- 817546 is the card BIN
 *      ... of INR 70900.00 on your ICICI Bank Card    <- 70900 is the amount
 *      Reference # ECOM_5276533398459828604           <- a 19-digit reference
 *      valid for 10 mins                              <- a duration
 *
 *    Pine Labs puts the OTP LAST, after the BIN, so a first-run fallback would
 *    confidently return 817546 and the bank would reject it. Every match here is
 *    anchored to an OTP keyword.
 *
 * 2. The OTP is a STRING, never a number. ICICI sends "059171"; parsed as a
 *    number that becomes 59171 and fails.
 */

import { BANK_PARSERS } from "./parsers/banks/index.js";
import { D } from "./parsers/shared.js";
import type { BankParser, Pattern } from "./parsers/types.js";

/** How a bank might name a one-time password. Extend this, not the patterns. */
const OTP_WORD = String.raw`(?:O\.?T\.?P|One[\s-]*Time[\s-]*(?:Password|Passcode|Pass|Pin|PIN))`;

/**
 * `(?<!\d)` / `(?!\d)` matter more than they look. Without them a 4-8 digit
 * pattern happily matches an 8-digit slice out of the middle of
 * ECOM_5276533398459828604 and returns a plausible-looking wrong OTP.
 */

const OTP_PATTERNS: Pattern[] = [
  {
    // "059171 is the OTP for...", "742161 is your OTP", "964589 is OTP for",
    // "667918 is the One Time Password (OTP) for..."
    why: "digits-then-keyword",
    re: new RegExp(String.raw`${D}\s+is\s+(?:the\s+|your\s+|ur\s+)?${OTP_WORD}`, "i"),
  },
  {
    // "Use OTP 620673", "OTP: 620673", "OTP is 620673", "OTP - 620673".
    //
    // The gap is deliberately tiny. Allowing even ~20 characters here breaks
    // IndusInd: "(OTP) for ECOMM txn of INR 152.00" would put the AMOUNT within
    // reach of the keyword and return 152.00's digits as the code.
    why: "keyword-then-digits",
    re: new RegExp(String.raw`${OTP_WORD}\s*(?:is|:|=|-|->)?\s*${D}`, "i"),
  },
  {
    // "OTP for txn ... is 620673" — keyword and digits separated by a clause,
    // but joined by an explicit "is", which is what makes it safe.
    why: "keyword-clause-is-digits",
    re: new RegExp(String.raw`${OTP_WORD}\b[^.\n]{0,60}?\bis\s+${D}`, "i"),
  },
];

const CARD_PATTERNS: Pattern[] = [
  {
    // A masked PAN: "817546****7845", "4111 **** **** 1111", "XXXX1234".
    // FIRST, because it must beat the generic "card <digits>" rule below — that
    // one would read 817546****7845 as "8175" and be wrong by four digits.
    why: "masked-pan",
    re: /(?:\d[\d\s-]{2,}|[Xx*]{2,})[\s-]*[X*x]{2,}[\s-]*(\d{4})(?!\d)/,
  },
  {
    // "card ending with 8342", "Card ending 4158", "card no. 1234"
    why: "card-ending",
    re: /card\s+(?:no\.?|number|ending|end(?:ing)?\s+with|ending\s+in)\s*(?:with\s+|in\s+)?[X*x]*\s*(\d{4})(?!\d)/i,
  },
  {
    // "ending with 8342" / "ending 4158" without the word "card" adjacent.
    why: "bare-ending",
    re: /end(?:ing)?\s*(?:with|in)?\s*[X*x]*\s*(\d{4})(?!\d)/i,
  },
  {
    // "Card XX8002", "Credit Card 1190" — any card-ish word then the last 4.
    // LAST, as the loosest rule.
    why: "card-then-digits",
    re: /card\s*(?:no\.?|number)?\s*[X*x#]*\s*(\d{4})(?!\d)/i,
  },
];

const AMOUNT_PATTERNS: Pattern[] = [
  { why: "inr-or-rs", re: /\b(?:INR|Rs\.?|₹)\s*([\d,]+(?:\.\d{1,2})?)/i },
];

function first(patterns: Pattern[] | undefined, text: string): { value: string; why: string } | null {
  for (const { why, re } of patterns ?? []) {
    const hit = text.match(re);
    if (hit?.[1]) return { value: hit[1], why };
  }
  return null;
}

export interface ParsedSms {
  /** Which parser claimed the SMS: a bank's name, or "generic". */
  parser: string;
  otp: string | null;
  card_last4: string | null;
  amount: string | null;
  /** Which rule produced each value (for diagnosing a new format without logging the code). */
  otpVia: string | null;
  cardVia: string | null;
}

/** The bank parser that claims this SMS, if any. */
export function detectBank(sms: string, sender?: string): BankParser | undefined {
  return BANK_PARSERS.find((p) => p.matches(sms, sender));
}

/**
 * Parse one SMS. The claiming bank parser's own rules run first; whatever they miss falls back to
 * the generic keyword-anchored rules. There is deliberately NO "any 6-digit run" fallback.
 */
export function parseSms(message: string, sender?: string): ParsedSms {
  const text = String(message || "");
  const bank = detectBank(text, sender);
  const otp = first(bank?.otp, text) ?? first(OTP_PATTERNS, text);
  const card = first(bank?.cardLast4, text) ?? first(CARD_PATTERNS, text);
  const amount = first(bank?.amount, text) ?? first(AMOUNT_PATTERNS, text);
  return {
    parser: bank?.name ?? "generic",
    otp: otp?.value ?? null,
    card_last4: card?.value ?? null,
    amount: amount ? amount.value.replace(/,/g, "") : null,
    otpVia: otp?.why ?? null,
    cardVia: card?.why ?? null,
  };
}

/** The OTP, as sent (always a string: "059171" must keep its zero). Null when no keyword anchors a code. */
export const extractOtp = (message: string, sender?: string) => parseSms(message, sender).otp;
/** Last 4 of the card the SMS is about. */
export const extractCardLast4 = (message: string, sender?: string) => parseSms(message, sender).card_last4;
/** Amount the bank says it is charging, e.g. "INR 70900.00" -> "70900.00". */
export const extractAmount = (message: string, sender?: string) => parseSms(message, sender).amount;
export const explainOtpMatch = (message: string, sender?: string) => parseSms(message, sender).otpVia;
export const explainCardMatch = (message: string, sender?: string) => parseSms(message, sender).cardVia;
