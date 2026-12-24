import { D } from "../shared.js";
import type { BankParser } from "../types.js";

// "964589 is OTP for txn of INR 152.00 at FLIPKART I on RBL Bank Credit Card 1190. ..."
// The card is a bare "Credit Card 1190": no XX, no "ending".
export const rbl: BankParser = {
  name: "rbl",
  matches: (sms, sender) => /\bRBL\b/i.test(sms) || /RBL/i.test(sender ?? ""),
  otp: [{ why: "rbl-digits-is-otp-for", re: new RegExp(String.raw`^\s*${D}\s+is\s+OTP\s+for`, "i") }],
  cardLast4: [{ why: "rbl-credit-card-digits", re: /Credit\s+Card\s+(\d{4})(?!\d)/i }],
};
