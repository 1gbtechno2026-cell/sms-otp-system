import { Router } from "express";
import { z } from "zod";
import { config } from "../config.js";
import { safeEqual } from "../lib/auth.js";
import { Limiter, limitByIp } from "../lib/rateLimit.js";
import { endSession, hasValidSession, startSession } from "../lib/session.js";
import { badRequest } from "./phones.js";
export const adminRouter = Router();
const loginLimiter = new Limiter(config.adminLoginIpLimit, 15 * 60_000);
adminRouter.post("/login", limitByIp(loginLimiter), (req, res) => {
    if (!config.adminPassword)
        return void res.status(503).json({ success: false, message: "Admin login disabled — set ADMIN_PASSWORD" });
    const parsed = z.object({ password: z.string().min(1).max(256) }).safeParse(req.body);
    if (!parsed.success)
        return void badRequest(res, parsed.error);
    if (!safeEqual(parsed.data.password, config.adminPassword))
        return void res.status(401).json({ success: false, message: "Invalid password" });
    startSession(req, res);
    res.json({ success: true });
});
adminRouter.post("/logout", (_req, res) => {
    endSession(res);
    res.json({ success: true });
});
adminRouter.get("/me", (req, res) => {
    res.json({ success: true, authenticated: hasValidSession(req), loginEnabled: Boolean(config.adminPassword) });
});
