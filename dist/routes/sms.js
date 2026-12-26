import { Router } from "express";
import { z } from "zod";
import { requireApiKey, requireBearer } from "../lib/auth.js";
import { rawLog } from "../lib/rawLog.js";
import { queryOtps, recordIncomingSms, SmsPayloadError } from "../services/smsService.js";
import { OtpMessage } from "../models/OtpMessage.js";
import { badRequest, phoneField } from "./phones.js";
/** Mounted at /sms — Bearer-authenticated webhook for the Android forwarder. */
export const smsRouter = Router();
smsRouter.use(requireBearer("smsApiToken"));
smsRouter.use(rawLog()); // every authenticated request is kept in raw_message_logs
smsRouter.post("/receive", async (req, res) => {
    try {
        const r = await recordIncomingSms(req.body);
        res.locals.rawLog = { parsed: r.summary, otp_message_id: r.otpMessageId };
        res.json({ success: true, matched: r.matched, operator: r.operator, receivedAt: r.receivedAt.toISOString() });
    }
    catch (err) {
        res.locals.rawLog = { error: err instanceof Error ? err.message : "unknown" };
        if (err instanceof SmsPayloadError)
            return void res.status(400).json({ success: false, message: err.message });
        console.error("[sms] receive failed:", err instanceof Error ? err.message : "unknown");
        res.status(500).json({ success: false, message: err instanceof Error ? err.message : "Could not record SMS" });
    }
});
const otpsQuery = z.object({
    phone: phoneField,
    since: z
        .string()
        .refine((s) => /^\d{4}-\d{2}-\d{2}T/.test(s) && !Number.isNaN(Date.parse(s)), "since must be an ISO-8601 timestamp")
        .transform((s) => new Date(s)),
    operator: z.string().trim().min(1).max(32).transform((s) => s.toUpperCase()).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    onlyWithOtp: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
});
/** Mounted at /api/otps — API-key-authenticated lookup. */
export const otpsRouter = Router();
otpsRouter.use(requireApiKey());
const recentQuery = z.object({
    since: otpsQuery.shape.since,
    limit: z.coerce.number().int().min(1).max(500).default(300),
});
/** GET /api/otps/recent — OTPs of ALL numbers since a time, in one call (one poller can serve many clients). */
otpsRouter.get("/recent", async (req, res) => {
    const parsed = recentQuery.safeParse(req.query);
    if (!parsed.success)
        return void badRequest(res, parsed.error);
    try {
        const q = parsed.data;
        const docs = await OtpMessage.find({ received_at: { $gte: q.since }, otp: { $ne: null } })
            .sort({ received_at: -1 }).limit(q.limit).lean();
        const otps = docs.map((d) => ({ phone: d.recipient, otp: d.otp, sender: d.sender, received_at: d.received_at.toISOString() }));
        res.json({ success: true, since: q.since.toISOString(), count: otps.length, otps });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err instanceof Error ? err.message : "Could not query OTPs" });
    }
});
otpsRouter.get("/", async (req, res) => {
    const parsed = otpsQuery.safeParse(req.query);
    if (!parsed.success)
        return void badRequest(res, parsed.error);
    try {
        const q = parsed.data;
        const { operator, otps } = await queryOtps(q);
        res.json({ success: true, phone: q.phone, operator, since: q.since.toISOString(), count: otps.length, otps });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err instanceof Error ? err.message : "Could not query OTPs" });
    }
});
