import { Router } from "express";
import { z } from "zod";
import { requireAdmin } from "../lib/auth.js";
import { normalizePhone } from "../lib/phone.js";
import { hashPassword } from "../lib/password.js";
import { Account } from "../models/Account.js";
import { Phone } from "../models/Phone.js";
import { deleteAccounts, importRows, listAccounts, MAX_IMPORT_ROWS, rowSchema, upsertAccount } from "../services/accountService.js";
import { badRequest, phoneField } from "./phones.js";
export const accountsRouter = Router();
accountsRouter.use(requireAdmin());
const fail = (res, err, msg) => res.status(500).json({ success: false, message: err instanceof Error ? err.message : msg });
accountsRouter.get("/", async (req, res) => {
    const q = z.object({
        q: z.string().trim().max(64).optional(),
        limit: z.coerce.number().int().min(1).max(5000).default(1000),
        skip: z.coerce.number().int().min(0).default(0),
    }).safeParse(req.query);
    if (!q.success)
        return void badRequest(res, q.error);
    try {
        res.json({ success: true, ...(await listAccounts(q.data.q, q.data.limit, q.data.skip)) });
    }
    catch (err) {
        fail(res, err, "Could not list accounts");
    }
});
/** Bulk import. The browser sends parsed rows in batches; dry_run validates without saving. */
accountsRouter.post("/import", async (req, res) => {
    const body = z.object({
        rows: z.array(z.unknown()).min(1).max(MAX_IMPORT_ROWS),
        row_offset: z.number().int().min(0).default(0),
        dry_run: z.boolean().default(false),
    }).safeParse(req.body);
    if (!body.success)
        return void badRequest(res, body.error);
    try {
        const r = await importRows(body.data.rows, { offset: body.data.row_offset, dryRun: body.data.dry_run });
        res.json({ success: true, dry_run: body.data.dry_run, ...r });
    }
    catch (err) {
        fail(res, err, "Import failed");
    }
});
accountsRouter.post("/", async (req, res) => {
    const parsed = rowSchema.safeParse(req.body);
    if (!parsed.success)
        return void badRequest(res, parsed.error);
    try {
        if (await Account.exists({ phone: parsed.data.phone_no }))
            return void res.status(409).json({ success: false, message: "Account already exists" });
        await upsertAccount(parsed.data);
        res.status(201).json({ success: true, phone: parsed.data.phone_no });
    }
    catch (err) {
        fail(res, err, "Could not create account");
    }
});
const updateBody = z.object({
    password: z.string().min(1).max(128).optional(),
    operator: z.string().trim().min(1).max(32).optional(),
    label: z.string().trim().max(100).optional(),
    isActive: z.boolean().optional(),
});
accountsRouter.put("/:phone", async (req, res) => {
    const phone = phoneField.safeParse(req.params.phone);
    if (!phone.success)
        return void badRequest(res, phone.error);
    const body = updateBody.safeParse(req.body);
    if (!body.success)
        return void badRequest(res, body.error);
    try {
        const account = await Account.findOne({ phone: phone.data });
        if (!account)
            return void res.status(404).json({ success: false, message: "Account not found" });
        const { password, operator, label, isActive } = body.data;
        if (password !== undefined)
            account.passwordHash = await hashPassword(password);
        if (isActive !== undefined)
            account.isActive = isActive;
        await account.save();
        const set = {};
        if (operator !== undefined)
            set.operator = operator.toUpperCase();
        if (label !== undefined)
            set.label = label;
        if (isActive !== undefined)
            set.isActive = isActive;
        if (Object.keys(set).length)
            await Phone.updateOne({ phone: phone.data }, { $set: set });
        res.json({ success: true });
    }
    catch (err) {
        fail(res, err, "Could not update account");
    }
});
accountsRouter.delete("/:phone", async (req, res) => {
    const phone = phoneField.safeParse(req.params.phone);
    if (!phone.success)
        return void badRequest(res, phone.error);
    try {
        res.json({ success: true, deleted: await deleteAccounts([phone.data]) });
    }
    catch (err) {
        fail(res, err, "Could not delete account");
    }
});
accountsRouter.post("/bulk-delete", async (req, res) => {
    const body = z.object({ phones: z.array(z.string()).min(1).max(1000) }).safeParse(req.body);
    if (!body.success)
        return void badRequest(res, body.error);
    try {
        const phones = [...new Set(body.data.phones.map(normalizePhone).filter((p) => /^\d{10}$/.test(p)))];
        res.json({ success: true, deleted: phones.length ? await deleteAccounts(phones) : 0 });
    }
    catch (err) {
        fail(res, err, "Could not delete accounts");
    }
});
