import { D } from "../shared.js";
import type { BankParser } from "../types.js";

// "742161 is your OTP for your transaction on you Transcorp card ending with 8342. ..."
// "990015 is your OTP for your transaction on Transcorp. Dont share ..."   (no card, no amount)
export const transcorp: BankParser = {
  name: "transcorp",
  matches: (sms, sender) => /Transcorp/i.test(sms) || /TRANSC/i.test(sender ?? ""),
  otp: [{ why: "transcorp-digits-is-your-otp", re: new RegExp(String.raw`^\s*${D}\s+is\s+your\s+OTP`, "i") }],
  cardLast4: [{ why: "transcorp-card-ending-with", re: /card\s+ending\s+with\s+(\d{4})(?!\d)/i }],
};
