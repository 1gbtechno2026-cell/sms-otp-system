import type { NextFunction, Request, Response } from "express";

/** In-memory sliding-window counter (single process). Resets on restart. */
export class Limiter {
  private hits = new Map<string, number[]>();
  constructor(readonly max: number, readonly windowMs: number) {
    setInterval(() => this.sweep(), 60_000).unref();
  }
  private live(key: string, now = Date.now()) {
    const arr = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (arr.length) this.hits.set(key, arr);
    else this.hits.delete(key);
    return arr;
  }
  private sweep() { for (const k of [...this.hits.keys()]) this.live(k); }
  add(key: string) { const a = this.live(key); a.push(Date.now()); this.hits.set(key, a); }
  clear(key: string) { this.hits.delete(key); }
  blocked(key: string) { return this.live(key).length >= this.max; }
  retryAfterSec(key: string) {
    const a = this.live(key);
    return a.length ? Math.max(1, Math.ceil((a[0] + this.windowMs - Date.now()) / 1000)) : 1;
  }
}

/** Counts every request from an IP; 429 once over the limit. */
export function limitByIp(limiter: Limiter) {
  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip ?? "?";
    if (limiter.blocked(key)) {
      res.set("Retry-After", String(limiter.retryAfterSec(key)));
      return void res.status(429).json({ success: false, message: "Too many requests. Try again later." });
    }
    limiter.add(key);
    next();
  };
}
