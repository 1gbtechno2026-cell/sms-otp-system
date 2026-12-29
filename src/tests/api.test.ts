/**
 * End-to-end API tests. Spawns its own server on TEST_PORT against a throwaway DB
 * (dropped at start), so it never touches dev data.
 *
 *   npm test        (needs a MongoDB reachable at TEST_MONGO_URI)
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import mongoose from "mongoose";
import { safeEqual } from "../lib/auth.js";

const MONGO = process.env.TEST_MONGO_URI || "mongodb://127.0.0.1:27099/sms-otp-apitest";
const TOKEN = "test-webhook-token";
const KEY = "test-api-key";
const PORT = 4099;
const BASE = `http://127.0.0.1:${PORT}`;

function startServer(port: number, env: Record<string, string>): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["tsx", "src/index.ts"], {
      env: { ...process.env, PORT: String(port), MONGO_URI: MONGO, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    const t = setTimeout(() => reject(new Error("server start timeout:\n" + out)), 20000);
    const onData = (b: Buffer) => {
      out += b;
      if (out.includes("listening")) { clearTimeout(t); resolve(child); }
    };
    child.stdout!.on("data", onData);
    child.stderr!.on("data", (b) => (out += b));
    child.on("exit", (c) => { clearTimeout(t); reject(new Error(`server exited ${c}:\n${out}`)); });
  });
}
const stop = (c?: ChildProcess) => c?.removeAllListeners("exit") && c.kill();

const api = (path: string, init: RequestInit = {}, base = BASE) => fetch(base + path, init);
const withKey = (extra: Record<string, string> = {}) => ({ "x-api-key": KEY, "content-type": "application/json", ...extra });
const hook = (body: unknown, token = TOKEN) =>
  api("/sms/receive", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
const wrapped = (num: string, sender: string, msg: string) => ({
  subject: `SMS received at the number ${num}`,
  message: `Incoming - ${sender} (SIM1)<br/>Message: ${msg}`,
});
const otps = async (qs: string) => (await api(`/api/otps?${qs}`, { headers: withKey() })).json() as Promise<any>;

const ICICI = "059171 is the OTP for the transaction of INR 70900.00 on your ICICI Bank Card XX8002. OTPs are SECRET.";
const PINE = "To authorise INR 152.00 using RuPay Card 817546****7845 Use OTP 620673 . do not share";
const PHONE = "8796723446";
const EPOCH = "2020-01-01T00:00:00Z";

let server: ChildProcess;
before(async () => {
  await mongoose.connect(MONGO);
  await mongoose.connection.dropDatabase();
  server = await startServer(PORT, { SMS_API_TOKEN: TOKEN, API_KEY: KEY });
});
after(async () => {
  stop(server);
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

describe("auth helpers", () => {
  it("safeEqual: equal, different, and different-length (no throw)", () => {
    assert.equal(safeEqual("abc", "abc"), true);
    assert.equal(safeEqual("abc", "abd"), false);
    assert.equal(safeEqual("abc", "abcd"), false);
    assert.equal(safeEqual("", "x"), false);
  });
});

describe("health + auth gates", () => {
  it("GET /health is open", async () => {
    assert.deepEqual(await (await api("/health")).json(), { ok: true });
  });
  it("/api/* rejects missing and wrong key with 401", async () => {
    assert.equal((await api("/api/phones")).status, 401);
    assert.equal((await api("/api/phones", { headers: { "x-api-key": "nope" } })).status, 401);
    assert.equal((await api(`/api/otps?phone=${PHONE}&since=${EPOCH}`)).status, 401);
  });
  it("webhook rejects missing, wrong and non-Bearer tokens with 401", async () => {
    assert.equal((await api("/sms/receive", { method: "POST" })).status, 401);
    assert.equal((await hook({}, "wrong")).status, 401);
    const r = await api("/sms/receive", { method: "POST", headers: { authorization: TOKEN } });
    assert.equal(r.status, 401);
    assert.deepEqual(await r.json(), { success: false, message: "Unauthorized" });
  });
  it("returns 503 when secrets are unset", async () => {
    const p = 4098;
    const s = await startServer(p, { SMS_API_TOKEN: "", API_KEY: "", ADMIN_PASSWORD: "" });
    try {
      const b = `http://127.0.0.1:${p}`;
      const w = await api("/sms/receive", { method: "POST", headers: { authorization: "Bearer x" } }, b);
      assert.equal(w.status, 503);
      assert.equal((await w.json() as any).message, "SMS webhook disabled — set SMS_API_TOKEN");
      assert.equal((await api("/api/phones", { headers: { "x-api-key": "x" } }, b)).status, 503);
    } finally { stop(s); }
  });
});

describe("phones", () => {
  it("rejects invalid phones / operators with 400", async () => {
    for (const body of [
      { phone: "123", operator: "jio" },
      { phone: "abcdefghij", operator: "jio" },
      { phone: PHONE, operator: "" },
      { phone: PHONE, operator: "x".repeat(33) },
      { operator: "jio" },
    ]) {
      const r = await api("/api/phones", { method: "POST", headers: withKey(), body: JSON.stringify(body) });
      assert.equal(r.status, 400, JSON.stringify(body));
    }
  });
  it("normalizes (+91 / spaces), uppercases operator, is idempotent, keeps label when omitted", async () => {
    const post = (b: object) => api("/api/phones", { method: "POST", headers: withKey(), body: JSON.stringify(b) });
    const r1 = await post({ phone: "+91 87967-23446", operator: "jio", label: "L1" });
    assert.equal(r1.status, 201);
    assert.deepEqual(await r1.json(), { success: true, phone: PHONE, operator: "JIO", label: "L1" });
    const r2 = await post({ phone: PHONE, operator: "Airtel" });
    assert.deepEqual(await r2.json(), { success: true, phone: PHONE, operator: "AIRTEL", label: "L1" });
    await post({ phone: PHONE, operator: "jio" }); // restore for later tests
    const list = await (await api("/api/phones", { headers: withKey() })).json() as any;
    assert.equal(list.phones.filter((p: any) => p.phone === PHONE).length, 1);
  });
  it("DELETE soft-deletes and POST re-activates", async () => {
    const p = "9000000001";
    await api("/api/phones", { method: "POST", headers: withKey(), body: JSON.stringify({ phone: p, operator: "vi" }) });
    assert.deepEqual(await (await api(`/api/phones/${p}`, { method: "DELETE", headers: withKey() })).json(), { success: true });
    let list = await (await api("/api/phones", { headers: withKey() })).json() as any;
    assert.equal(list.phones.find((x: any) => x.phone === p).isActive, false);
    await api("/api/phones", { method: "POST", headers: withKey(), body: JSON.stringify({ phone: p, operator: "vi" }) });
    list = await (await api("/api/phones", { headers: withKey() })).json() as any;
    assert.equal(list.phones.find((x: any) => x.phone === p).isActive, true);
    assert.equal((await api("/api/phones/12", { method: "DELETE", headers: withKey() })).status, 400);
  });
});

describe("webhook", () => {
  it("400 on unrecognizable payloads", async () => {
    for (const b of [{}, { foo: 1 }, { message: "only message" }, { subject: "s", message: "no forwarder pattern" }]) {
      const r = await hook(b);
      assert.equal(r.status, 400, JSON.stringify(b));
      assert.deepEqual(await r.json(), { success: false, message: "Unrecognized SMS payload shape" });
    }
  });
  it("400 (not 500) on malformed JSON", async () => {
    const r = await api("/sms/receive", { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: "{bad" });
    assert.equal(r.status, 400);
  });
  it("matched=true with operator for a registered phone (shape B)", async () => {
    const r = await hook(wrapped(PHONE, "ICICIB", ICICI));
    assert.equal(r.status, 200);
    const j = await r.json() as any;
    assert.equal(j.success, true);
    assert.equal(j.matched, true);
    assert.equal(j.operator, "JIO");
    assert.ok(!Number.isNaN(Date.parse(j.receivedAt)));
  });
  it("/api/sms/receive is an alias with the same Bearer auth", async () => {
    const body = JSON.stringify(wrapped(PHONE, "ICICIB", ICICI));
    const ok = await api("/api/sms/receive", { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body });
    assert.equal(ok.status, 200);
    assert.equal(((await ok.json()) as any).matched, true);
    // x-api-key must NOT be accepted here, and a wrong/missing Bearer is 401.
    const bad = await api("/api/sms/receive", { method: "POST", headers: { "x-api-key": KEY, "content-type": "application/json" }, body });
    assert.equal(bad.status, 401);
  });
  it("matched=false, operator '' for an unregistered phone — still stored", async () => {
    const j = await (await hook(wrapped("9111111111", "X", "111222 is your OTP"))).json() as any;
    assert.equal(j.matched, false);
    assert.equal(j.operator, "");
    const q = await otps(`phone=9111111111&since=${EPOCH}`);
    assert.equal(q.count, 1);
    assert.equal(q.otps[0].matched, false);
  });
  it("shape A works (with optional recipient)", async () => {
    const j = await (await hook({ sender: "ICICIB", message: ICICI, recipient: PHONE })).json() as any;
    assert.equal(j.matched, true);
  });
  it("handles en/em dashes and spaced +91 numbers in subject", async () => {
    for (const dash of ["–", "—"]) {
      const r = await hook({ subject: "SMS received at the number +91 87967 23446", message: `Incoming ${dash} HDFCBK (SIM2) Message: 222333 is your OTP` });
      assert.equal(((await r.json()) as any).matched, true);
    }
  });
});

describe("GET /api/otps", () => {
  const since0 = new Date().toISOString();
  let firstAt = "";
  let lastAt = "";
  before(async () => {
    // Fresh phone so counts are deterministic.
    await api("/api/phones", { method: "POST", headers: withKey(), body: JSON.stringify({ phone: "9222222222", operator: "airtel" }) });
    const send = async (m: string) => ((await (await hook(wrapped("9222222222", "BANK", m))).json()) as any).receivedAt as string;
    firstAt = await send(ICICI);
    await new Promise((r) => setTimeout(r, 15));
    await send(PINE);
    await new Promise((r) => setTimeout(r, 15));
    lastAt = await send("Your order 1234567890 will be delivered today");
  });

  it("validates params (400)", async () => {
    for (const qs of [
      `since=${EPOCH}`,
      "phone=9222222222",
      `phone=123&since=${EPOCH}`,
      "phone=9222222222&since=yesterday",
      `phone=9222222222&since=${EPOCH}&limit=0`,
      `phone=9222222222&since=${EPOCH}&limit=101`,
      `phone=9222222222&since=${EPOCH}&onlyWithOtp=maybe`,
    ]) assert.equal((await api(`/api/otps?${qs}`, { headers: withKey() })).status, 400, qs);
  });
  it("returns OTP rows newest first with parsed fields; default onlyWithOtp hides non-OTP", async () => {
    const j = await otps(`phone=9222222222&since=${since0}`);
    assert.equal(j.success, true);
    assert.equal(j.phone, "9222222222");
    assert.equal(j.operator, "AIRTEL");
    assert.equal(j.count, 2);
    assert.deepEqual(j.otps.map((o: any) => o.otp), ["620673", "059171"]);
    assert.deepEqual(
      { ...j.otps[1], received_at: undefined },
      { otp: "059171", card_last4: "8002", amount: "70900.00", sender: "BANK", matched: true, received_at: undefined },
    );
    assert.equal(j.otps[0].card_last4, "7845");
  });
  it("leading zero survives to the JSON response as a string", async () => {
    const raw = await (await api(`/api/otps?phone=9222222222&since=${since0}`, { headers: withKey() })).text();
    assert.match(raw, /"otp":"059171"/);
  });
  it("onlyWithOtp=false includes rows without an OTP", async () => {
    const j = await otps(`phone=9222222222&since=${since0}&onlyWithOtp=false`);
    assert.equal(j.count, 3);
    assert.equal(j.otps[0].otp, null);
  });
  it("limit caps results", async () => {
    assert.equal((await otps(`phone=9222222222&since=${since0}&onlyWithOtp=false&limit=2`)).count, 2);
  });
  it("since is inclusive (>=)", async () => {
    assert.equal((await otps(`phone=9222222222&since=${firstAt}`)).count, 2);
    const after = new Date(Date.parse(lastAt) + 1).toISOString();
    assert.equal((await otps(`phone=9222222222&since=${after}&onlyWithOtp=false`)).count, 0);
    assert.equal((await otps(`phone=9222222222&since=${lastAt}&onlyWithOtp=false`)).count, 1);
  });
  it("accepts +91 / formatted phone and lowercase operator", async () => {
    const j = await otps(`phone=${encodeURIComponent("+91 92222-22222")}&since=${since0}&operator=airtel`);
    assert.equal(j.count, 2);
  });
  it("operator mismatch → 200 with empty list, not an error", async () => {
    const r = await api(`/api/otps?phone=9222222222&since=${since0}&operator=jio`, { headers: withKey() });
    assert.equal(r.status, 200);
    const j = await r.json() as any;
    assert.equal(j.success, true);
    assert.equal(j.count, 0);
    assert.deepEqual(j.otps, []);
  });
  it("only returns the requested phone's rows", async () => {
    const j = await otps(`phone=${PHONE}&since=${since0}`);
    assert.ok(j.otps.every((o: any) => o.sender !== "BANK"));
  });
});

describe("GET /api/otps/recent", () => {
  let since0 = "";
  before(async () => {
    await new Promise((r) => setTimeout(r, 15));
    since0 = new Date().toISOString();
    await new Promise((r) => setTimeout(r, 15));
    const send = (num: string, m: string) => hook(wrapped(num, "BANK", m));
    await send("9333333331", ICICI);
    await send("9333333332", PINE);
    await send("9333333332", "Your order 1234567890 will be delivered today");
  });

  it("requires the API key", async () => {
    assert.equal((await api(`/api/otps/recent?since=${since0}`)).status, 401);
  });
  it("validates params (400)", async () => {
    for (const qs of ["", "since=yesterday", `since=${since0}&limit=0`, `since=${since0}&limit=501`])
      assert.equal((await api(`/api/otps/recent?${qs}`, { headers: withKey() })).status, 400, qs);
  });
  it("returns OTPs of all phones newest first, skipping non-OTP rows", async () => {
    const j = await (await api(`/api/otps/recent?since=${since0}`, { headers: withKey() })).json() as any;
    assert.equal(j.success, true);
    assert.equal(j.count, 2);
    assert.deepEqual(j.otps.map((o: any) => [o.phone, o.otp]), [["9333333332", "620673"], ["9333333331", "059171"]]);
  });
  it("limit caps results; future since returns nothing", async () => {
    const one = await (await api(`/api/otps/recent?since=${since0}&limit=1`, { headers: withKey() })).json() as any;
    assert.equal(one.count, 1);
    const future = new Date(Date.now() + 3600_000).toISOString();
    const none = await (await api(`/api/otps/recent?since=${future}`, { headers: withKey() })).json() as any;
    assert.equal(none.count, 0);
  });
});

describe("multiple parsers via the webhook", () => {
  it("Transcorp message without card/amount: OTP stored, other fields null, parser recorded", async () => {
    const TRANSCORP = "990015 is your OTP for your transaction on Transcorp. Dont share the OTP with anyone. Visit transcorpint.com/cards if unauthorized.";
    const before = new Date().toISOString();
    await hook(wrapped(PHONE, "TRNSCP", TRANSCORP));
    const j = await otps(`phone=${PHONE}&since=${before}`);
    const hit = j.otps.find((o: any) => o.otp === "990015");
    assert.ok(hit, "OTP 990015 should be queryable");
    assert.equal(hit.card_last4, null);
    assert.equal(hit.amount, null);
    const row = await mongoose.connection.collection("otp_messages").findOne({ otp: "990015" });
    assert.equal(row?.parser, "transcorp");
    assert.equal(row?.message, TRANSCORP);
  });
  it("unknown bank falls back to the generic parser", async () => {
    await hook(wrapped(PHONE, "NEWBNK", "Use OTP 445566 to pay INR 99.50 on Card XX1111."));
    const row = await mongoose.connection.collection("otp_messages").findOne({ otp: "445566" });
    assert.equal(row?.parser, "generic");
    assert.equal(row?.card_last4, "1111");
  });
});

describe("raw message log", () => {
  const col = () => mongoose.connection.collection("raw_message_logs");
  const waitFor = async <T>(fn: () => Promise<T | null | undefined>, ms = 3000): Promise<T> => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) throw new Error("timed out waiting for raw log");
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const logs = (qs = "") => api(`/api/logs?${qs}`, { headers: withKey() }).then((r) => r.json() as Promise<any>);
  const marker = () => `marker${Date.now()}${Math.floor(Math.random() * 1e6)}`;

  it("a stored message is logged with body, parsed summary and a link to otp_messages", async () => {
    const m = marker();
    await hook(wrapped(PHONE, "ICICIB", `${ICICI} ${m}`));
    const row: any = await waitFor(async () => {
      const d: any = await col().findOne({ body: { $regex: m } });
      return d?.outcome === "stored" ? d : null;
    });
    assert.equal(row.http_status, 200);
    assert.equal(row.path, "/sms/receive");
    assert.deepEqual(
      { ...row.parsed },
      { sender: "ICICIB", recipient: PHONE, matched: true, operator: "JIO", has_otp: true, parser: "icici" },
    );
    const linked = await mongoose.connection.collection("otp_messages").findOne({ _id: row.otp_message_id });
    assert.equal(linked?.otp, "059171");
    assert.equal(linked?.parser, "icici"); // which bank parser read it
    assert.ok(JSON.parse(row.body).message.includes(m)); // raw payload kept verbatim
  });
  it("Authorization / x-api-key are never stored", async () => {
    const m = marker();
    await hook(wrapped(PHONE, "ICICIB", `${ICICI} ${m}`));
    const row: any = await waitFor(() => col().findOne({ body: { $regex: m } }));
    const keys = Object.keys(row.headers);
    assert.ok(keys.includes("content-type"));
    assert.ok(keys.every((k) => ["user-agent", "content-type", "content-length"].includes(k)), keys.join());
    assert.ok(!keys.includes("authorization") && !keys.includes("x-api-key"));
    assert.ok(!JSON.stringify(row).includes(TOKEN));
  });
  it("unregistered phone => outcome unmatched_phone", async () => {
    const m = marker();
    await hook(wrapped("9333333333", "X", `555666 is your OTP ${m}`));
    const row: any = await waitFor(async () => {
      const d: any = await col().findOne({ body: { $regex: m } });
      return d?.outcome === "unmatched_phone" ? d : null;
    });
    assert.equal(row.parsed.matched, false);
  });
  it("unrecognized payload => bad_payload, body still kept", async () => {
    const m = marker();
    assert.equal((await hook({ weird: m })).status, 400);
    const row: any = await waitFor(async () => {
      const d: any = await col().findOne({ body: { $regex: m } });
      return d?.outcome === "bad_payload" ? d : null;
    });
    assert.equal(row.http_status, 400);
    assert.equal(row.parsed, null);
  });
  it("malformed JSON with a valid token is logged as raw text; with a wrong token it is not", async () => {
    const m = marker();
    const post = (token: string, body: string) =>
      api("/sms/receive", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body });
    assert.equal((await post(TOKEN, `{bad ${m}`)).status, 400);
    const row: any = await waitFor(() => col().findOne({ body: `{bad ${m}` }));
    assert.equal(row.outcome, "bad_payload");
    const m2 = marker();
    await post("wrong", `{bad ${m2}`);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await col().countDocuments({ body: { $regex: m2 } }), 0);
  });
  it("a wrong token creates no log entry", async () => {
    const m = marker();
    assert.equal((await hook(wrapped(PHONE, "X", `1 ${m}`), "wrong")).status, 401);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await col().countDocuments({ body: { $regex: m } }), 0);
  });
  it("the /api/sms alias is logged with its own path", async () => {
    const m = marker();
    await api("/api/sms/receive", { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(wrapped(PHONE, "ICICIB", `${ICICI} ${m}`)) });
    const row: any = await waitFor(() => col().findOne({ body: { $regex: m } }));
    assert.equal(row.path, "/api/sms/receive");
  });
  it("TTL index exists (30 days by default)", async () => {
    const idx = (await col().indexes()).find((i) => i.name === "ttl_received_at");
    assert.equal(idx?.expireAfterSeconds, 30 * 86400);
  });

  describe("GET /api/logs", () => {
    it("requires the API key", async () => {
      assert.equal((await api("/api/logs")).status, 401);
    });
    it("validates params", async () => {
      for (const qs of ["limit=0", "limit=201", "outcome=nope", "since=yesterday", "phone=12"])
        assert.equal((await api(`/api/logs?${qs}`, { headers: withKey() })).status, 400, qs);
    });
    it("filters by outcome and phone, newest first, includes the raw body", async () => {
      const j = await logs("outcome=bad_payload");
      assert.ok(j.count >= 1);
      assert.ok(j.logs.every((l: any) => l.outcome === "bad_payload"));
      const stored = await logs(`outcome=stored&phone=${PHONE}&limit=200`);
      assert.ok(stored.count >= 1);
      assert.ok(stored.logs.every((l: any) => l.parsed.recipient === PHONE));
      const t = stored.logs.map((l: any) => Date.parse(l.received_at));
      assert.deepEqual(t, [...t].sort((a, b) => b - a));
      assert.ok(typeof stored.logs[0].body === "string");
      assert.ok(!JSON.stringify(stored).includes(TOKEN));
    });
    it("paginates with next_before and filters with since", async () => {
      const p1 = await logs("limit=2");
      assert.equal(p1.count, 2);
      assert.ok(p1.next_before);
      const p2 = await logs(`limit=2&before=${encodeURIComponent(p1.next_before)}`);
      const ids1 = new Set(p1.logs.map((l: any) => l.id));
      assert.ok(p2.logs.every((l: any) => !ids1.has(l.id)));
      assert.equal((await logs("since=2099-01-01T00:00:00Z")).count, 0);
    });
  });
});

describe("logging hygiene", () => {
  it("server output never contains OTP values or secrets", async () => {
    // Fresh server so we can capture all of its output.
    const p = 4097;
    const chunks: string[] = [];
    const s = spawn("npx", ["tsx", "src/index.ts"], { env: { ...process.env, PORT: String(p), MONGO_URI: MONGO, SMS_API_TOKEN: "secret-tok-xyz", API_KEY: "secret-key-xyz" } });
    s.stdout.on("data", (b) => chunks.push(String(b)));
    s.stderr.on("data", (b) => chunks.push(String(b)));
    try {
      for (let i = 0; i < 40 && !chunks.join("").includes("listening"); i++) await new Promise((r) => setTimeout(r, 500));
      const b = `http://127.0.0.1:${p}`;
      await api("/sms/receive", { method: "POST", headers: { authorization: "Bearer secret-tok-xyz", "content-type": "application/json" }, body: JSON.stringify(wrapped(PHONE, "ICICIB", ICICI)) }, b);
      await api("/sms/receive", { method: "POST", headers: { authorization: "Bearer wrong-secret-tok", "content-type": "application/json" }, body: "{}" }, b);
      await new Promise((r) => setTimeout(r, 300));
      const log = chunks.join("");
      assert.match(log, /otp=yes/);
      for (const bad of ["059171", "secret-tok-xyz", "secret-key-xyz", "wrong-secret-tok"]) assert.ok(!log.includes(bad), `log leaked ${bad}`);
    } finally { s.kill(); }
  });
});
