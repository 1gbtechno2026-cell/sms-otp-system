# Handover: SMS OTP Storage & Retrieval

For whoever takes this project over. Read this, then [README.md](README.md) for the full reference.
**No secrets are in this file or in git.** They live in the host's environment settings and in the owner's local `.env`; ask the previous owner for them through a secure channel.

## 1. What this system does (one paragraph)

An Android phone with the SIM forwards every incoming SMS to `POST /sms/receive`. The server logs the raw request, parses the OTP, card last-4 and
amount, and stores it in MongoDB. People use a web page (`/app/`) to enter a phone number + password and get the OTP that arrives on that phone;
scripts use the same flow as an API, or read OTPs for all phones with `GET /api/otps/recent`. An admin area manages phone+password accounts
(single, or CSV/Excel import).

## 2. Where things are

| Thing | Location |
|---|---|
| Source code | GitHub: `1gbtechno2026-cell/sms-otp-system`, branch `main` |
| Production | `https://orderapi.in` (Hostinger Node hosting, LiteSpeed `lsnode`) |
| Web UI | `https://orderapi.in/app/` (admin: `/app/#/admin`) |
| Health check | `https://orderapi.in/health` |
| Database | MongoDB; the connection string is `MONGO_URI` in the host's env settings; database name `sms-otp` |
| Forwarder | An Android phone running an SMS-forwarder app (see README section 5) |
| Secrets | Host env settings (hPanel) and the owner's local `.env`. **Not in git** |

## 3. Secrets inventory (names only)

| Name | Used by | If lost / leaked |
|---|---|---|
| `SMS_API_TOKEN` | the forwarder (Bearer) | Generate a new one, set it on the host **and** in the forwarder app, redeploy |
| `API_KEY` | scripts calling `/api/*` | Rotate on the host, then update every script that uses it |
| `ADMIN_PASSWORD` | admin login | Change on the host; sessions stay valid until `SESSION_SECRET` changes |
| `SESSION_SECRET` | signs admin cookies | Change to log every admin out |
| `MONGO_URI` | database | Rotate the DB user's password in MongoDB/Atlas, update the host |

Account passwords are stored only as scrypt hashes: they **cannot be recovered**; to reset one, edit the account in the admin UI.

## 4. Current state (as of 2026-12-29)

- Code on `main` includes: webhook + raw log, per-bank parsers, `/api/sms/receive` alias, phones API, `/api/otps`, **`/api/otps/recent`**, accounts UI (CSV/Excel import, CRUD), phone+password OTP lookup, admin login.
- Verified locally: `npm run test:all` passes: 96 backend tests, 22 real-Chrome end-to-end tests, parser and payload tests.
- **What is live on `orderapi.in` may be older than `main`.** Before this handover the live site was last confirmed running the earlier version (webhook, phones, logs, `/api/sms/receive`) *without* the accounts UI. After pushing, **redeploy** and run the checks in section 6.
- The `transcorp` branch on GitHub (adds `/api/otps/recent`, made on another PC) has been merged into `main`. It can be deleted.
- The loose files in the project folder root (`OtpMessage.ts`, `index.ts`, `otpCard.ts`, `otpParse.ts`, `otpParseTest.ts`, `sms.ts`, `smsOtp.ts`) are **not part of this project**, are untracked, and are not deployed. Safe to delete.

## 5. Known open items

1. **"I can't see messages" (unresolved at handover).** The owner reported not seeing messages after setting up the forwarder. The cause was never confirmed. Work through, in order:
   1. `https://orderapi.in/health` OK?
   2. Forwarder URL is `https://orderapi.in/sms/receive` (or `/api/sms/receive`), method POST, header `Authorization: Bearer <SMS_API_TOKEN>` matches the server value exactly.
   3. Check the raw log (admin → Messages, or `GET /api/logs`). Entry present → the request arrived; read its `outcome`. **No entry** → request never arrived or token wrong (wrong-token requests aren't logged).
   4. `MONGO_URI` contains a database name (`…/sms-otp`). Otherwise data lands in `test`.
   5. The forwarder's subject contains the phone number (`%i` filled in).
2. **Hostinger entry file must be `dist/index.js`.** If it's `src/index.ts` the site returns 503.
3. **Env vars must be set on the host**: `MONGO_URI`, `SMS_API_TOKEN`, `API_KEY`, `ADMIN_PASSWORD`, `SESSION_SECRET`. Without `ADMIN_PASSWORD` the admin area is disabled; without `SESSION_SECRET` admins are logged out on every restart.
4. **`/api/otps/recent` returns OTPs of every phone to anyone holding `API_KEY`.** Treat the key like a master credential and give it only to trusted backends.
5. **Rate limiting is in memory.** It resets on restart and is per server process. Fine for one instance; use a shared store if the app is ever scaled to several instances.
6. **Hashing cost:** each password check/import row takes about 35 ms (scrypt). Imports are batched (100 per request) for this reason.

## 6. Everyday operations

**Deploy a change**
```bash
npm run test:all            # must pass (needs MongoDB + Google Chrome)
npm run build:all           # rebuilds dist/ and web/dist/ (both are committed)
git add -A && git commit -m "…" && git push origin main
```
Then redeploy/restart in hPanel and verify:
- `GET /health` → `{"ok":true}`
- `/app/` loads
- `POST /sms/receive` with a wrong token → JSON `401`; with a correct token and a test body → `200`

**Add or change phone accounts:** admin UI → Accounts (add / edit / import CSV or Excel with `phone_no,password[,operator,label]`).

**Rotate the forwarder token:** set a new `SMS_API_TOKEN` on the host → redeploy → update the Bearer value in the forwarder app → send a test SMS → confirm in Messages.

**Support a new bank's SMS format:** add the sample SMS to `src/scripts/otpParseTest.ts` first; see README section 10.

**Look at the data:** MongoDB Compass with the same `MONGO_URI`; collections `otp_messages`, `raw_message_logs`, `phones`, `accounts`, `otp_requests`.

**Data retention:** raw log entries auto-delete after `RAW_LOG_TTL_DAYS` (30). OTP lookups are deleted after 7 days. `otp_messages` is never auto-deleted; archive or prune it if it grows large.

## 7. Design rules to keep (they exist for reasons)

- The OTP is **always a string** end to end (leading zeros).
- OTP regexes must be **anchored to a keyword**. Never add a "first N digits" fallback: it would return order numbers or amounts as OTPs.
- **Never log** OTPs, tokens, the API key or passwords. The raw log never stores the `Authorization` header.
- Passwords are **never trimmed**, and never returned by any API.
- **No top-level `await`** anywhere in the server code (breaks Hostinger). `src/tests/hostinger.test.ts` fails if one is added.
- Wrong phone and wrong password return the **same** 401 (no account enumeration).
- Each OTP is delivered to **one** lookup only (unique index on `otp_requests.otp_message_id`).
- Commit `dist/` and `web/dist/`: the host does not build.
- Never commit `.env`.

## 8. Tech summary

Node 20+, TypeScript (ESM, imports end in `.js`), Express 4, Mongoose 8, Zod; UI: Vite + React 19 + TypeScript; tests: `node:test` via `tsx`,
Playwright-core driving system Chrome. Folder map: README section 14.

## 9. Test setup notes

- Backend tests need a reachable MongoDB (`TEST_MONGO_URI`, default local). They use throwaway databases.
- End-to-end tests need Google Chrome installed.
- Tests that boot a real server inherit your local `.env`, so any "secret not set → 503" test must blank every related variable explicitly (a recent fix: `ADMIN_PASSWORD`).
- If the whole backend suite fails with `ECONNREFUSED`, MongoDB isn't running.

## 10. Handover checklist

- [ ] Access to the GitHub repository
- [ ] Access to Hostinger hPanel for `orderapi.in` (entry file, env vars, redeploy)
- [ ] Access to the MongoDB deployment (Atlas/local) and its connection string
- [ ] The four secrets received securely (`SMS_API_TOKEN`, `API_KEY`, `ADMIN_PASSWORD`, `SESSION_SECRET`)
- [ ] Access to the Android phone / forwarder app configuration
- [ ] Ran `npm run test:all` locally and it passed
- [ ] Redeployed, and all checks in section 6 passed
- [ ] Sent a real SMS and saw it in admin → Messages
- [ ] Decided what to do about the open items in section 5
