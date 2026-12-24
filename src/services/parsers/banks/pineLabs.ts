import { D } from "../shared.js";
import type { BankParser } from "../types.js";

// "... using RuPay Card 817546****7845 Use OTP 620673 . Please do not share ... - Pine Labs"
// The OTP comes AFTER the card BIN (817546), which itself looks like a 6-digit OTP.
export const pineLabs: BankParser = {
  name: "pine-labs",
  matches: (sms, sender) => /Pine\s*Labs/i.test(sms) || /PINE/i.test(sender ?? ""),
  otp: [{ why: "pine-use-otp", re: new RegExp(String.raw`Use\s+OTP\s+${D}`, "i") }],
  cardLast4: [{ why: "pine-masked-pan", re: /\d{4,6}\s?\*{2,}\s?(\d{4})(?!\d)/ }],
};
