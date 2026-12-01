# Security testing report: Lash by Rita

**Date:** 2026-12-01
**Scope:** `server/app.py` (FastAPI), `public/` (site + admin), `vercel.json`, dependencies.
**Environment:** local server with a throwaway SQLite database. No testing was run
against production, and no production data was read or changed.

## Method

| Tool | What it covered | Result |
| --- | --- | --- |
| `pytest tests/test_security.py` (27 tests) | Injection, XSS, CSRF, CORS, auth, rate limits, exposure, headers, error leakage | 27/27 pass after fixes (8 failed on the original code) |
| `pytest tests/test_api.py` (16 tests) | Validation and access-control behaviour | 16/16 pass |
| Bandit 1.9 (static analysis, Python) | `server/` | No issues |
| pip-audit (dependency CVEs) | `requirements.txt` + the dev venv | No known vulnerabilities (the venv's own `pip` 25.0.1 had 2 advisories and was upgraded; it is not deployed) |
| npm audit | `tests/e2e` (playwright-core, test-only) | 0 vulnerabilities |
| Browser test (`tests/e2e/qa.mjs`) | CSP really blocks an injected inline script; visitor text renders as text on the site and in admin | Pass |
| Manual code review | All HTML/JS/Python | Findings below |

OWASP ZAP and ESLint are not installed on this machine, and the project has no JS
build tooling. In their place: the Python tests above, a grep for dangerous
sinks (`innerHTML`, `eval`, `document.write`, inline handlers, inline styles),
and `node --check` on every JS file.

## Findings

Severity is for this site (a small booking site holding names and phone numbers).

### 1. Admin lockout did not stop password guessing: High → fixed
- **What:** After 10 wrong passwords the server returned 429, but it checked the
  password *before* the lockout. During a lockout, wrong guesses got 429 and the
  right guess still got 200, so an attacker could keep guessing indefinitely.
- **Where:** `require_admin`, all `/api/admin/*` endpoints.
- **Impact:** Brute-force access to every client's name and phone number, and the
  ability to cancel bookings.
- **Fix:** The lockout is now checked first. A locked-out device gets 429 even
  with the correct password.
- **Retest:** `test_admin_lockout_also_blocks_the_correct_password` fails on the original code and passes now.

### 2. Rate limits could be bypassed by spoofing `X-Forwarded-For`: High → fixed
- **What:** The client IP was taken from the first `X-Forwarded-For` value, which
  the client controls. Sending a different value per request reset every limit.
- **Where:** `client_ip()`, used by the booking and admin limiters.
- **Impact:** Unlimited fake bookings (filling Rita's calendar) and unlimited admin guesses.
- **Fix:** `client_key()` trusts forwarding headers only on Vercel (whose edge
  overwrites them) and uses the socket address everywhere else. The IP is hashed
  before storage.
- **Retest:** `test_spoofed_forwarded_for_does_not_bypass_rate_limit` and
  `test_admin_lockout_cannot_be_bypassed_with_forwarded_for` fail on the original and pass now.

### 3. Rate limits didn't work on serverless hosting: High → fixed
- **What:** The limiters lived in process memory. On Vercel each function
  instance has its own memory and instances are recycled, so the counters
  effectively reset all the time.
- **Fix:** Limits are stored in the database (`rate_events`), shared by all
  instances: 5 bookings, 5 messages and 10 failed admin logins per device per 10 minutes.
- **Retest:** The rate-limit tests now pass against the database-backed limiter.
  Browser QA hit the booking limit as expected on its 6th run within 10 minutes.

### 4. One phone number could book every slot: Medium → fixed
- **What:** Nothing limited how many slots one person could hold.
- **Fix:** At most 3 upcoming (non-cancelled) bookings per phone number
  (`MAX_LIVE_BOOKINGS_PER_PHONE`). Further attempts get a 409 with Rita's number.
- **Retest:** `test_one_phone_cannot_take_every_slot` passes.

### 5. Control characters / NUL bytes reached the database: Medium → fixed
- **What:** Names and notes were saved with any characters. Postgres rejects NUL
  bytes, so such a request caused a 500 error in production, and control
  characters could garble the admin view.
- **Fix:** `clean_line` / `clean_block` strip control characters from all text fields.
- **Retest:** `test_control_characters_are_rejected_or_stripped` passes.

### 6. No security headers: Medium → fixed
- **What:** No CSP, `nosniff`, framing protection or referrer policy.
- **Impact:** Any future XSS bug could run freely and steal the admin password,
  and the admin page could be framed for clickjacking.
- **Fix:** A strict CSP (`script-src 'self'`, no inline scripts allowed) plus
  `X-Content-Type-Options`, `X-Frame-Options: DENY` / `frame-ancestors 'none'`,
  `Referrer-Policy`, `Permissions-Policy`, `COOP`, and HSTS in production. Set in
  `vercel.json` (production) and in server middleware (local + API). All inline
  CSS/JS was moved into files so the CSP needs no `unsafe-inline`.
- **Retest:** `test_security_headers` passes. In the browser, an injected inline `<script>` is blocked.

### 7. API schema publicly exposed: Low → fixed
- **What:** `/openapi.json` listed every endpoint, including the admin ones.
- **Fix:** `openapi_url=None`.
- **Retest:** `test_api_schema_not_public` passes.

### 8. Admin responses cacheable: Low → fixed
- **What:** Admin JSON (client names/phones) had no `Cache-Control`.
- **Fix:** `Cache-Control: no-store` on all `/api/` responses.
- **Retest:** `test_admin_responses_not_cached` passes.

### 9. Local dev server listened on all network interfaces: Low → fixed
- **What:** `uvicorn.run(host="0.0.0.0")` exposed the dev server, and its admin
  page, to everyone on the same Wi-Fi.
- **Fix:** Defaults to `127.0.0.1`. Set `HOST=0.0.0.0` deliberately for phone testing.

## Checked and found OK

| Area | Result |
| --- | --- |
| SQL injection | All queries use bound parameters. Payloads in every field, query string and path are stored or treated as text. Tables are intact (`test_sql_injection_*`). NoSQL: not applicable. |
| XSS | All visitor-supplied text is rendered with `textContent` on the site and in admin, with no `innerHTML` with data and no `eval`. Plus the CSP (above). |
| CSRF | Admin auth is a header token, not a cookie, so browsers never attach it cross-site. Form-encoded and `text/plain` cross-site POSTs are rejected (`test_form_encoded_cross_site_post_is_not_accepted`). |
| CORS | No CORS headers are sent, so other sites can't read responses (`test_no_permissive_cors`). |
| Access control | All admin endpoints require the password, including the new messages endpoints (`test_admin_requires_password`, `test_admin_messages_require_password`). Constant-time comparison (`hmac.compare_digest`). |
| Sensitive data exposure | `/api/availability` returns times only. The contact endpoint echoes nothing personal. Private files (`.env.local`, `server/`, `data/`, `../` traversal) return 404. Server errors return a generic message and the details go to the server log only (`test_server_errors_do_not_leak_internals`). |
| Hardcoded secrets | None in tracked files. `.env*` is git-ignored, and `.env.local` was never committed (git history checked). |
| Price tampering | The server sets the price from its own table and ignores any `price` sent (`test_price_comes_from_server_not_client`). |
| File uploads | None exist. |
| Sessions / cookies | No cookies are used. The admin password sits in `sessionStorage` for that tab only and is cleared on log out or tab close. |

## Residual risks (not fixed, or not testable here)

1. **Admin auth is a single shared password.** It is sent on every request and
   held in `sessionStorage`. The strict CSP greatly reduces XSS theft, but there's
   no per-user accounts, 2FA or server-side session expiry. Use a long, unique
   passphrase. Upgrading to login sessions with expiring HttpOnly cookies would be
   an auth change, so it needs your approval.
2. **Distributed abuse.** Rate limits are per device/IP. Many IPs could still fill
   the calendar with fake bookings (each phone number is capped at 3). If that
   happens, enable Vercel Firewall rate-limiting / BotID.
3. **Postgres-specific code paths were not executed locally.** psycopg's binary
   is blocked by Windows Application Control on this PC, so tests run on SQLite.
   The new SQL is standard (`CREATE TABLE IF NOT EXISTS`, `BIGINT`, `COUNT(*)`),
   but **check a Vercel preview deployment before production.**
4. **Production headers not yet verified live.** `vercel.json` headers apply
   after the next deploy. Check with `curl -I https://lash-by-rita.vercel.app`.
5. **No dynamic scanner (OWASP ZAP)** was available. A ZAP baseline scan against a
   preview deployment is recommended.
6. **Third-party fonts.** Google Fonts are allowed in the CSP. Self-hosting them
   would remove that dependency.

Passing tests do not prove the application is secure. They show that the
specific issues above were reproduced, fixed, and no longer reproduce.
