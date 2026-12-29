# SMS OTP Storage & Retrieval

Node 20+ / TypeScript / Express 4 / MongoDB (Mongoose 8) / Zod. An Android SMS-forwarder app posts incoming
bank SMS to a webhook; the server parses OTP, card last-4 and amount, stores everything, and exposes a query API.

## Setup

```bash
cp .env.example .env      # edit the secrets
npm install
npm run dev               # or: npm start
npm run test:parse        # bank-SMS regression tests (no DB)
npm run test:flow         # payload-shape tests (no DB)
npm run typecheck
```

| Var | Purpose |
|---|---|
| `PORT` | default 4000 |
| `MONGO_URI` | e.g. `mongodb://localhost:27017/sms-otp` |
| `SMS_API_TOKEN` | forwarder sends it as `Authorization: Bearer …`. Unset → `/sms/receive` returns 503 |
| `API_KEY` | clients send it as `x-api-key`. Unset → `/api/*` returns 503 |
| `ADMIN_PASSWORD` | password for the admin UI (`/app/#/admin`). Unset → admin login returns 503 |
| `SESSION_SECRET` | long random string that signs the admin session cookie (set it, or sessions end on every restart) |
| `OTP_LOOKBACK_SECONDS` | default `30`. An OTP that arrived up to this long *before* a lookup started can still be returned |
| `OTP_REQUEST_TTL_MINUTES` | default `5`. How long a lookup waits for the OTP |
| `OTP_REQUEST_IP_LIMIT` / `ADMIN_LOGIN_IP_LIMIT` | default `30` per 10 min / `10` per 15 min, per IP |
| `RAW_LOG_TTL_DAYS` | default `30`. Raw webhook log entries auto-delete after this many days (`0` = keep forever) |
| `WEBHOOK_DEDUPE` | default `false`. `true` drops byte-identical retries (hash of sender+message+subject) |

## Endpoints

| Method & path | Auth | Notes |
|---|---|---|
| `GET /health` | none | `{ok:true}` |
| `POST /api/phones` | `x-api-key` | `{phone, operator, label?}`; idempotent upsert; operator uppercased; re-activates |
| `GET /api/phones` | `x-api-key` | list |
| `DELETE /api/phones/:phone` | `x-api-key` | soft delete (`isActive:false`) |
| `POST /sms/receive` | Bearer | forwarder webhook (also served at `/api/sms/receive`, same token) |
| `GET /api/logs` | `x-api-key` | raw log of every forwarder request (see below) |
| `GET /api/otps` | `x-api-key` | `phone`, `since` (required, inclusive), `operator`, `limit` (≤100, default 20), `onlyWithOtp` (default true) |
| `GET /api/otps/recent` | `x-api-key` | OTPs of **all** phones since `since` (required, inclusive), `limit` (≤500, default 300), newest first. One poller can serve many clients (used by the Transcorp statement downloader). |

Phones are normalized (digits only; leading `91`/`0` dropped) and must end up 10 digits.

### Design choices
- **Unregistered phones**: SMS is still stored (`matched:false`, `operator:""`), and `GET /api/otps` returns
  rows for any phone *regardless* of registration (auditability). Each item carries `matched`.
- **Operator mismatch** on query → `200` with an empty list, never a 400.
- **OTP is always a string** end to end (parser → Mongo → JSON), so `059171` keeps its zero.
- **Shape A** (`{sender, message}`) has no device number, so it accepts an optional `recipient` field; without it the row is stored unmatched.
- Logs never contain the OTP, token or API key — only `otp=yes/no`, phone suffix, matched, operator.

## Web UI: accounts + "Get OTP"

Open **`https://<host>/app/`** (served by this same server; `/` redirects there).

- **Get OTP** (public page): enter a phone number and its password. The server checks the password, then waits for the OTP
  that arrives on that phone and shows it (once). 5 wrong passwords lock that phone for 15 min; lookups are rate-limited per IP.
- **Admin** (`#/admin`, sign in with `ADMIN_PASSWORD`):
  - **Accounts**: list / search / add / edit / disable / delete (single and bulk).
  - **Import CSV / Excel**: header row `phone_no,password` (optional `operator`, `label`). The file is parsed in the browser,
    previewed with per-row problems (file row numbers), then imported in batches. Existing phones are updated.
    Passwords are never trimmed. In Excel, format the password column as *Text* to keep leading zeros (`007`).
  - **Messages**: the raw webhook log (below), filterable, with the raw body on demand.
- Passwords are stored only as scrypt hashes: they can be checked, never read back.
- Accounts also create/update the `phones` row (operator defaults to `UNKNOWN` if the file has no operator column),
  so incoming SMS keep matching. Deleting an account deactivates its phone.

### Same lookup as an API (for automation)

```bash
# 1. start (checks the password) -> token
curl -X POST https://<host>/api/otp-requests -H "Content-Type: application/json" \
  -d '{"phone_no":"8796723446","password":"<password>"}'
#    -> {"success":true,"token":"…","expires_at":"…","poll_after_ms":2000}
#    optional "since":"<ISO time>" = when your own process began (OTPs from before that are ignored)

# 2. poll every ~2s until status is "received"
curl https://<host>/api/otp-requests/<token>
#    -> {"status":"waiting"} … then {"status":"received","otp":"059171","card_last4":"8002","amount":"70900.00","sender":"ICICIB","received_at":"…"}
#    an OTP is delivered ONCE; later polls return {"status":"received","already_delivered":true}; after the TTL: {"status":"expired"}
```
Wrong phone/password both return the same `401` (no account enumeration); `429` when locked or rate-limited.
Each OTP can be handed to only one lookup, even if several race for it.

### Admin API
`/api/accounts` (GET list `?q=&limit=&skip=`, POST, PUT `/:phone`, DELETE `/:phone`, POST `/bulk-delete`, POST `/import`)
and `/api/admin/{login,logout,me}`. Accepts the admin session cookie **or** `x-api-key`. Lists never contain passwords.

### Building the UI
`web/` is a Vite + React + TypeScript app. `npm run build:all` typechecks and builds the UI (`web/dist`) and the server (`dist`);
both are committed so hosts without a build step just run `dist/index.js`. `npm run web:dev` runs the UI with hot reload
(proxying the API to `PORT`).

## Tests
`npm run test:all` runs everything: typechecks (server + UI), bank-parser tests, payload tests, API/accounts/UI-logic tests
against MongoDB, then **real-Chrome end-to-end tests** of every screen (`npm run test:e2e`, needs Google Chrome installed).
Set `TEST_MONGO_URI` to point the tests at a MongoDB (they use throwaway databases and drop them).

## Raw message log

Every authenticated request to the webhook is written to the `raw_message_logs` collection **before** parsing,
so nothing the forwarder sends is lost, even payloads that fail to parse or phones that aren't registered.

| Field | |
|---|---|
| `received_at`, `path`, `ip` | when / which webhook path / client IP |
| `body` | the payload exactly as received (text, capped at 100 KB) |
| `headers` | `user-agent`, `content-type`, `content-length` only. **Authorization is never stored** |
| `outcome` | `stored`, `unmatched_phone`, `bad_payload` (400), `error` (500) |
| `http_status`, `error`, `duration_ms` | what we replied and why |
| `parsed` | `{sender, recipient, matched, operator, has_otp}` (no OTP value) |
| `otp_message_id` | link to the saved `otp_messages` row |

- Requests with a wrong token are **not** logged. Malformed JSON is logged only when the token is valid.
- A failure to write a log entry never affects the webhook response.
- Raw bodies contain OTPs, so entries expire after `RAW_LOG_TTL_DAYS` (30) and `/api/logs` needs the API key.

```bash
# newest 20 failures, then page back with next_before
curl "localhost:4000/api/logs?outcome=bad_payload&limit=20" -H "x-api-key: $API_KEY"
# everything for one phone since a time
curl "localhost:4000/api/logs?phone=8796723446&since=2026-12-24T00:00:00Z" -H "x-api-key: $API_KEY"
```
Filters: `since`, `before`, `phone`, `outcome`, `limit` (≤200).

## Register a phone

```bash
curl -X POST http://localhost:4000/api/phones \
  -H "x-api-key: $API_KEY" -H "Content-Type: application/json" \
  -d '{"phone":"8796723446","operator":"jio","label":"Card phone 1"}'
```

## Point the Android forwarder at the server

- **URL:** `https://<your-host>/sms/receive` or `https://<your-host>/api/sms/receive` (method `POST`, JSON body)
- **Header:** `Authorization: Bearer <SMS_API_TOKEN>`
- Forwarder template (verified): message `%t - %s (%c) <br/>Message: %m (%d)`, subject `You have a new SMS at the number %i`.
- Body: the app's default `{"subject": "SMS received at the number 8796723446", "message": "Incoming - ICICIB (SIM1)<br/>Message: …"}`.
  The receiving phone is read from `subject`; the bank sender from `message`.

## Full flow

```bash
export API_KEY=change-me-api-key SMS_API_TOKEN=change-me-webhook-token

# 1. register
curl -X POST localhost:4000/api/phones -H "x-api-key: $API_KEY" -H "Content-Type: application/json" \
  -d '{"phone":"8796723446","operator":"JIO"}'

# 2. simulate the forwarder
SINCE=$(date -u +%Y-%m-%dT%H:%M:%SZ)
curl -X POST localhost:4000/sms/receive -H "Authorization: Bearer $SMS_API_TOKEN" -H "Content-Type: application/json" \
  -d '{"subject":"SMS received at the number 8796723446","message":"Incoming - ICICIB (SIM1)<br/>Message: 059171 is the OTP for the transaction of INR 70900.00 on your ICICI Bank Card XX8002. OTPs are SECRET."}'

# 3. query by phone + since (operator optional)
curl "localhost:4000/api/otps?phone=8796723446&since=$SINCE&operator=JIO" -H "x-api-key: $API_KEY"
```

Response:

```json
{ "success": true, "phone": "8796723446", "operator": "JIO", "since": "…", "count": 1,
  "otps": [{ "otp": "059171", "card_last4": "8002", "amount": "70900.00", "sender": "ICICIB",
             "matched": true, "received_at": "…" }] }
```

## Layout

```
src/
  index.ts config.ts db.ts
  models/   Phone.ts OtpMessage.ts RawMessageLog.ts Account.ts OtpRequest.ts
  lib/      phone.ts auth.ts rawLog.ts password.ts session.ts rateLimit.ts
  services/ otpParse.ts smsService.ts parsers/
  routes/   phones.ts sms.ts logs.ts accounts.ts admin.ts otpRequests.ts  # sms.ts = POST /sms/receive + GET /api/otps
  scripts/  otpParseTest.ts smsPayloadTest.ts
  tests/    api / accounts / sheet / e2e
web/        # React UI (Vite)
```

## Parsers

`parseSms(message, sender?)` picks a **bank parser** for the SMS, then fills any gap from the **generic**
keyword-anchored rules. Each stored row records which one read it in `otp_messages.parser`
(`icici`, `pine-labs`, `transcorp`, `rbl`, `indusind`, or `generic`).

```
src/services/
  otpParse.ts            # parseSms() + generic rules (keyword-anchored; NO bare-digit fallback)
  parsers/types.ts       # BankParser / Pattern
  parsers/shared.ts      # D = 4-8 digits not inside a longer digit run
  parsers/banks/*.ts     # one file per bank + index.ts registry
```

**Add a bank:**
1. Paste its real SMS into `src/scripts/otpParseTest.ts` with the expected `otp`, `last4`, `amount` and `parser` name. Run `npm run test:parse`.
2. If it already passes via `generic`, you are done (the test stays as a regression guard).
3. Otherwise create `parsers/banks/<bank>.ts` (copy `transcorp.ts`): a `matches()` that recognises the bank by sender id or text, plus only the patterns that are special. Register it in `parsers/banks/index.ts`.
4. `npm run test:all`, then `npm run build` (commits `dist/`), push, redeploy.

Rules: the OTP is always a string; every OTP pattern must be anchored to a keyword; never add a "first 6 digits" fallback.
