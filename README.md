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
| `WEBHOOK_DEDUPE` | default `false`. `true` drops byte-identical retries (hash of sender+message+subject) |

## Endpoints

| Method & path | Auth | Notes |
|---|---|---|
| `GET /health` | none | `{ok:true}` |
| `POST /api/phones` | `x-api-key` | `{phone, operator, label?}`; idempotent upsert; operator uppercased; re-activates |
| `GET /api/phones` | `x-api-key` | list |
| `DELETE /api/phones/:phone` | `x-api-key` | soft delete (`isActive:false`) |
| `POST /sms/receive` | Bearer | forwarder webhook (also served at `/api/sms/receive`, same token) |
| `GET /api/otps` | `x-api-key` | `phone`, `since` (required, inclusive), `operator`, `limit` (≤100, default 20), `onlyWithOtp` (default true) |

Phones are normalized (digits only; leading `91`/`0` dropped) and must end up 10 digits.

### Design choices
- **Unregistered phones**: SMS is still stored (`matched:false`, `operator:""`), and `GET /api/otps` returns
  rows for any phone *regardless* of registration (auditability). Each item carries `matched`.
- **Operator mismatch** on query → `200` with an empty list, never a 400.
- **OTP is always a string** end to end (parser → Mongo → JSON), so `059171` keeps its zero.
- **Shape A** (`{sender, message}`) has no device number, so it accepts an optional `recipient` field; without it the row is stored unmatched.
- Logs never contain the OTP, token or API key — only `otp=yes/no`, phone suffix, matched, operator.

## Register a phone

```bash
curl -X POST http://localhost:4000/api/phones \
  -H "x-api-key: $API_KEY" -H "Content-Type: application/json" \
  -d '{"phone":"8796723446","operator":"jio","label":"Card phone 1"}'
```

## Point the Android forwarder at the server

- **URL:** `https://<your-host>/sms/receive` or `https://<your-host>/api/sms/receive` (method `POST`, JSON body)
- **Header:** `Authorization: Bearer <SMS_API_TOKEN>`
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
  models/   Phone.ts OtpMessage.ts
  lib/      phone.ts auth.ts
  services/ otpParse.ts smsService.ts
  routes/   phones.ts sms.ts          # sms.ts = POST /sms/receive + GET /api/otps
  scripts/  otpParseTest.ts smsPayloadTest.ts
```

Adding a bank: paste its SMS into `otpParseTest.ts` with expected values first, then adjust `otpParse.ts`.
