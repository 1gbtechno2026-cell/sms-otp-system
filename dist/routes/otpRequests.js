import { Router } from "express";
import { z } from "zod";
import { config } from "../config.js";
import { Limiter, limitByIp } from "../lib/rateLimit.js";
import { normalizePhone } from "../lib/phone.js";
import { pollOtpRequest, startOtpRequest } from "../services/otpRequestService.js";
import { badRequest } from "./phones.js";
/**
 * Public (no admin login): the phone + its password IS the credential.
 * Used by the "Get OTP" page and by automation.
 */
export const otpRequestsRouter = Router();
const ipLimiter = new Limiter(config.otpRequestIpLimit, 10 * 60_000);
const startBody = z.object({
    phone_no: z.union([z.string(), z.number()]).transform((v) => normalizePhone(String(v))).refine((p) => /^\d{10}$/.test(p), "phone_no must be 10 digits"),
    password: z.string().min(1).max(128),
    /** Optional: when the caller's own process began (ISO). Lets an OTP sent just before this call still be found. */
    since: z.string().refine((s) => !Number.isNaN(Date.parse(s)), "since must be an ISO-8601 timestamp").transform((s) => new Date(s)).optional(),
});
otpRequestsRouter.post("/", limitByIp(ipLimiter), async (req, res) => {
    const body = startBody.safeParse(req.body);
    if (!body.success)
        return void badRequest(res, body.error);
    try {
        const r = await startOtpRequest(body.data.phone_no, body.data.password, req.ip ?? "", body.data.since);
        if (!r.ok && r.reason === "locked") {
            res.set("Retry-After", String(r.retryAfter ?? 900));
            return void res.status(429).json({ success: false, message: "Too many attempts. Try again later." });
        }
        if (!r.ok)
            return void res.status(401).json({ success: false, message: "Invalid phone or password" });
        res.status(201).json({
            success: true,
            token: r.token,
            started_at: r.started_at.toISOString(),
            expires_at: r.expires_at.toISOString(),
            poll_after_ms: 2000,
        });
    }
    catch (err) {
        console.error("[otp-request] start failed:", err instanceof Error ? err.message : "unknown");
        res.status(500).json({ success: false, message: "Could not start request" });
    }
});
/** Poll with the token from POST. The OTP is returned ONCE; later polls say it was already delivered. */
otpRequestsRouter.get("/:token", async (req, res) => {
    const token = req.params.token;
    if (!/^[\w-]{20,100}$/.test(token))
        return void res.status(404).json({ success: false, message: "Not found" });
    try {
        const r = await pollOtpRequest(token);
        if (r.status === "not_found")
            return void res.status(404).json({ success: false, message: "Not found" });
        if (r.status === "waiting")
            return void res.json({ success: true, status: "waiting", expires_at: r.expires_at.toISOString() });
        if (r.status === "expired")
            return void res.json({ success: true, status: "expired" });
        if (!r.delivered)
            return void res.json({ success: true, status: "received", already_delivered: true });
        res.json({
            success: true,
            status: "received",
            otp: r.otp,
            card_last4: r.card_last4,
            amount: r.amount,
            sender: r.sender,
            received_at: r.received_at.toISOString(),
        });
    }
    catch (err) {
        console.error("[otp-request] poll failed:", err instanceof Error ? err.message : "unknown");
        res.status(500).json({ success: false, message: "Could not check request" });
    }
});
