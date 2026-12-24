/** Payload-shape + phone normalization tests. No DB. `npm run test:flow` */
import { normalizePhone } from "../lib/phone.js";
import { parsePayload, SmsPayloadError } from "../services/smsService.js";

let failures = 0;
const eq = (label: string, got: unknown, want: unknown) => {
  if (got !== want) { failures++; console.log(`  FAIL ${label}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); }
};

const B = parsePayload({
  subject: "SMS received at the number 87967 23446",
  message: "Incoming - ICICIB (SIM1)<br/>Message: 059171 is the OTP for the transaction of INR 70900.00 on your ICICI Bank Card XX8002. (2026-10-04T10:11:12Z)",
});
eq("B sender", B.sender, "ICICIB");
eq("B recipient", B.recipient, "8796723446");
eq("B message starts", B.message.startsWith("059171"), true);

for (const dash of ["–", "—"]) {
  eq(`dash ${dash}`, parsePayload({ subject: "at the number +91 8796723446", message: `Incoming ${dash} HDFCBK (SIM2) Message: hi` }).sender, "HDFCBK");
}
// The real forwarder template:
//   message: "%t - %s (%c) <br/>Message: %m (%d)"   subject: "You have a new SMS at the number %i"
{
  const t = parsePayload({
    message: "Incoming - ICICIB (SIM1) <br/>Message: 059171 is the OTP for the transaction of INR 70900.00 on your ICICI Bank Card XX8002.\nOTPs are SECRET. (2026-10-04T10:11:12Z)",
    subject: "You have a new SMS at the number 8796723446",
  });
  eq("template sender", t.sender, "ICICIB");
  eq("template recipient", t.recipient, "8796723446");
  eq("template message keeps leading zero + multiline", t.message.startsWith("059171 is the OTP") && t.message.includes("OTPs are SECRET"), true);
  eq("template: +91 number", parsePayload({ subject: "You have a new SMS at the number +918796723446", message: "Incoming - X (SIM2) <br/>Message: hi (d)" }).recipient, "8796723446");
  eq("template: Outgoing MMS", parsePayload({ subject: "You have a new SMS at the number 8796723446", message: "Outgoing MMS - X (SIM1) <br/>Message: hi (d)" }).sender, "X");
}
eq("A sender", parsePayload({ sender: "ICICIB", message: "x" }).sender, "ICICIB");
for (const bad of [null, "str", {}, { message: "x" }, { subject: "s", message: "no pattern" }]) {
  try { parsePayload(bad); failures++; console.log("  FAIL expected throw", JSON.stringify(bad)); }
  catch (e) { eq("error type", e instanceof SmsPayloadError, true); }
}
eq("norm +91", normalizePhone("+91 87967-23446"), "8796723446");
eq("norm 0-prefix", normalizePhone("08796723446"), "8796723446");

console.log(failures ? `FAIL — ${failures}` : "PASS — payload + phone tests");
process.exit(failures ? 1 : 0);
