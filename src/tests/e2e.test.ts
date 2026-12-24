/**
 * Real-browser end-to-end tests: Chrome drives the built UI (web/dist) against a live server + throwaway DB.
 *   npm run web:build && npm run test:e2e
 * Set E2E_SHOTS=/some/dir to also save screenshots.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import mongoose from "mongoose";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import writeExcelFile from "write-excel-file/node";

const MONGO = (process.env.TEST_MONGO_URI || "mongodb://127.0.0.1:27099/sms-otp-apitest").replace(/\/[^/?]+(\?|$)/, "/sms-otp-e2e-test$1");
const PORT = 4093, TOKEN = "e2e-webhook", KEY = "e2e-key", ADMIN = "e2e-admin-pass";
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.E2E_SHOTS;
const ICICI = (otp: string) => `${otp} is the OTP for the transaction of INR 70900.00 on your ICICI Bank Card XX8002. OTPs are SECRET.`;

let server: ChildProcess, browser: Browser, tmp: string;
let ctx: BrowserContext | undefined;
const problems: string[] = [];

before(async () => {
  assert.ok(fs.existsSync(path.resolve("web/dist/index.html")), "web/dist missing — run `npm run web:build` first");
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-"));
  await mongoose.connect(MONGO);
  await mongoose.connection.dropDatabase();
  server = await new Promise<ChildProcess>((resolve, reject) => {
    const c = spawn("npx", ["tsx", "src/index.ts"], {
      env: { ...process.env, PORT: String(PORT), MONGO_URI: MONGO, SMS_API_TOKEN: TOKEN, API_KEY: KEY, ADMIN_PASSWORD: ADMIN, SESSION_SECRET: "e".repeat(32), OTP_REQUEST_IP_LIMIT: "1000", ADMIN_LOGIN_IP_LIMIT: "1000" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    const t = setTimeout(() => reject(new Error("server timeout\n" + out)), 20000);
    c.stdout!.on("data", (b) => { out += b; if (out.includes("listening")) { clearTimeout(t); resolve(c); } });
    c.stderr!.on("data", (b) => (out += b));
  });
  browser = await chromium.launch({ channel: "chrome", headless: true });
});
after(async () => {
  await browser?.close();
  server?.kill();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  fs.rmSync(tmp, { recursive: true, force: true });
});
afterEach(async () => {
  await ctx?.close();
  ctx = undefined;
  assert.deepEqual(problems.splice(0), [], "browser console/page errors");
});

async function newPage(viewport = { width: 1100, height: 800 }): Promise<Page> {
  ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => problems.push("pageerror: " + e.message));
  // Chrome logs every non-2xx fetch as a console error. Expected client errors (400/401/409/429) are part of
  // the flows under test; anything else (404, 5xx, JS errors) is a real problem.
  page.on("console", (m) => { if (m.type() === "error" && !/status of (400|401|409|429)\b/.test(m.text())) problems.push("console: " + m.text()); });
  return page;
}
const shot = async (page: Page, name: string) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name + ".png"), fullPage: true }); } };

async function adminLogin(page: Page) {
  await page.goto(`${BASE}/app/#/admin`);
  await page.getByLabel("Admin password").fill(ADMIN);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: /Accounts/ }).waitFor();
}
const api = (p: string, init: RequestInit = {}) => fetch(BASE + p, { ...init, headers: { "x-api-key": KEY, "content-type": "application/json", ...(init.headers as object) } });
const seed = (phone: string, password: string, extra: object = {}) => api("/api/accounts", { method: "POST", body: JSON.stringify({ phone_no: phone, password, ...extra }) });
const webhook = (num: string, message: string, sender = "ICICIB") =>
  fetch(BASE + "/sms/receive", { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ subject: `You have a new SMS at the number ${num}`, message: `Incoming - ${sender} (SIM1) <br/>Message: ${message}` }) });
const writeFile = (name: string, content: string) => { const f = path.join(tmp, name); fs.writeFileSync(f, content); return f; };
const row = (page: Page, phone: string) => page.getByRole("row", { name: new RegExp(phone) });

describe("shell + routing", () => {
  it("loads the Get OTP page by default, serves / -> /app/, and shows the admin login when logged out", async () => {
    const page = await newPage();
    await page.goto(BASE + "/");
    assert.match(page.url(), /\/app\/$/);
    await page.getByRole("heading", { name: "Get OTP" }).waitFor();
    await shot(page, "01-get-otp");
    await page.getByRole("link", { name: "Admin" }).click();
    await page.getByRole("heading", { name: "Admin sign in" }).waitFor();
    await shot(page, "02-admin-login");
    await page.goto(`${BASE}/app/#/admin/messages`); // deep link while logged out must not leak data
    await page.getByRole("heading", { name: "Admin sign in" }).waitFor();
  });
  it("unknown /app/ paths fall back to the app (no 404 page)", async () => {
    const page = await newPage();
    await page.goto(`${BASE}/app/anything/deep`);
    await page.getByRole("heading", { name: "Get OTP" }).waitFor();
  });
});

describe("admin login", () => {
  it("wrong password shows an error and stays on login", async () => {
    const page = await newPage();
    await page.goto(`${BASE}/app/#/admin`);
    await page.getByLabel("Admin password").fill("nope");
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("alert").filter({ hasText: "Invalid password" }).waitFor();
  });
  it("correct password opens Accounts (empty state), survives a reload, and log out ends the session", async () => {
    const page = await newPage();
    await adminLogin(page);
    await page.getByText("No accounts yet").waitFor();
    await shot(page, "03-accounts-empty");
    await page.reload();
    await page.getByRole("heading", { name: /Accounts/ }).waitFor(); // httpOnly cookie persisted
    await page.getByRole("button", { name: "Log out" }).click();
    await page.getByRole("heading", { name: "Get OTP" }).waitFor();
    await page.goto(`${BASE}/app/#/admin`);
    await page.getByRole("heading", { name: "Admin sign in" }).waitFor();
    assert.equal((await fetch(BASE + "/api/accounts")).status, 401);
  });
  it("the session cookie is not readable from page JavaScript", async () => {
    const page = await newPage();
    await adminLogin(page);
    assert.equal(await page.evaluate(() => document.cookie), "");
    assert.ok((await ctx!.cookies()).some((c) => c.name === "sms_admin" && c.httpOnly && c.sameSite === "Strict"));
  });
});

describe("accounts CRUD in the UI", () => {
  it("add -> appears; duplicate and bad phone show errors; edit; disable; delete (cancel then confirm)", async () => {
    const page = await newPage();
    await adminLogin(page);

    await page.getByRole("button", { name: "Add account" }).click();
    const dlg = page.getByRole("dialog", { name: "Add account" });
    await dlg.getByLabel("Phone number").fill("12345");
    await dlg.getByLabel("Password").fill("pw-one");
    await dlg.getByRole("button", { name: "Save" }).click();
    await dlg.getByRole("alert").filter({ hasText: /10 digits/ }).waitFor();

    await dlg.getByLabel("Phone number").fill("9500000001");
    await dlg.getByLabel("Operator").fill("jio");
    await dlg.getByLabel("Label").fill("First card");
    await shot(page, "04-add-dialog");
    await dlg.getByRole("button", { name: "Save" }).click();
    await row(page, "9500000001").waitFor();
    assert.match(await row(page, "9500000001").innerText(), /JIO/);
    assert.match(await row(page, "9500000001").innerText(), /First card/);
    assert.match(await row(page, "9500000001").innerText(), /never/);

    await page.getByRole("button", { name: "Add account" }).click();
    await dlg.getByLabel("Phone number").fill("9500000001");
    await dlg.getByLabel("Password").fill("again");
    await dlg.getByRole("button", { name: "Save" }).click();
    await dlg.getByRole("alert").filter({ hasText: "already exists" }).waitFor();
    await dlg.getByRole("button", { name: "Cancel" }).click();

    await page.getByRole("button", { name: "Edit 9500000001" }).click();
    const edit = page.getByRole("dialog", { name: "Edit 9500000001" });
    await edit.getByLabel("Operator").fill("airtel");
    await edit.getByLabel("Label").fill("Renamed");
    await edit.getByLabel(/New password/).fill("pw-new");
    await edit.getByRole("button", { name: "Save" }).click();
    await page.getByText("Updated 9500000001.").waitFor();
    assert.match(await row(page, "9500000001").innerText(), /AIRTEL/);
    assert.match(await row(page, "9500000001").innerText(), /Renamed/);
    // the new password really works, the old one does not
    const login = (pw: string) => fetch(BASE + "/api/otp-requests", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone_no: "9500000001", password: pw }) });
    assert.equal((await login("pw-one")).status, 401);
    assert.equal((await login("pw-new")).status, 201);

    await page.getByRole("button", { name: "Edit 9500000001" }).click();
    await edit.getByLabel("Active").uncheck();
    await edit.getByRole("button", { name: "Save" }).click();
    await row(page, "9500000001").getByText("disabled").waitFor();
    assert.equal((await login("pw-new")).status, 401);

    await page.getByRole("button", { name: "Delete 9500000001" }).click();
    const del = page.getByRole("alertdialog");
    await shot(page, "05-delete-confirm");
    await del.getByRole("button", { name: "Cancel" }).click();
    assert.equal(await row(page, "9500000001").count(), 1);
    await page.getByRole("button", { name: "Delete 9500000001" }).click();
    await del.getByRole("button", { name: "Delete", exact: true }).click();
    await page.getByText("Deleted 1 account.").waitFor();
    assert.equal(await row(page, "9500000001").count(), 0);
  });

  it("search filters the table; select-all + bulk delete", async () => {
    for (const [p, op, l] of [["9500000011", "JIO", "alpha"], ["9500000012", "VI", "beta"], ["9500000013", "VI", "gamma"]]) await seed(p, "x", { operator: op, label: l });
    const page = await newPage();
    await adminLogin(page);
    await row(page, "9500000013").waitFor();
    await page.getByLabel("Search accounts").fill("beta");
    await page.waitForFunction(() => document.querySelectorAll("tbody tr").length === 1);
    assert.equal(await row(page, "9500000012").count(), 1);
    await page.getByLabel("Search accounts").fill("zzz-none");
    await page.getByText("No accounts match your search.").waitFor();
    await page.getByLabel("Search accounts").fill("9500000011");
    await row(page, "9500000011").waitFor();
    await page.getByLabel("Search accounts").fill("");
    await row(page, "9500000013").waitFor();

    await page.getByLabel("Select all").check();
    await page.getByText(/\d+ selected/).waitFor();
    await shot(page, "06-selected");
    await page.getByLabel("Select all").uncheck();
    await page.getByLabel("Select 9500000011").check();
    await page.getByLabel("Select 9500000012").check();
    await page.getByText("2 selected").waitFor();
    await page.getByRole("button", { name: "Delete selected" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
    await page.getByText("Deleted 2 accounts.").waitFor();
    assert.equal(await row(page, "9500000011").count() + (await row(page, "9500000012").count()), 0);
    assert.equal(await row(page, "9500000013").count(), 1);
  });
});

describe("CSV / Excel import in the UI", () => {
  it("CSV: preview, per-row problems with file row numbers, import, then re-import updates", async () => {
    const csv = "﻿Phone No,PASSWORD,Operator,Label\r\n" + [
      "9600000001,pw1,jio,One",
      "12345,pw2,,bad phone",          // row 3: invalid
      "9600000003,,,no password",      // row 4: empty password
      "9600000004,pw4,vi,",
      ",,,",                           // row 6: blank (ignored)
      "9600000001,dup,,",              // row 7: duplicate of row 2
      "+91 96000-00005,\"quoted, pw\",airtel,Five",
    ].join("\r\n");
    const page = await newPage();
    await adminLogin(page);
    await page.getByRole("button", { name: "Import CSV / Excel" }).click();
    await page.locator('input[type=file]').setInputFiles(writeFile("a.csv", csv));
    await page.getByTestId("summary").waitFor();
    const summary = await page.getByTestId("summary").innerText();
    assert.match(summary, /3 accounts ready/);
    assert.match(summary, /3 new, 0 existing/);
    assert.match(summary, /3 rows skipped/);
    assert.match(summary, /1 blank row ignored/);
    const problems = await page.locator(".problems").innerText();
    assert.match(problems, /Row 3: phone_no "12345" is not a 10-digit number/);
    assert.match(problems, /Row 4: password is empty/);
    assert.match(problems, /Row 7: duplicate of row 2/);
    await shot(page, "07-import-preview");
    assert.ok(!(await page.locator(".dialog").innerText()).includes("quoted, pw")); // passwords are masked in the preview

    await page.getByRole("button", { name: /^Import 3 accounts$/ }).click();
    await page.getByTestId("result").waitFor();
    assert.match(await page.getByTestId("result").innerText(), /3 created, 0 updated/);
    await shot(page, "08-import-done");
    await page.getByRole("button", { name: "Close" }).click();
    for (const p of ["9600000001", "9600000004", "9600000005"]) await row(page, p).waitFor();
    assert.match(await row(page, "9600000005").innerText(), /AIRTEL/);

    // the quoted password (with a comma) round-tripped intact
    const ok = await fetch(BASE + "/api/otp-requests", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone_no: "9600000005", password: "quoted, pw" }) });
    assert.equal(ok.status, 201);

    // same file again => everything is "existing"
    await page.getByRole("button", { name: "Import CSV / Excel" }).click();
    await page.locator('input[type=file]').setInputFiles(path.join(tmp, "a.csv"));
    await page.getByTestId("summary").waitFor();
    assert.match(await page.getByTestId("summary").innerText(), /0 new, 3 existing/);
  });

  it("Excel (.xlsx): numeric phones and spaces in passwords survive", async () => {
    const f = path.join(tmp, "b.xlsx");
    await writeExcelFile([
      [{ value: "phone_no" }, { value: "password" }, { value: "operator" }],
      [{ value: 9700000001 }, { value: "  spaced pw  " }, { value: "jio" }],
      [{ value: "+91 97000 00002" }, { value: "007" }, { value: "vi" }],
    ]).toFile(f);
    const page = await newPage();
    await adminLogin(page);
    await page.getByRole("button", { name: "Import CSV / Excel" }).click();
    await page.locator('input[type=file]').setInputFiles(f);
    await page.getByTestId("summary").waitFor();
    assert.match(await page.getByTestId("summary").innerText(), /2 accounts ready/);
    await page.getByRole("button", { name: /^Import 2 accounts$/ }).click();
    await page.getByTestId("result").waitFor();
    const login = (phone: string, pw: string) => fetch(BASE + "/api/otp-requests", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone_no: phone, password: pw }) });
    assert.equal((await login("9700000001", "  spaced pw  ")).status, 201); // exact, untrimmed
    assert.equal((await login("9700000001", "spaced pw")).status, 401);
    assert.equal((await login("9700000002", "007")).status, 201); // leading zeros kept
  });

  it("wrong headers, wrong file type, empty file and header-only file give clear errors; import stays disabled", async () => {
    const page = await newPage();
    await adminLogin(page);
    await page.getByRole("button", { name: "Import CSV / Excel" }).click();
    const input = page.locator('input[type=file]');
    const btn = page.getByRole("button", { name: /^Import/ }).last();
    await input.setInputFiles(writeFile("c.csv", "name,secret\nbob,x\n"));
    await page.getByRole("alert").filter({ hasText: /Missing required columns: phone_no, password/ }).waitFor();
    assert.equal(await btn.isDisabled(), true);
    await input.setInputFiles(writeFile("d.pdf", "%PDF"));
    await page.getByRole("alert").filter({ hasText: /Unsupported file type/ }).waitFor();
    await input.setInputFiles(writeFile("e.csv", ""));
    await page.getByRole("alert").filter({ hasText: /empty/ }).waitFor();
    await input.setInputFiles(writeFile("f.csv", "phone_no,password\n"));
    await page.getByRole("alert").filter({ hasText: /no data rows/ }).waitFor();
    await shot(page, "09-import-error");
    await page.getByRole("button", { name: "Cancel" }).click();
    assert.equal(await page.getByRole("dialog").count(), 0);
  });

  it("a large file (250 rows) imports in batches and reports everything", async () => {
    const lines = ["phone_no,password"];
    for (let i = 0; i < 250; i++) lines.push(`${9800000000 + i},pw${i}`);
    lines.push("bad,x"); // row 252
    const page = await newPage();
    await adminLogin(page);
    await page.getByRole("button", { name: "Import CSV / Excel" }).click();
    await page.locator('input[type=file]').setInputFiles(writeFile("big.csv", lines.join("\n")));
    await page.getByTestId("summary").waitFor({ timeout: 30000 });
    assert.match(await page.getByTestId("summary").innerText(), /250 accounts ready.*1 row skipped/);
    await page.getByRole("button", { name: /^Import 250 accounts$/ }).click();
    await page.getByTestId("result").waitFor({ timeout: 60000 });
    assert.match(await page.getByTestId("result").innerText(), /250 created/);
    const total = ((await (await api("/api/accounts?q=98000&limit=1")).json()) as any).total;
    assert.equal(total, 250);
  });

  it("the template download is a valid file", async () => {
    const page = await newPage();
    await adminLogin(page);
    await page.getByRole("button", { name: "Import CSV / Excel" }).click();
    const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download template" }).click()]);
    assert.equal(dl.suggestedFilename(), "accounts-template.csv");
    const p = path.join(tmp, "downloaded-template.csv");
    await dl.saveAs(p);
    assert.match(fs.readFileSync(p, "utf8"), /^phone_no,password,operator,label/);
    await page.locator('input[type=file]').setInputFiles(p);
    await page.getByTestId("summary").waitFor();
    assert.match(await page.getByTestId("summary").innerText(), /1 account ready/);
  });
});

describe("Get OTP page (phone + password -> OTP)", () => {
  it("wrong password is rejected with a generic message and nothing is stored in the URL", async () => {
    await seed("9900000001", "right-pw");
    const page = await newPage();
    await page.goto(`${BASE}/app/`);
    await page.getByLabel("Phone number").fill("9900000001");
    await page.getByLabel("Password").fill("wrong");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("alert").filter({ hasText: "Invalid phone or password" }).waitFor();
    await page.getByLabel("Phone number").fill("9900000999"); // unknown phone: identical message
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("alert").filter({ hasText: "Invalid phone or password" }).waitFor();
  });

  it("full flow: login -> waiting -> SMS arrives -> OTP shown with leading zero, card and amount; shown once", async () => {
    await seed("9900000002", "pw2");
    const page = await newPage({ width: 1100, height: 800 });
    await page.goto(`${BASE}/app/`);
    await page.getByLabel("Phone number").fill("+91 99000-00002");
    await page.getByLabel("Password").fill("pw2");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("heading", { name: "Waiting for the OTP…" }).waitFor();
    assert.equal(await page.getByLabel("Password").count(), 0); // password field is gone from the DOM
    assert.ok(!page.url().includes("token") && !page.url().includes("pw2"));
    await shot(page, "10-waiting");
    await webhook("9900000002", ICICI("059171"));
    await page.getByTestId("otp").waitFor({ timeout: 8000 });
    assert.equal(await page.getByTestId("otp").innerText(), "059171");
    const body = await page.locator(".card").innerText();
    assert.match(body, /8002/);
    assert.match(body, /70900\.00/);
    assert.match(body, /ICICIB/);
    await shot(page, "11-otp-shown");
    await page.getByRole("button", { name: "Done" }).click();
    await page.getByRole("heading", { name: "Get OTP" }).waitFor();
    // a new lookup must not receive the same OTP again
    await page.getByLabel("Phone number").fill("9900000002");
    await page.getByLabel("Password").fill("pw2");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForTimeout(2600);
    assert.equal(await page.getByTestId("otp").count(), 0);
    await page.getByRole("heading", { name: "Waiting for the OTP…" }).waitFor();
    await page.getByRole("button", { name: "Cancel" }).click();
  });

  it("Copy button puts the OTP on the clipboard", async () => {
    await seed("9900000003", "pw3");
    const page = await newPage();
    await ctx!.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
    await page.goto(`${BASE}/app/`);
    await page.getByLabel("Phone number").fill("9900000003");
    await page.getByLabel("Password").fill("pw3");
    await page.getByRole("button", { name: "Continue" }).click();
    await webhook("9900000003", ICICI("123450"));
    await page.getByTestId("otp").waitFor({ timeout: 8000 });
    await page.getByRole("button", { name: "Copy" }).click();
    await page.getByRole("button", { name: /Copied/ }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "123450");
  });

  it("an OTP for a different phone is never shown", async () => {
    await seed("9900000004", "pw4");
    const page = await newPage();
    await page.goto(`${BASE}/app/`);
    await page.getByLabel("Phone number").fill("9900000004");
    await page.getByLabel("Password").fill("pw4");
    await page.getByRole("button", { name: "Continue" }).click();
    await webhook("9900000777", ICICI("888888"));
    await page.waitForTimeout(2600);
    assert.equal(await page.getByTestId("otp").count(), 0);
  });

  it("an expired request shows 'Request expired' with a way to start over", async () => {
    await seed("9900000005", "pw5");
    const page = await newPage();
    await page.goto(`${BASE}/app/`);
    await page.getByLabel("Phone number").fill("9900000005");
    await page.getByLabel("Password").fill("pw5");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("heading", { name: "Waiting for the OTP…" }).waitFor();
    await mongoose.connection.collection("otp_requests").updateOne({ phone: "9900000005" }, { $set: { expires_at: new Date(Date.now() - 1000) } });
    await page.getByRole("heading", { name: "Request expired" }).waitFor({ timeout: 8000 });
    await page.getByRole("button", { name: "Start over" }).click();
    await page.getByRole("heading", { name: "Get OTP" }).waitFor();
  });

  it("5 wrong passwords lock the phone and the UI says so", async () => {
    await seed("9900000006", "good");
    const page = await newPage();
    await page.goto(`${BASE}/app/`);
    for (let i = 0; i < 5; i++) {
      await page.getByLabel("Phone number").fill("9900000006");
      await page.getByLabel("Password").fill("bad" + i);
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("alert").filter({ hasText: "Invalid phone or password" }).waitFor();
    }
    await page.getByLabel("Password").fill("good");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("alert").filter({ hasText: /Too many attempts/ }).waitFor();
    await shot(page, "12-locked");
  });

  it("a disabled account cannot get OTPs", async () => {
    await seed("9900000007", "pw7");
    await api("/api/accounts/9900000007", { method: "PUT", body: JSON.stringify({ isActive: false }) });
    const page = await newPage();
    await page.goto(`${BASE}/app/`);
    await page.getByLabel("Phone number").fill("9900000007");
    await page.getByLabel("Password").fill("pw7");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("alert").filter({ hasText: "Invalid phone or password" }).waitFor();
  });
});

describe("Messages (raw log) in the UI", () => {
  it("shows webhook traffic with outcomes, raw body on demand, and filters", async () => {
    await seed("9910000001", "pw");
    await webhook("9910000001", ICICI("246810"));
    await fetch(BASE + "/sms/receive", { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ junk: "e2e-bad-payload" }) });
    await new Promise((r) => setTimeout(r, 400));
    const page = await newPage();
    await adminLogin(page);
    await page.getByRole("tab", { name: "Messages" }).click();
    await page.getByRole("heading", { name: "Messages" }).waitFor();
    await row(page, "9910000001").first().waitFor();
    assert.match(await row(page, "9910000001").first().innerText(), /stored.*ICICIB.*yes.*icici/s);
    await shot(page, "13-messages");
    await row(page, "9910000001").first().getByRole("button", { name: "Raw" }).click();
    await page.locator("pre").first().waitFor();
    assert.match(await page.locator("pre").first().innerText(), /246810 is the OTP/);
    await page.getByLabel("Outcome").selectOption("bad_payload");
    await page.waitForFunction(() => [...document.querySelectorAll("tbody .pill")].every((p) => p.textContent === "bad_payload") && document.querySelectorAll("tbody .pill").length > 0);
    await page.getByLabel("Outcome").selectOption("");
    await page.getByLabel("Phone", { exact: true }).fill("9910000001");
    await page.waitForFunction(() => [...document.querySelectorAll("tbody tr:not(.rawrow)")].every((r) => r.textContent!.includes("9910000001")));
  });
});

describe("responsive + accessibility basics", () => {
  it("no horizontal overflow on a phone-sized screen (Get OTP and Accounts)", async () => {
    const page = await newPage({ width: 375, height: 700 });
    await page.goto(`${BASE}/app/`);
    await page.getByRole("heading", { name: "Get OTP" }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), "Get OTP overflows");
    await shot(page, "14-mobile-get-otp");
    await adminLogin(page);
    await page.getByRole("button", { name: "Add account" }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), "Accounts overflows");
    await shot(page, "15-mobile-accounts");
  });
  it("forms are keyboard-operable and dialogs are labelled", async () => {
    const page = await newPage();
    await page.goto(`${BASE}/app/`);
    await page.getByLabel("Phone number").focus();
    await page.keyboard.type("9900000099");
    await page.keyboard.press("Tab");
    await page.keyboard.type("x");
    await page.keyboard.press("Enter"); // submits the form
    await page.getByRole("alert").filter({ hasText: "Invalid phone or password" }).waitFor();
    await adminLogin(page);
    await page.getByRole("button", { name: "Add account" }).click();
    assert.equal(await page.getByRole("dialog", { name: "Add account" }).count(), 1);
    assert.equal(await page.getByRole("dialog", { name: "Add account" }).getByLabel("Phone number").evaluate((el) => el === document.activeElement), true); // autofocus on first field
  });
});
