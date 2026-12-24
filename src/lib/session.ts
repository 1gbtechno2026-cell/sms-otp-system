import { createHmac, randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import { config } from "../config.js";
import { safeEqual } from "./auth.js";

const COOKIE = "sms_admin";
const MAX_AGE_S = 8 * 3600;
const secret = config.sessionSecret || randomBytes(32).toString("hex");

const sign = (payload: string) => createHmac("sha256", secret).update(payload).digest("base64url");

function cookies(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.header("cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function startSession(req: Request, res: Response) {
  const payload = Buffer.from(JSON.stringify({ exp: Date.now() + MAX_AGE_S * 1000 })).toString("base64url");
  const token = `${payload}.${sign(payload)}`;
  const secure = req.secure ? "; Secure" : "";
  res.append("Set-Cookie", `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${MAX_AGE_S}${secure}`);
}

export function endSession(res: Response) {
  res.append("Set-Cookie", `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
}

export function hasValidSession(req: Request): boolean {
  const token = cookies(req)[COOKIE];
  if (!token) return false;
  const [payload, sig] = token.split(".");
  if (!payload || !sig || !safeEqual(sig, sign(payload))) return false;
  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString()).exp > Date.now();
  } catch {
    return false;
  }
}
