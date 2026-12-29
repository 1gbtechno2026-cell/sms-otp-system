# SMS OTP Storage & Retrieval

Receives bank SMS from an Android phone, pulls out the **OTP / card last-4 / amount**, stores everything in MongoDB, and
lets people or programs fetch the OTP that arrived on a given phone number.

Stack: Node 20+ / TypeScript / Express 4 / MongoDB (Mongoose 8) / Zod, plus a React (Vite) web UI served by the same server.

> New to the project? Read **Part 1 (How it works)** first, then follow the parts in order. Taking over from someone?
> See [HANDOVER.md](HANDOVER.md).

---

## Contents

1. [How it works](#1-how-it-works)
2. [Quick start (local)](#2-quick-start-local)
3. [Configuration (`.env`)](#3-configuration-env)
4. [MongoDB setup](#4-mongodb-setup)
5. [Android forwarder setup](#5-android-forwarder-setup)
6. [The web UI (front end): setup and why it exists](#6-the-web-ui-front-end)
7. [API endpoint reference (and why each exists)](#7-api-endpoint-reference)
8. [How each consumer receives an OTP](#8-how-each-consumer-receives-an-otp)
9. [Raw message log](#9-raw-message-log)
10. [Parsers (adding a bank)](#10-parsers)
11. [Deploying (Hostinger)](#11-deploying-on-hostinger)
12. [Tests](#12-tests)
13. [Troubleshooting](#13-troubleshooting)
14. [Project layout](#14-project-layout)

---

## 1. How it works

```
 Bank ──SMS──▶ SIM in Android phone ──▶ SMS-forwarder app
                                            │  POST /sms/receive   (Authorization: Bearer <SMS_API_TOKEN>)
                                            ▼
                                  ┌───────────────────────┐
                                  │  This server (Express)│
                                  │  1. write raw log     │──▶ raw_message_logs
                                  │  2. parse OTP/card/amt│
                                  │  3. store             │──▶ otp_messages
                                  └───────────┬───────────┘
                                              │ MongoDB
        ┌─────────────────────────────────────┼───────────────────────────────┐
        ▼                                     ▼                               ▼
  Web UI "Get OTP"                  Automation / scripts               Admin UI
  phone + password → OTP            POST /api/otp-requests             accounts, CSV/Excel import,
  (shown once)                      or GET /api/otps[/recent]          raw message log
```

**Why each piece exists**

| Piece | Why |
|---|---|
| **Webhook** `/sms/receive` | The only way SMS gets in. Bearer-protected so nobody else can inject fake OTPs. |
| **Parser** | Turns free text ("990015 is your OTP…") into structured `otp`, `card_last4`, `amount`. One parser per bank, generic fallback. |
| **`otp_messages`** | The permanent record of every SMS received, parsed or not. |
| **`raw_message_logs`** | An audit trail of *every* request the forwarder sent, so "why didn't my SMS show up?" can be answered. |
| **`phones`** | Which numbers (SIMs) we manage and which operator they are on. |
| **`accounts`** | A phone number plus a password (stored as a hash). Lets a person ask for "the OTP for this phone" without seeing other phones' OTPs. |
| **`otp_requests`** | A short-lived "I'm waiting for an OTP on this phone" ticket. Guarantees an OTP is handed to **one** requester only. |
| **Web UI** | Non-developers can upload a CSV/Excel of phones+passwords, manage them, and fetch an OTP. |
| **`/api/otps/recent`** | One poller can read the OTPs of **all** phones in one call. |

---

## 2. Quick start (local)

Requirements: Node 20+, a MongoDB you can reach (see [section 4](#4-mongodb-setup)).

```bash
cp .env.example .env        # then edit the secrets (section 3)
npm install
npm run dev                 # server with auto-reload on http://localhost:4000
```

Open:
- `http://localhost:4000/health` should return `{"ok":true}`
- `http://localhost:4000/app/` is the web UI

Quick end-to-end check without a phone (fake forwarder message):

```bash
export API_KEY=<your API_KEY> SMS_API_TOKEN=<your SMS_API_TOKEN>

# register a phone
curl -X POST localhost:4000/api/phones -H "x-api-key: $API_KEY" -H "Content-Type: application/json" \
  -d '{"phone":"8796723446","operator":"JIO"}'

# pretend to be the forwarder
SINCE=$(date -u +%Y-%m-%dT%H:%M:%SZ)
curl -X POST localhost:4000/sms/receive -H "Authorization: Bearer $SMS_API_TOKEN" -H "Content-Type: application/json" \
  -d '{"subject":"SMS received at the number 8796723446","message":"Incoming - ICICIB (SIM1)<br/>Message: 059171 is the OTP for the transaction of INR 70900.00 on your ICICI Bank Card XX8002. OTPs are SECRET."}'

# read it back
curl "localhost:4000/api/otps?phone=8796723446&since=$SINCE" -H "x-api-key: $API_KEY"
# → { "success": true, "count": 1, "otps": [{ "otp": "059171", "card_last4": "8002", "amount": "70900.00", ... }] }
```

Scripts: `npm run dev` (watch), `npm start` (tsx), `npm run start:prod` (compiled `dist/index.js`), `npm run build:all`
(UI + server), `npm run test:all` (everything), `npm run typecheck`.

---

## 3. Configuration (`.env`)

Copy `.env.example` to `.env`. **`.env` is git-ignored and must never be committed.** Never paste its values into chat, tickets or logs.

| Var | Default | Purpose |
|---|---|---|
| `PORT` | `4000` | HTTP port (hosts like Hostinger set it for you) |
| `MONGO_URI` | `mongodb://localhost:27017/sms-otp` | MongoDB connection string. **Put the database name in it** (see section 4) |
| `SMS_API_TOKEN` | none | The forwarder sends it as `Authorization: Bearer …`. Unset → webhook returns **503** |
| `API_KEY` | none | Scripts send it as `x-api-key`. Unset → `/api/*` returns **503** |
| `ADMIN_PASSWORD` | none | Password for the admin area of the web UI. Unset → admin login returns 503 |
| `SESSION_SECRET` | random per boot | Long random string that signs the admin cookie. Set it, or admins are logged out on every restart |
| `OTP_LOOKBACK_SECONDS` | `30` | An OTP that arrived up to this many seconds *before* a lookup started can still be returned |
| `OTP_REQUEST_TTL_MINUTES` | `5` | How long a lookup waits for its OTP |
| `OTP_REQUEST_IP_LIMIT` | `30` | OTP lookups per IP per 10 minutes |
| `ADMIN_LOGIN_IP_LIMIT` | `10` | Admin login attempts per IP per 15 minutes |
| `RAW_LOG_TTL_DAYS` | `30` | Raw log entries auto-delete after N days (`0` = keep forever) |
| `WEBHOOK_DEDUPE` | `false` | `true` drops byte-identical retries from the forwarder |

Generate strong secrets with: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
(use a different value for each of `SMS_API_TOKEN`, `API_KEY`, `ADMIN_PASSWORD`, `SESSION_SECRET`).

---

## 4. MongoDB setup

Any MongoDB 5+ works: local, Docker, or MongoDB Atlas. The server creates collections and indexes automatically on first start.

**Connection string (always include the database name):**

```
mongodb://127.0.0.1:27017/sms-otp
mongodb+srv://<user>:<password>@<cluster>/sms-otp?retryWrites=true&w=majority
```

If you leave the database name out, MongoDB silently uses a database called `test`, and your data seems to "disappear" when you look
in the wrong place. Always check `MONGO_URI` ends with `/sms-otp` (or your chosen name) before the `?`.

**Atlas:** create a database user, add the server's outbound IP to *Network Access* (or `0.0.0.0/0` while testing), copy the connection
string. Special characters in the password must be URL-encoded.

**Collections**

| Collection | Holds | Notes |
|---|---|---|
| `otp_messages` | every received SMS: `sender, recipient, operator, message, otp, card_last4, amount, parser, matched, received_at` | `otp` is a **string** (keeps leading zeros) |
| `raw_message_logs` | raw forwarder requests + outcome | TTL index: auto-deletes after `RAW_LOG_TTL_DAYS` |
| `phones` | `phone, operator, label, isActive` | one row per managed number |
| `accounts` | `phone, passwordHash, isActive, lastUsedAt` | password stored only as an scrypt hash |
| `otp_requests` | OTP lookups in progress (token stored hashed) | TTL index: deleted after 7 days; unique index stops one OTP going to two requesters |

To look at data: MongoDB Compass → connect with the same `MONGO_URI` → database `sms-otp` → `otp_messages` (sort by `received_at` descending).

---

## 5. Android forwarder setup

On the Android phone that holds the SIM, install an SMS-forwarder app that can call a webhook (HTTP POST with JSON and custom headers).

| Setting | Value |
|---|---|
| **URL** | `https://<your-host>/sms/receive` (or `https://<your-host>/api/sms/receive`: same handler, same token) |
| **Method** | `POST` |
| **Header** | `Authorization: Bearer <SMS_API_TOKEN>` (the value from the server's `.env`) |
| **Content-Type** | `application/json` |
| **Body (JSON)** | `{"message":"%t - %s (%c) <br/>Message: %m (%d)","subject":"You have a new SMS at the number %i"}` |

What the placeholders mean: `%s` sender id (e.g. `ICICIB`), `%m` message text, `%i` **this phone's own number**, `%t` type (Incoming), `%c` SIM slot, `%d` time.

The server reads the **receiving phone number from `subject`** and the **bank sender from `message`**. So:
- `%i` must really contain the phone number (some phones/SIMs don't expose it; if it's blank, set the number in the app manually, or send the optional `recipient` field).
- Do not change the wording of the `subject` text carelessly; the server looks for the number after it.

Also accepted: a plain body `{"sender":"ICICIB","message":"…","recipient":"8796723446"}` (`recipient` optional; without it the row is stored as unmatched).

**Phone-side checklist:** grant the app SMS permission; disable battery optimisation for it (otherwise Android kills it and SMS stop forwarding); keep mobile data/Wi-Fi on; test with a real SMS or "send test".

**Test the server side without the phone:** use the `curl` in section 2, or check `GET /api/logs` (section 9): if the forwarder reached the server, there is a raw-log entry even when parsing failed. If there is **no** entry at all, the request never arrived or the token was wrong (wrong-token requests are rejected with 401 before logging).

---

## 6. The web UI (front end)

**Where:** `https://<your-host>/app/` (the server also redirects `/` to it).
**What it is:** a React + TypeScript single-page app built with Vite, in `web/`. The build output (`web/dist`) is **committed** and served by the same Express
server, so there is no second service to deploy.

### Why it exists
People need an OTP for a specific phone without database access, and an admin needs a friendly way to load hundreds of phone+password pairs.
So there are two areas:

| Area | Who | What it does |
|---|---|---|
| **Get OTP** (public, `/app/`) | anyone who knows a phone number **and** its password | Enter phone + password → server verifies → waits for the next OTP SMS on that phone → shows it **once** |
| **Admin** (`/app/#/admin`) | you, signed in with `ADMIN_PASSWORD` | Accounts table (search, add, edit, disable, delete, bulk delete), **CSV/Excel import**, **Messages** (raw log viewer) |

### Importing phones + passwords (CSV or Excel)
1. Admin → Accounts → **Import**. A **template** can be downloaded from there.
2. File: header row exactly `phone_no,password`. Optional columns: `operator`, `label`.
   ```csv
   phone_no,password,operator
   8796723446,s3cret,JIO
   9876543210,hunter2,AIRTEL
   ```
3. The file is read **in your browser**, previewed with every problem listed by file row number (bad phone, empty password, duplicates), then sent in batches of 100.
4. Existing phones are updated; new ones created. If `operator` is missing it is stored as `UNKNOWN`.
5. Passwords are never trimmed (spaces are real characters). In Excel, format the password column as **Text** or `007` becomes `7`.

Passwords are saved only as scrypt hashes: the system can check a password but nobody, including admins, can read it back. Importing also creates/updates the matching row in `phones`, so incoming SMS for that number are matched.

### Build / develop the UI
```bash
npm run web:dev       # hot-reload UI at http://localhost:5173/app/, proxies the API to PORT
npm run web:build     # builds web/dist (commit it)
npm run build:all     # typecheck + build UI + build server
```
Because the host does not run a build, **always run `npm run build:all` and commit `dist/` and `web/dist/`** after changing code.

---

## 7. API endpoint reference

Auth types: **none**, **Bearer** (`Authorization: Bearer <SMS_API_TOKEN>`), **API key** (`x-api-key: <API_KEY>`),
**Admin** (admin session cookie *or* `x-api-key`), **Phone+password** (the credential is in the request).
If a secret isn't configured, its endpoints return **503**.

### Health
| | |
|---|---|
| `GET /health` | none. `{ok:true}`. Use for uptime monitoring and to confirm a deploy is live |

### Webhook (used by the Android forwarder)
| | |
|---|---|
| `POST /sms/receive` and `POST /api/sms/receive` | **Bearer**. Accepts the forwarder body, logs it raw, parses, stores. Returns `{success, matched, operator, …}`. 400 if the body can't be understood, 401 for a wrong token |

### Phones (which numbers we manage)
| | |
|---|---|
| `POST /api/phones` | **API key**. `{phone, operator, label?}`. Idempotent upsert; operator uppercased; re-activates a deleted phone |
| `GET /api/phones` | **API key**. List |
| `DELETE /api/phones/:phone` | **API key**. Soft delete (`isActive:false`) |

Phones are normalised to 10 digits (non-digits removed; leading `91` / `0` dropped).

### Reading OTPs (for scripts)
| | |
|---|---|
| `GET /api/otps?phone=&since=` | **API key**. OTPs for one phone since a time. Optional `operator`, `limit` (≤100, default 20), `onlyWithOtp` (default true). Why: simple polling when you already know the phone |
| `GET /api/otps/recent?since=` | **API key**. OTPs of **all** phones since a time, newest first. `limit` ≤500 (default 300). Items: `{phone, otp, sender, received_at}`. Why: one poller serves many clients (used by the Transcorp statement downloader). Does **not** mark OTPs as delivered |

`since` is an ISO-8601 timestamp (inclusive). The OTP is always a **string**.

### Phone + password OTP lookup (public; used by the Get OTP page and by automation)
| | |
|---|---|
| `POST /api/otp-requests` | **Phone+password**. Body `{phone_no, password, since?}`. Checks the password and returns `201 {token, expires_at, poll_after_ms}`. Wrong phone or wrong password both give the same `401`; `429` when the phone is locked (5 wrong passwords → 15 min) or the IP is rate-limited |
| `GET /api/otp-requests/:token` | The token. Poll every ~2 s. `{status:"waiting"}` → `{status:"received", otp, card_last4, amount, sender, received_at}`. Delivered **once**; later polls say `already_delivered:true`. `{status:"expired"}` after the TTL |

### Admin (used by the admin UI; also scriptable with `x-api-key`)
| | |
|---|---|
| `POST /api/admin/login` · `POST /api/admin/logout` · `GET /api/admin/me` | Session cookie (HttpOnly, SameSite=Strict). 10 login attempts per IP per 15 min |
| `GET /api/accounts?q=&limit=&skip=` | List/search. **Never** returns passwords or hashes |
| `POST /api/accounts` | Create one |
| `PUT /api/accounts/:phone` | Edit password/operator/label/isActive |
| `DELETE /api/accounts/:phone` | Delete (also deactivates its phone) |
| `POST /api/accounts/bulk-delete` | Delete many |
| `POST /api/accounts/import` | Import ≤500 rows per request; supports a dry run |
| `GET /api/logs` | Raw message log (section 9) |

### Behaviour worth knowing
- **Unregistered phones:** the SMS is still stored (`matched:false`) and `GET /api/otps` returns rows for any phone, registered or not.
- **Operator mismatch** on a query → `200` with an empty list, not an error.
- **Leading zeros** survive: `059171` is returned as `"059171"`.
- Logs never contain OTPs, tokens or the API key.

---

## 8. How each consumer receives an OTP

**A person (web UI).**
1. Open `https://<host>/app/`, enter phone and password, press Get OTP.
2. The page starts a lookup and shows "waiting".
3. Trigger the OTP on the bank/site (the SMS goes to the Android phone → forwarder → server).
4. The OTP appears on the page. It is shown once, and that OTP can't be given to anyone else.

**A script (needs one phone's OTP, with its password).**
```bash
# 1. start (do this just BEFORE you trigger the OTP)
curl -X POST https://<host>/api/otp-requests -H "Content-Type: application/json" \
  -d '{"phone_no":"8796723446","password":"<password>"}'
# → {"success":true,"token":"…","expires_at":"…","poll_after_ms":2000}

# 2. poll until status is "received"
curl https://<host>/api/otp-requests/<token>
# → {"status":"waiting"} … {"status":"received","otp":"059171","card_last4":"8002","amount":"70900.00","sender":"ICICIB","received_at":"…"}
```
Optional `"since":"<ISO time>"` in step 1 = when your own process began; OTPs from before are ignored.

**A trusted backend (many phones, one poller).** Use the API key:
```bash
curl "https://<host>/api/otps/recent?since=2026-12-29T00:00:00Z" -H "x-api-key: $API_KEY"
# → { "count": 2, "otps": [{ "phone": "9333333332", "otp": "620673", "sender": "ICICIB", "received_at": "…" }, …] }
```
or for a single phone: `GET /api/otps?phone=8796723446&since=…`.

---

## 9. Raw message log

Every webhook request that carries a valid token is written to `raw_message_logs` **before** parsing, so nothing the forwarder sends is lost
(even payloads that fail to parse or numbers that aren't registered).

| Field | |
|---|---|
| `received_at`, `path`, `ip` | when / which webhook path / client IP |
| `body` | the payload exactly as received (text, capped at 100 KB) |
| `headers` | `user-agent`, `content-type`, `content-length` only. **Authorization is never stored** |
| `outcome` | `stored`, `unmatched_phone`, `bad_payload` (400), `error` (500) |
| `http_status`, `error`, `duration_ms` | what we replied and why |
| `parsed` | what the server understood (sender, recipient, whether an OTP was found) |

- Requests with a **wrong token** are not logged (they are rejected first). Malformed JSON is logged only if the token was valid.
- Raw bodies contain OTPs, so entries expire after `RAW_LOG_TTL_DAYS`, and `/api/logs` needs the API key / admin login.
- A log write failure never breaks the webhook.

```bash
curl "https://<host>/api/logs?outcome=bad_payload&limit=20" -H "x-api-key: $API_KEY"
curl "https://<host>/api/logs?phone=8796723446&since=2026-12-24T00:00:00Z" -H "x-api-key: $API_KEY"
```
Filters: `since`, `before`, `phone`, `outcome`, `limit` (≤200). Or open **Admin → Messages** in the UI.

---

## 10. Parsers

`parseSms(message, sender?)` picks a **bank parser**, then fills any gap from the **generic** keyword-anchored rules. Each stored row records which parser
read it in `otp_messages.parser` (`icici`, `pine-labs`, `transcorp`, `rbl`, `indusind`, or `generic`).

```
src/services/
  otpParse.ts            # parseSms() + generic rules (keyword-anchored; NO bare-digit fallback)
  parsers/types.ts       # BankParser / Pattern
  parsers/shared.ts      # D = 4-8 digits not inside a longer digit run
  parsers/banks/*.ts     # one file per bank + index.ts registry
```

**Add a bank**
1. Paste its real SMS into `src/scripts/otpParseTest.ts` with the expected `otp`, `last4`, `amount` and `parser` name; run `npm run test:parse`.
2. If it already passes via `generic`, you're done (the test stays as a regression guard).
3. Otherwise copy `parsers/banks/transcorp.ts`: a `matches()` that recognises the bank by sender id or text, plus only the patterns that are special. Register it in `parsers/banks/index.ts`.
4. `npm run test:all`, `npm run build`, commit `dist/`, push, redeploy.

Rules: the OTP is always a string; every OTP pattern must be anchored to a keyword; never add a "first 6 digits" fallback (it would pick up order numbers, amounts, etc.).

---

## 11. Deploying on Hostinger

Live at `https://orderapi.in`. Hostinger runs Node through LiteSpeed (`lsnode`), which has two requirements:

1. **Entry file must be `dist/index.js`** (the compiled JavaScript), *not* `src/index.ts`. lsnode loads the entry with `require()`, which fails
   (`ERR_REQUIRE_ASYNC_MODULE`, HTTP 503) if any file uses top-level `await`. The code has none, and `src/tests/hostinger.test.ts` guards this.
2. **Environment variables are set in hPanel**, because `.env` is not in git: `MONGO_URI`, `SMS_API_TOKEN`, `API_KEY`, `ADMIN_PASSWORD`, `SESSION_SECRET`
   (and optionally the rest from section 3). Do **not** set `PORT`; the host provides it.

**Release steps**
```bash
npm run test:all          # must pass
npm run build:all         # rebuilds dist/ and web/dist/
git add -A && git commit  # include dist/ and web/dist/
git push origin main
```
Then in hPanel: redeploy / restart the Node app. Verify:
- `https://orderapi.in/health` → `{"ok":true}`
- `https://orderapi.in/app/` → the UI loads
- `POST https://orderapi.in/sms/receive` with a wrong token → JSON `401` (proves the new code is live and the route exists)

---

## 12. Tests

`npm run test:all` runs everything: typechecks (server + UI), builds, bank-parser tests, payload tests, API/accounts/UI-logic tests against MongoDB,
the Hostinger `require()` guard, and **real-Chrome end-to-end tests** of every screen (needs Google Chrome installed).

| Command | What |
|---|---|
| `npm run test:parse` | bank SMS regression cases (no DB) |
| `npm run test:flow` | payload shapes (no DB) |
| `npm test` | API, accounts, import-sheet logic, Hostinger guard (needs MongoDB) |
| `npm run test:e2e` | Chrome UI tests |

Tests use throwaway databases and drop them. Point them at a MongoDB with `TEST_MONGO_URI` (defaults to a local one). Some tests boot a real server
that also loads your `.env`, so tests that check "secret unset → 503" must blank that variable explicitly (see `src/tests/api.test.ts`).

---

## 13. Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| Site shows **503** | Hostinger entry file is `src/index.ts` (must be `dist/index.js`), or a required env var is missing. Check the app log in hPanel |
| Webhook returns **503** "SMS webhook disabled" | `SMS_API_TOKEN` is not set on the server |
| Webhook returns **401** | Forwarder's `Authorization: Bearer …` doesn't match `SMS_API_TOKEN` (watch for spaces/quotes) |
| `/api/*` returns **503** | `API_KEY` unset |
| Admin login says 503 | `ADMIN_PASSWORD` unset |
| Forwarder works but I **see no messages** | (a) `MONGO_URI` has no database name, so data is in `test`; (b) you're looking at a different database/cluster than the server uses; (c) no raw-log entry either → request never arrived or token wrong; (d) phone number blank in `subject` (`%i`) |
| Raw log has entries but `otp` is empty | The SMS format isn't recognised. Add its text to the parser tests (section 10) |
| OTP lookup stays "waiting" | The SMS reached a different number, or arrived > `OTP_LOOKBACK_SECONDS` before the request started. Pass `since` |
| "Invalid phone or password" for a valid account | Account is disabled, or the password has different spacing/case. Passwords are exact |
| `429` on lookup / login | Rate limit or lockout (5 wrong passwords per phone = 15 min). Wait, or raise the env limits |
| Leading zero lost in Excel import | Format the password column as Text before saving |
| Port already in use locally | Change `PORT` in `.env` |

---

## 14. Project layout

```
src/
  index.ts config.ts db.ts
  models/    Phone.ts OtpMessage.ts RawMessageLog.ts Account.ts OtpRequest.ts
  lib/       phone.ts auth.ts rawLog.ts password.ts session.ts rateLimit.ts
  services/  otpParse.ts smsService.ts accountService.ts otpRequestService.ts parsers/
  routes/    phones.ts sms.ts logs.ts accounts.ts admin.ts otpRequests.ts   # sms.ts = POST /sms/receive + GET /api/otps[/recent]
  scripts/   otpParseTest.ts smsPayloadTest.ts
  tests/     api / accounts / sheet / hostinger / e2e
web/         React UI (Vite) → builds to web/dist
dist/        compiled server (committed; this is what Hostinger runs)
```
