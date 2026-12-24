import { timingSafeEqual } from "node:crypto";
import { config } from "../config.js";
/** Constant-time compare. Unequal lengths return false without calling timingSafeEqual (it would throw). */
export function safeEqual(given, expected) {
    const a = Buffer.from(given);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
}
const unauthorized = (res) => res.status(401).json({ success: false, message: "Unauthorized" });
/** `Authorization: Bearer <token>` against config[tokenKey]. Never logs the token. */
export function requireBearer(tokenKey, envName = "SMS_API_TOKEN") {
    return (req, res, next) => {
        const expected = config[tokenKey];
        if (!expected) {
            res.status(503).json({ success: false, message: `SMS webhook disabled — set ${envName}` });
            return;
        }
        const header = req.header("authorization") || "";
        const m = /^Bearer\s+(.+)$/i.exec(header);
        if (!m || !safeEqual(m[1].trim(), expected))
            return void unauthorized(res);
        next();
    };
}
/** `x-api-key: <API_KEY>`. */
export function requireApiKey() {
    return (req, res, next) => {
        if (!config.apiKey) {
            res.status(503).json({ success: false, message: "API disabled — set API_KEY" });
            return;
        }
        const key = req.header("x-api-key") || "";
        if (!key || !safeEqual(key, config.apiKey))
            return void unauthorized(res);
        next();
    };
}
