import { D } from "../shared.js";
import type { BankParser } from "../types.js";

// "059171 is the OTP for the transaction of INR 70900.00 on your ICICI Bank Card XX8002."
export const icici: BankParser = {
  name: "icici",
  matches: (sms, sender) => /ICICI/i.test(sender ?? "") || /ICICI/i.test(sms),
  otp: [{ why: "icici-digits-is-the-otp", re: new RegExp(String.raw`^\s*${D}\s+is\s+the\s+OTP`, "i") }],
  cardLast4: [{ why: "icici-card-XX", re: /Card\s+XX(\d{4})(?!\d)/i }],
};
