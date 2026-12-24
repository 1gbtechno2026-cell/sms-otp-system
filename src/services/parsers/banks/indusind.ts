import { D } from "../shared.js";
import type { BankParser } from "../types.js";

// "667918 is the One Time Password (OTP) for ECOMM txn of INR 152.00 ... Credit Card ending 4158
//  Reference # ECOM_5276533398459828604. ..."   <- the 19-digit reference must never yield an OTP
export const indusind: BankParser = {
  name: "indusind",
  matches: (sms, sender) => /IndusInd/i.test(sms) || /INDUS/i.test(sender ?? ""),
  otp: [{ why: "indusind-digits-is-the-one-time-password", re: new RegExp(String.raw`^\s*${D}\s+is\s+the\s+One\s+Time\s+Password`, "i") }],
  cardLast4: [{ why: "indusind-card-ending", re: /Card\s+ending\s+(\d{4})(?!\d)/i }],
};
