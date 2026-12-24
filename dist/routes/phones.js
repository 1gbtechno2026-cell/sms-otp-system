import { Router } from "express";
import { z } from "zod";
import { requireApiKey } from "../lib/auth.js";
import { normalizePhone } from "../lib/phone.js";
import { Phone } from "../models/Phone.js";
export const phonesRouter = Router();
phonesRouter.use(requireApiKey());
export const phoneField = z
    .string()
    .transform(normalizePhone)
    .refine((p) => /^\d{10}$/.test(p), "phone must be 10 digits");
const registerBody = z.object({
    phone: phoneField,
    operator: z.string().trim().min(1).max(32),
    label: z.string().trim().max(100).optional(),
});
export const badRequest = (res, err) => res.status(400).json({ success: false, message: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
phonesRouter.post("/", async (req, res) => {
    const parsed = registerBody.safeParse(req.body);
    if (!parsed.success)
        return void badRequest(res, parsed.error);
    const { phone, operator, label } = parsed.data;
    try {
        const set = { operator: operator.toUpperCase(), isActive: true };
        if (label !== undefined)
            set.label = label;
        const doc = await Phone.findOneAndUpdate({ phone }, { $set: set, $setOnInsert: { phone } }, { upsert: true, new: true }).lean();
        res.status(201).json({ success: true, phone: doc.phone, operator: doc.operator, label: doc.label });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err instanceof Error ? err.message : "Could not register phone" });
    }
});
phonesRouter.get("/", async (_req, res) => {
    try {
        const rows = await Phone.find().sort({ createdAt: 1 }).lean();
        res.json({
            success: true,
            phones: rows.map((r) => ({ phone: r.phone, operator: r.operator, label: r.label, isActive: r.isActive })),
        });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err instanceof Error ? err.message : "Could not list phones" });
    }
});
phonesRouter.delete("/:phone", async (req, res) => {
    const parsed = phoneField.safeParse(req.params.phone);
    if (!parsed.success)
        return void badRequest(res, parsed.error);
    try {
        await Phone.updateOne({ phone: parsed.data }, { $set: { isActive: false } });
        res.json({ success: true });
    }
    catch (err) {
        res.status(500).json({ success: false, message: err instanceof Error ? err.message : "Could not delete phone" });
    }
});
