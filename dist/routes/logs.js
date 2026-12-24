import { Router } from "express";
import { z } from "zod";
import { requireApiKey } from "../lib/auth.js";
import { RawMessageLog } from "../models/RawMessageLog.js";
import { badRequest, phoneField } from "./phones.js";
export const logsRouter = Router();
logsRouter.use(requireApiKey());
const iso = z
    .string()
    .refine((s) => /^\d{4}-\d{2}-\d{2}T/.test(s) && !Number.isNaN(Date.parse(s)), "must be an ISO-8601 timestamp")
    .transform((s) => new Date(s));
const query = z.object({
    since: iso.optional(),
    before: iso.optional(), // pagination cursor: pass the previous response's next_before
    phone: phoneField.optional(),
    outcome: z.enum(["stored", "unmatched_phone", "bad_payload", "error", "received"]).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
});
/** Every request the forwarder sent, newest first. Bodies contain OTPs: keep the API key private. */
logsRouter.get("/", async (req, res) => {
    const parsed = query.safeParse(req.query);
    if (!parsed.success)
        return void badRequest(res, parsed.error);
    const q = parsed.data;
    try {
        const filter = {};
        const range = {};
        if (q.since)
            range.$gte = q.since;
        if (q.before)
            range.$lt = q.before;
        if (Object.keys(range).length)
            filter.received_at = range;
        if (q.phone)
            filter["parsed.recipient"] = q.phone;
        if (q.outcome)
            filter.outcome = q.outcome;
        const rows = await RawMessageLog.find(filter).sort({ received_at: -1 }).limit(q.limit).lean();
        const logs = rows.map((r) => ({
            id: String(r._id),
            received_at: r.received_at.toISOString(),
            path: r.path,
            outcome: r.outcome,
            http_status: r.http_status,
            error: r.error,
            parsed: r.parsed,
            otp_message_id: r.otp_message_id ? String(r.otp_message_id) : null,
            ip: r.ip,
            headers: r.headers,
            body: r.body,
            duration_ms: r.duration_ms,
        }));
        res.json({
            success: true,
            count: logs.length,
            next_before: logs.length === q.limit ? logs[logs.length - 1].received_at : null,
            logs,
        });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err instanceof Error ? err.message : "Could not read logs" });
    }
});
