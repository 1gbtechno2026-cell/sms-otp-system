/**
 * Guards the production entry point. Hostinger's LiteSpeed loader require()s the entry file, which throws
 * ERR_REQUIRE_ASYNC_MODULE if ANY module in the graph uses top-level await (tsx hides this in dev).
 * So: load the COMPILED dist/index.js exactly that way and check it serves the API and the UI.
 *   needs `npm run build` and `npm run web:build` first (npm run test:all does both)
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import mongoose from "mongoose";

const MONGO = (process.env.TEST_MONGO_URI || "mongodb://127.0.0.1:27099/sms-otp-apitest").replace(/\/[^/?]+(\?|$)/, "/sms-otp-hostinger-test$1");
const PORT = 4092;
const BASE = `http://127.0.0.1:${PORT}`;
let child: ChildProcess;
let output = "";

before(async () => {
  assert.ok(fs.existsSync(path.resolve("dist/index.js")), "dist/index.js missing — run `npm run build`");
  await mongoose.connect(MONGO);
  await mongoose.connection.dropDatabase();
  child = spawn(process.execPath, ["-e", "require('./dist/index.js')"], {
    env: { ...process.env, PORT: String(PORT), MONGO_URI: MONGO, SMS_API_TOKEN: "h-tok", API_KEY: "h-key", ADMIN_PASSWORD: "h-admin", SESSION_SECRET: "h".repeat(32) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout!.on("data", (b) => (output += b));
  child.stderr!.on("data", (b) => (output += b));
  const end = Date.now() + 20000;
  while (!output.includes("listening")) {
    if (child.exitCode !== null || Date.now() > end) throw new Error("compiled server failed to start via require():\n" + output);
    await new Promise((r) => setTimeout(r, 100));
  }
});
after(async () => {
  child?.kill();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

describe("compiled server loaded via require() (the Hostinger way)", () => {
  it("starts without ERR_REQUIRE_ASYNC_MODULE", () => {
    assert.ok(!/ERR_REQUIRE_ASYNC_MODULE|top-level await/.test(output), output);
  });
  it("serves the API", async () => {
    assert.deepEqual(await (await fetch(BASE + "/health")).json(), { ok: true });
    assert.equal((await fetch(BASE + "/api/accounts")).status, 401);
  });
  it("serves the web UI and its assets, and / redirects to it", async () => {
    const r = await fetch(BASE + "/", { redirect: "manual" });
    assert.equal(r.status, 302);
    assert.equal(r.headers.get("location"), "/app/");
    const html = await (await fetch(BASE + "/app/")).text();
    assert.match(html, /<div id="root">/);
    const asset = /\/app\/assets\/[^"]+\.js/.exec(html)![0];
    const js = await fetch(BASE + asset);
    assert.equal(js.status, 200);
    assert.match(js.headers.get("content-type") ?? "", /javascript/);
  });
  it("a full phone+password lookup works end to end in the compiled build", async () => {
    const h = { "x-api-key": "h-key", "content-type": "application/json" };
    assert.equal((await fetch(BASE + "/api/accounts", { method: "POST", headers: h, body: JSON.stringify({ phone_no: "9111100001", password: "pw" }) })).status, 201);
    assert.equal((await fetch(BASE + "/api/otp-requests", { method: "POST", headers: h, body: JSON.stringify({ phone_no: "9111100001", password: "bad" }) })).status, 401); // exercises the lazy dummy hash
    assert.equal((await fetch(BASE + "/api/otp-requests", { method: "POST", headers: h, body: JSON.stringify({ phone_no: "9111100001", password: "pw" }) })).status, 201);
  });
});
