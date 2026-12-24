/** In-memory sliding-window counter (single process). Resets on restart. */
export class Limiter {
    max;
    windowMs;
    hits = new Map();
    constructor(max, windowMs) {
        this.max = max;
        this.windowMs = windowMs;
        setInterval(() => this.sweep(), 60_000).unref();
    }
    live(key, now = Date.now()) {
        const arr = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
        if (arr.length)
            this.hits.set(key, arr);
        else
            this.hits.delete(key);
        return arr;
    }
    sweep() { for (const k of [...this.hits.keys()])
        this.live(k); }
    add(key) { const a = this.live(key); a.push(Date.now()); this.hits.set(key, a); }
    clear(key) { this.hits.delete(key); }
    blocked(key) { return this.live(key).length >= this.max; }
    retryAfterSec(key) {
        const a = this.live(key);
        return a.length ? Math.max(1, Math.ceil((a[0] + this.windowMs - Date.now()) / 1000)) : 1;
    }
}
/** Counts every request from an IP; 429 once over the limit. */
export function limitByIp(limiter) {
    return (req, res, next) => {
        const key = req.ip ?? "?";
        if (limiter.blocked(key)) {
            res.set("Retry-After", String(limiter.retryAfterSec(key)));
            return void res.status(429).json({ success: false, message: "Too many requests. Try again later." });
        }
        limiter.add(key);
        next();
    };
}
