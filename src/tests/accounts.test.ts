/**
 * Accounts (CSV/Excel import + CRUD), admin sessions, and the phone+password -> OTP flow.
 * Own server + own throwaway DB, so it can run next to api.test.ts.   npm test
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import mongoose from "mongoose";
import { hashPassword, verifyPassword } from "../lib/password.js";
import { Limiter } from "../lib/rateLimit.js";
import { validateRows } from "../services/accountService.js";

const MONGO = (process.env.TEST_MONGO_URI || "mongodb://127.0.0.1:27099/sms-otp-apitest").replace(/\/[^/?]+(\?|$)/, "/sms-otp-accounts-test$1");
const TOKEN = "t-webhook", KEY = "t-api-key", ADMIN = "t-admin-pass";
const PORT = 4096;
const BASE = `http://127.0.0.1:${PORT}`;

function startServer(port: number, env: Record<string, string> = {}): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["tsx", "src/index.ts"], {
      env: { ...process.env, PORT: String(port), MONGO_URI: MONGO, SMS_API_TOKEN: TOKEN, API_KEY: KEY, ADMIN_PASSWORD: ADMIN, SESSION_SECRET: "s".repeat(32), OTP_REQUEST_IP_LIMIT: "1000", ADMIN_LOGIN_IP_LIMIT: "1000", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    const t = setTimeout(() => reject(new Error("server start timeout:\n" + out)), 20000);
    child.stdout!.on("data", (b) => { out += b; if (out.includes("listening")) { clearTimeout(t); resolve(child); } });
    child.stderr!.on("data", (b) => (out += b));
    child.on("exit", (c) => { clearTimeout(t); reject(new Error(`server exited ${c}:\n${out}`)); });
  });
}
const stop = (c?: ChildProcess) => c?.removeAllListeners("exit") && c.kill();

const call = (path: string, init: RequestInit & { base?: string } = {}) => fetch((init.base ?? BASE) + path, init);
const json = (body: unknown, extra: Record<string, string> = {}) => ({ body: JSON.stringify(body), headers: { "content-type": "application/json", ...extra } });
const admin = { "x-api-key": KEY };
const post = (path: string, body: unknown, headers: Record<string, string> = {}) => call(path, { method: "POST", ...json(body, headers) });
const get = (path: string, headers: Record<string, string> = {}) => call(path, { headers });
const hook = (num: string, message: string) =>
  post("/sms/receive", { subject: `You have a new SMS at the number ${num}`, message: `Incoming - ICICIB (SIM1) <br/>Message: ${message}` }, { authorization: `Bearer ${TOKEN}` });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const OTP_SMS = (otp: string) => `${otp} is the OTP for the transaction of INR 70900.00 on your ICICI Bank Card XX8002.`;
const addAccount = (phone: string, password = "pw-" + phone, extra: object = {}) => post("/api/accounts", { phone_no: phone, password, ...extra }, admin);
const lookup = (phone: string, password: string, extra: object = {}) => post("/api/otp-requests", { phone_no: phone, password, ...extra });
const poll = async (token: string) => (await get(`/api/otp-requests/${token}`)).json() as Promise<any>;
async function pollUntil(token: string, status: string, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const j = await poll(token);
    if (j.status === status || Date.now() > end) return j;
    await sleep(100);
  }
}

let server: ChildProcess;
before(async () => {
  await mongoose.connect(MONGO);
  await mongoose.connection.dropDatabase();
  server = await startServer(PORT);
});
after(async () => {
  stop(server);
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

describe("password hashing", () => {
  it("verifies the right password, rejects wrong/malformed, and salts every hash", async () => {
    const h = await hashPassword("S3cret pass ");
    assert.ok(h.startsWith("scrypt$"));
    assert.ok(!h.includes("S3cret"));
    assert.equal(await verifyPassword("S3cret pass ", h), true);
    assert.equal(await verifyPassword("S3cret pass", h), false); // trailing space matters
    assert.equal(await verifyPassword("x", "garbage"), false);
    assert.notEqual(h, await hashPassword("S3cret pass "));
  });
});

describe("rate limiter", () => {
  it("blocks after max inside the window and clears", () => {
    const l = new Limiter(3, 60_000);
    for (let i = 0; i < 3; i++) { assert.equal(l.blocked("k"), false); l.add("k"); }
    assert.equal(l.blocked("k"), true);
    assert.equal(l.blocked("other"), false);
    l.clear("k");
    assert.equal(l.blocked("k"), false);
  });
});

describe("row validation (what an uploaded CSV/Excel row must satisfy)", () => {
  it("normalizes phones, keeps passwords untouched, uppercases operator, accepts Excel numbers", () => {
    const { valid, rejected } = validateRows([
      { phone_no: "+91 87967-23446", password: "  keep spaces  ", operator: "jio", label: " L " },
      { phone_no: 9876543210, password: 123456 },
    ]);
    assert.equal(rejected.length, 0);
    assert.deepEqual(valid[0], { phone_no: "8796723446", password: "  keep spaces  ", operator: "JIO", label: "L" });
    assert.equal(valid[1].password, "123456");
  });
  it("rejects bad phone, empty/too-long password, duplicates — with file row numbers", () => {
    const { valid, rejected } = validateRows([
      { phone_no: "123", password: "x" },
      { phone_no: "9000000010", password: "" },
      { phone_no: "9000000011", password: "x".repeat(129) },
      { phone_no: "9000000012", password: "ok" },
      { phone_no: "9000000012", password: "dup" },
      { phone_no: "9000000013", password: "ok", operator: "x".repeat(33) },
    ], 0);
    assert.equal(valid.length, 1);
    assert.deepEqual(rejected.map((r) => r.row), [2, 3, 4, 6, 7]); // header is row 1
    assert.match(rejected[3].error, /duplicate/);
  });
  it("row numbers continue across batches via offset", () => {
    assert.equal(validateRows([{ phone_no: "1", password: "x" }], 100).rejected[0].row, 102);
  });
});

describe("admin login + sessions", () => {
  let cookie = "";
  it("wrong password 401, no cookie", async () => {
    const r = await post("/api/admin/login", { password: "nope" });
    assert.equal(r.status, 401);
    assert.equal(r.headers.get("set-cookie"), null);
  });
  it("correct password sets an HttpOnly SameSite=Strict cookie", async () => {
    const r = await post("/api/admin/login", { password: ADMIN });
    assert.equal(r.status, 200);
    const sc = r.headers.get("set-cookie")!;
    assert.match(sc, /HttpOnly/);
    assert.match(sc, /SameSite=Strict/);
    cookie = sc.split(";")[0];
  });
  it("cookie unlocks admin APIs; no cookie and no key does not; x-api-key still works", async () => {
    assert.equal((await get("/api/accounts", { cookie })).status, 200);
    assert.equal((await get("/api/accounts")).status, 401);
    assert.equal((await get("/api/accounts", admin)).status, 200);
    assert.equal((await get("/api/phones", { cookie })).status, 200); // existing admin routes accept the session too
    assert.equal(((await (await get("/api/admin/me", { cookie })).json()) as any).authenticated, true);
    assert.equal(((await (await get("/api/admin/me")).json()) as any).authenticated, false);
  });
  it("a forged or tampered cookie is rejected", async () => {
    const tampered = cookie.slice(0, -3) + (cookie.endsWith("aaa") ? "bbb" : "aaa");
    assert.equal((await get("/api/accounts", { cookie: tampered })).status, 401);
    assert.equal((await get("/api/accounts", { cookie: "sms_admin=e30.x" })).status, 401);
  });
  it("logout clears the cookie", async () => {
    const r = await post("/api/admin/logout", {}, { cookie });
    assert.match(r.headers.get("set-cookie")!, /Max-Age=0/);
  });
});

describe("accounts import + CRUD", () => {
  it("requires admin", async () => {
    assert.equal((await post("/api/accounts/import", { rows: [{ phone_no: "9100000001", password: "x" }] })).status, 401);
    assert.equal((await get("/api/accounts")).status, 401);
  });
  it("dry run validates and reports, but saves nothing", async () => {
    const r = await post("/api/accounts/import", { dry_run: true, rows: [{ phone_no: "9100000001", password: "a" }, { phone_no: "bad", password: "b" }] }, admin);
    const j = (await r.json()) as any;
    assert.equal(j.valid, 1);
    assert.equal(j.created, 1);
    assert.equal(j.rejected.length, 1);
    assert.equal(j.rejected[0].row, 3);
    assert.equal(((await (await get("/api/accounts?q=9100000001", admin)).json()) as any).total, 0);
  });
  it("import creates accounts + phones rows; re-import updates; operator defaults to UNKNOWN", async () => {
    const rows = [{ phone_no: "9100000001", password: "a1" }, { phone_no: "9100000002", password: "b2", operator: "airtel", label: "Second" }];
    const j1 = (await (await post("/api/accounts/import", { rows }, admin)).json()) as any;
    assert.deepEqual([j1.created, j1.updated, j1.rejected.length], [2, 0, 0]);
    const j2 = (await (await post("/api/accounts/import", { rows }, admin)).json()) as any;
    assert.deepEqual([j2.created, j2.updated], [0, 2]);
    const ph = (await (await get("/api/phones", admin)).json()) as any;
    assert.equal(ph.phones.find((p: any) => p.phone === "9100000001").operator, "UNKNOWN");
    assert.equal(ph.phones.find((p: any) => p.phone === "9100000002").operator, "AIRTEL");
  });
  it("re-import without operator keeps an existing operator", async () => {
    await post("/api/accounts/import", { rows: [{ phone_no: "9100000002", password: "b2" }] }, admin);
    const ph = (await (await get("/api/phones", admin)).json()) as any;
    assert.equal(ph.phones.find((p: any) => p.phone === "9100000002").operator, "AIRTEL");
  });
  it("rejects empty and oversize batches (400)", async () => {
    assert.equal((await post("/api/accounts/import", { rows: [] }, admin)).status, 400);
    const rows = Array.from({ length: 501 }, (_, i) => ({ phone_no: String(9200000000 + i), password: "x" }));
    assert.equal((await post("/api/accounts/import", { rows }, admin)).status, 400);
  });
  it("list never exposes passwords or hashes, and the DB holds no plaintext", async () => {
    await addAccount("9100000003", "plain-text-pw-xyz");
    const raw = await (await get("/api/accounts", admin)).text();
    assert.ok(!/passwordHash|plain-text-pw-xyz|"password"/.test(raw));
    const doc = await mongoose.connection.collection("accounts").findOne({ phone: "9100000003" });
    assert.ok(!JSON.stringify(doc).includes("plain-text-pw-xyz"));
    assert.ok(doc!.passwordHash.startsWith("scrypt$"));
  });
  it("search filters; pagination limit works", async () => {
    const s = (await (await get("/api/accounts?q=Second", admin)).json()) as any;
    assert.deepEqual(s.accounts.map((a: any) => a.phone), ["9100000002"]);
    assert.equal(((await (await get("/api/accounts?limit=1", admin)).json()) as any).accounts.length, 1);
    assert.equal((await get("/api/accounts?limit=0", admin)).status, 400);
  });
  it("POST: validates, and 409 on duplicate", async () => {
    assert.equal((await addAccount("9100000004")).status, 201);
    assert.equal((await addAccount("9100000004")).status, 409);
    assert.equal((await post("/api/accounts", { phone_no: "12", password: "x" }, admin)).status, 400);
  });
  it("PUT: updates operator/label/password; unknown phone 404", async () => {
    await addAccount("9100000005", "old-pw");
    const put = (phone: string, body: object) => call(`/api/accounts/${phone}`, { method: "PUT", ...json(body, admin) });
    assert.equal((await put("9100000005", { operator: "vi", label: "Edited", password: "new-pw" })).status, 200);
    const row = ((await (await get("/api/accounts?q=Edited", admin)).json()) as any).accounts[0];
    assert.deepEqual([row.operator, row.label], ["VI", "Edited"]);
    assert.equal((await lookup("9100000005", "old-pw")).status, 401);
    assert.equal((await lookup("9100000005", "new-pw")).status, 201);
    assert.equal((await put("9199999999", { label: "x" })).status, 404);
    assert.equal((await put("9100000005", { password: "" })).status, 400);
  });
  it("PUT isActive:false blocks lookups; true restores them", async () => {
    await addAccount("9100000006", "pw6");
    const put = (body: object) => call("/api/accounts/9100000006", { method: "PUT", ...json(body, admin) });
    await put({ isActive: false });
    assert.equal((await lookup("9100000006", "pw6")).status, 401);
    await put({ isActive: true });
    assert.equal((await lookup("9100000006", "pw6")).status, 201);
  });
  it("DELETE removes the account and deactivates its phone; bulk delete works", async () => {
    await addAccount("9100000007", "pw7");
    const d = (await (await call("/api/accounts/9100000007", { method: "DELETE", headers: admin })).json()) as any;
    assert.equal(d.deleted, 1);
    assert.equal((await lookup("9100000007", "pw7")).status, 401);
    const ph = (await (await get("/api/phones", admin)).json()) as any;
    assert.equal(ph.phones.find((p: any) => p.phone === "9100000007").isActive, false);
    await addAccount("9100000008"); await addAccount("9100000009");
    const b = (await (await post("/api/accounts/bulk-delete", { phones: ["9100000008", "+91 91000-00009", "bad"] }, admin)).json()) as any;
    assert.equal(b.deleted, 2);
    assert.equal((await call("/api/accounts/12", { method: "DELETE", headers: admin })).status, 400);
  });
});

describe("phone + password -> OTP", () => {
  it("wrong password and unknown phone give the identical 401 (no account enumeration)", async () => {
    await addAccount("9300000001", "right");
    const a = await lookup("9300000001", "wrong");
    const b = await lookup("9300000999", "wrong");
    assert.equal(a.status, 401);
    assert.equal(b.status, 401);
    assert.equal(await a.text(), await b.text());
  });
  it("validates input (400)", async () => {
    assert.equal((await post("/api/otp-requests", { phone_no: "12", password: "x" })).status, 400);
    assert.equal((await post("/api/otp-requests", { phone_no: "9300000001" })).status, 400);
  });
  it("full flow: correct login -> waiting -> SMS arrives -> OTP delivered ONCE, leading zero kept", async () => {
    await addAccount("9300000002", "pw2");
    const r = await lookup("9300000002", "pw2");
    assert.equal(r.status, 201);
    const { token, expires_at } = (await r.json()) as any;
    assert.ok(token.length >= 40);
    assert.ok(Date.parse(expires_at) > Date.now());
    assert.equal((await poll(token)).status, "waiting");

    await hook("9300000002", OTP_SMS("059171"));
    const got = await pollUntil(token, "received");
    assert.equal(got.status, "received");
    assert.equal(got.otp, "059171");
    assert.equal(got.card_last4, "8002");
    assert.equal(got.amount, "70900.00");
    assert.equal(got.sender, "ICICIB");

    const again = await poll(token);
    assert.equal(again.status, "received");
    assert.equal(again.already_delivered, true);
    assert.equal(again.otp, undefined); // shown once
  });
  it("only the right phone's SMS is returned", async () => {
    await addAccount("9300000003", "pw3");
    const { token } = (await (await lookup("9300000003", "pw3")).json()) as any;
    await hook("9300000099", OTP_SMS("222222")); // someone else's phone
    await sleep(300);
    assert.equal((await poll(token)).status, "waiting");
  });
  it("an OTP from before the lookback window is ignored", async () => {
    await addAccount("9300000004", "pw4");
    await mongoose.connection.collection("otp_messages").insertOne({
      sender: "OLD", recipient: "9300000004", operator: "", message: "x", otp: "111111", card_last4: null, amount: null,
      matched: true, complete_message: "{}", received_at: new Date(Date.now() - 5 * 60_000),
    });
    const { token } = (await (await lookup("9300000004", "pw4")).json()) as any;
    await sleep(300);
    assert.equal((await poll(token)).status, "waiting");
  });
  it("an OTP that arrived just before the lookup (inside the lookback) is found", async () => {
    await addAccount("9300000005", "pw5");
    await hook("9300000005", OTP_SMS("333444"));
    const { token } = (await (await lookup("9300000005", "pw5")).json()) as any;
    assert.equal((await pollUntil(token, "received")).otp, "333444");
  });
  it("`since` lets a caller exclude an earlier OTP", async () => {
    await addAccount("9300000006", "pw6");
    await hook("9300000006", OTP_SMS("555666"));
    await sleep(50);
    const { token } = (await (await lookup("9300000006", "pw6", { since: new Date().toISOString() })).json()) as any;
    await sleep(300);
    assert.equal((await poll(token)).status, "waiting");
    await hook("9300000006", OTP_SMS("777888"));
    assert.equal((await pollUntil(token, "received")).otp, "777888");
  });
  it("one OTP can never be handed to two lookups, even when they race", async () => {
    await addAccount("9300000007", "pw7");
    const t1 = ((await (await lookup("9300000007", "pw7")).json()) as any).token;
    const t2 = ((await (await lookup("9300000007", "pw7")).json()) as any).token;
    await hook("9300000007", OTP_SMS("999000"));
    await sleep(200);
    const [a, b] = await Promise.all([poll(t1), poll(t2)]);
    const delivered = [a, b].filter((x) => x.otp === "999000");
    assert.equal(delivered.length, 1);
    assert.equal([a, b].filter((x) => x.status === "waiting").length, 1);
  });
  it("two simultaneous polls of the SAME request deliver the OTP once", async () => {
    await addAccount("9300000008", "pw8");
    const { token } = (await (await lookup("9300000008", "pw8")).json()) as any;
    await hook("9300000008", OTP_SMS("121212"));
    const res = await Promise.all([poll(token), poll(token), poll(token)]);
    assert.equal(res.filter((x) => x.otp === "121212").length, 1);
  });
  it("an expired request reports expired and never returns an OTP", async () => {
    await addAccount("9300000009", "pw9");
    const { token } = (await (await lookup("9300000009", "pw9")).json()) as any;
    await mongoose.connection.collection("otp_requests").updateOne({ phone: "9300000009" }, { $set: { expires_at: new Date(Date.now() - 1000) } });
    await hook("9300000009", OTP_SMS("343434"));
    assert.equal((await poll(token)).status, "expired");
  });
  it("bad / unknown tokens are 404", async () => {
    assert.equal((await get("/api/otp-requests/short")).status, 404);
    assert.equal((await get("/api/otp-requests/" + "a".repeat(43))).status, 404);
  });
  it("5 wrong passwords lock the phone (even for the right password); other phones unaffected; unknown phones lock the same way", async () => {
    await addAccount("9300000010", "good");
    await addAccount("9300000011", "good");
    for (let i = 0; i < 5; i++) assert.equal((await lookup("9300000010", "bad" + i)).status, 401);
    const locked = await lookup("9300000010", "good");
    assert.equal(locked.status, 429);
    assert.ok(Number(locked.headers.get("retry-after")) > 0);
    assert.equal((await lookup("9300000011", "good")).status, 201);
    for (let i = 0; i < 5; i++) await lookup("9300000998", "x");
    assert.equal((await lookup("9300000998", "x")).status, 429);
  });
  it("a successful login resets the failure count", async () => {
    await addAccount("9300000012", "good");
    for (let i = 0; i < 4; i++) await lookup("9300000012", "bad");
    assert.equal((await lookup("9300000012", "good")).status, 201);
    for (let i = 0; i < 4; i++) assert.equal((await lookup("9300000012", "bad")).status, 401);
  });
  it("the audit record holds no OTP value and no password", async () => {
    const docs = await mongoose.connection.collection("otp_requests").find({ phone: "9300000002" }).toArray();
    const s = JSON.stringify(docs);
    assert.ok(!s.includes("059171") && !s.includes("pw2"));
    assert.equal(docs[0].status, "received");
    assert.ok(docs[0].otp_message_id);
  });
});

describe("rate limits per IP", () => {
  it("OTP lookups and admin logins return 429 over the limit", async () => {
    const p = 4095;
    const s = await startServer(p, { OTP_REQUEST_IP_LIMIT: "3", ADMIN_LOGIN_IP_LIMIT: "3" });
    try {
      const base = `http://127.0.0.1:${p}`;
      const codes: number[] = [];
      for (let i = 0; i < 4; i++) codes.push((await call("/api/otp-requests", { base, method: "POST", ...json({ phone_no: "9400000001", password: "x" }) })).status);
      assert.deepEqual(codes, [401, 401, 401, 429]);
      const logins: number[] = [];
      for (let i = 0; i < 4; i++) logins.push((await call("/api/admin/login", { base, method: "POST", ...json({ password: "bad" }) })).status);
      assert.deepEqual(logins, [401, 401, 401, 429]);
    } finally { stop(s); }
  });
  it("admin login is 503 when ADMIN_PASSWORD is unset", async () => {
    const p = 4094;
    const s = await startServer(p, { ADMIN_PASSWORD: "" });
    try {
      const r = await call("/api/admin/login", { base: `http://127.0.0.1:${p}`, method: "POST", ...json({ password: "x" }) });
      assert.equal(r.status, 503);
    } finally { stop(s); }
  });
});

describe("security headers", () => {
  it("API responses are not cacheable and carry hardening headers", async () => {
    const r = await get("/api/accounts", admin);
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    assert.equal(r.headers.get("x-frame-options"), "DENY");
  });
});
