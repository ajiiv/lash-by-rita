# Lash by Rita

Booking website for **Lash by Rita**, lashes in Bingham & Kaduna.
Clients pick a set (Classic ₦2,500 / Hybrid ₦3,000), a day and a time, and send
a booking request. They can also send a question through the contact form. Rita
manages both from a password-protected admin page.

Live: https://lash-by-rita.vercel.app

## Features

**Website (`public/index.html`)**
- Sections: hero, about, services (expandable cards), portfolio with lightbox
  (keyboard + swipe), pricing, booking, testimonials (hidden until real reviews
  exist), contact form, footer.
- Booking flow: choose set → where (Bingham or Kaduna) → day & time on the
  schedule calendar (`public/js/schedule.js`: a week strip with a gliding pill,
  dots on days with open times, the day's times in a panel below; next 21 days,
  closed Sundays, Lagos time; arrow keys work) → name + phone + email. The confirmation
  only appears after the server has saved the booking, and shows its reference
  (e.g. `LR-7KQ2M`) plus a one-tap WhatsApp message to Rita.
- Loading, error and offline states on every request. A slot taken in the
  meantime is handled (409 → times refresh).
- Mobile-first, with a hamburger menu, sticky "Book now" button on phones, and
  reduced-motion support.

**Admin (`public/admin.html`)**: Bookings tab (confirm / cancel / restore,
call, WhatsApp or email the client), Calendar tab (the same schedule calendar:
dots on booked days, tap a booking to see email, phone, location, note and
confirm/cancel), and Messages tab (mark read / unread).

## Project structure

```
lash-by-rita/
├── public/                  # served as static files (Vercel CDN / local server)
│   ├── index.html           # the website
│   ├── admin.html           # Rita's bookings page
│   ├── robots.txt
│   ├── css/
│   │   ├── style.css        # base + mobile styles
│   │   ├── responsive.css   # tablet / desktop layers (600, 768, 960, 1200px)
│   │   └── admin.css
│   ├── js/
│   │   ├── site-data.js     # ← business info, gallery, reviews, socials (edit me)
│   │   ├── main.js          # shared helpers, nav, gallery, lightbox, reveals
│   │   ├── booking.js       # booking form ↔ /api/availability, /api/bookings
│   │   ├── contact.js       # contact form ↔ /api/messages
│   │   └── admin.js         # admin page ↔ /api/admin/*
│   └── assets/
│       ├── favicon.svg
│       ├── flyer.jpg        # original flyer (source for the photo crops)
│       └── images/          # portfolio + social-share images
├── server/
│   └── app.py               # FastAPI backend (SQLite locally, Postgres on Vercel)
├── tests/
│   ├── conftest.py
│   ├── test_api.py          # API behaviour
│   ├── test_security.py     # security tests (see docs/SECURITY.md)
│   └── e2e/qa.mjs           # browser QA (Playwright driving local Edge/Chrome)
├── docs/
│   ├── SECURITY.md          # security testing report
│   └── QA-REPORT.md         # QA report
├── pyproject.toml           # tells Vercel where the app is
├── requirements.txt         # runtime dependencies
├── requirements-dev.txt     # test / audit tools
├── vercel.json              # region + security headers
└── .env.example
```

No frontend framework or build step: plain HTML, CSS and JavaScript.

## Run locally

Requires Python 3.12+. Windows (PowerShell or Git Bash):

```bash
cd lash-by-rita
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements-dev.txt     # macOS/Linux: .venv/bin/python …
.venv\Scripts\python server\app.py
```

Open http://localhost:8000 for the site and http://localhost:8000/admin.html for
admin. With no `ADMIN_PASSWORD` set, a random password is printed in the
terminal. Locally, bookings go to `data/bookings.db` (SQLite, git-ignored).

To test from a phone on the same Wi-Fi, start with `HOST=0.0.0.0` and open
`http://<your-PC-IP>:8000`.

## Environment variables

See `.env.example`. Never put real values in the code or in git.

| Variable | Where | Purpose |
| --- | --- | --- |
| `ADMIN_PASSWORD` | Vercel (required) | Admin page password. Until set, admin returns 503. |
| `SUPABASE_DB_URL` | Vercel (production + preview) | Supabase Postgres (Connect → **Transaction pooler** URI, with the database password). Used first when set; tables live in the `lashbyrita` schema of the shared Supabase project. |
| `DATABASE_URL` / `POSTGRES_URL` | Vercel (set by Neon integration) | Fallback Postgres (Neon) when `SUPABASE_DB_URL` is not set. If no database is set on Vercel the app refuses to start rather than lose bookings. |
| `PG_SCHEMA` | optional | Schema for the tables. Defaults to `lashbyrita` with Supabase. |
| `LASH_DB`, `PORT`, `HOST` | local, optional | SQLite path, port, bind address (default 127.0.0.1). |

## Editing content

- **Contact details, prices shown, photos, reviews, socials:** `public/js/site-data.js`.
  - **Prices are charged by the server.** If you change a price, change
    `SERVICES` in `server/app.py` too.
  - Opening hours and the 21-day window must match `HOURS` /
    `BOOKING_WINDOW_DAYS` / `CLOSED_WEEKDAYS` in `server/app.py`.
- **Portfolio:** put photos in `public/assets/images/` and add them to `gallery`.
  Only use real client work with the client's permission.
- **Testimonials:** add real reviews to `testimonials`. The section appears automatically.
- **Before / after:** add pairs to `beforeAfter`. A comparison slider appears.
- **About text:** in `index.html`, section `#about` (currently factual placeholder copy).

## API

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| GET | `/api/availability?date=YYYY-MM-DD` | public | Taken times for a day (no personal data) |
| GET | `/api/availability/window` | public | Taken times for every bookable day (feeds the calendar) |
| POST | `/api/bookings` | public | Create a booking request |
| POST | `/api/messages` | public | Contact form |
| GET | `/api/admin/bookings?scope=upcoming\|all` | Bearer password | List bookings |
| PATCH | `/api/admin/bookings/{ref}` | Bearer password | `{"status": "pending"\|"confirmed"\|"cancelled"}` |
| GET | `/api/admin/messages` | Bearer password | List messages |
| PATCH | `/api/admin/messages/{ref}` | Bearer password | `{"status": "new"\|"read"}` |

Errors are always `{"detail": "<sentence safe to show the user>"}`.

**Database tables:** `bookings` (unique live booking per date+time; includes
`email` and `location`), `messages`,
`rate_events` (rate-limit counters, keyed by a hash of the IP). They are created
automatically on first request with `CREATE … IF NOT EXISTS`; older databases
get the `email` and `location` columns added. Existing data is never altered.

**Viewing bookings in Supabase:** Table Editor → schema `lashbyrita` → `bookings`.
The schema is not exposed through Supabase's Data API (RLS on, no policies), so
only the site's server can read or write it.

## Tests

```bash
# API + security tests (throwaway SQLite per test)
.venv\Scripts\python -m pytest -q

# Static analysis + dependency audit
.venv\Scripts\python -m bandit -r server
.venv\Scripts\python -m pip_audit -r requirements.txt

# Browser QA: start a LOCAL server with a throwaway DB first
LASH_DB=/tmp/qa.db ADMIN_PASSWORD=qa-local-admin-pass-2026 PORT=8765 .venv/Scripts/python server/app.py
cd tests/e2e && npm install && npm test        # screenshots → tests/e2e/screenshots/
```

The browser QA creates real bookings, so it refuses to run against the live site.
Rate limits allow 5 bookings per 10 minutes per device, so use a fresh `LASH_DB`
if you run it more than a few times in a row.

## Deploy (Vercel)

The project is linked to Vercel (`.vercel/`, git-ignored). Bookings go to
Supabase once `SUPABASE_DB_URL` is set; until then, to the attached Neon database.

1. Set the admin password once (keep it private):
   `vercel env add ADMIN_PASSWORD production`
   and the Supabase connection string (Supabase → Connect → Transaction pooler):
   `vercel env add SUPABASE_DB_URL production` (and `preview`)
2. Deploy a preview first and click through it: `vercel`
3. Then production: `vercel --prod`

`vercel.json` adds the security headers (CSP, HSTS, frame blocking, etc.) to
every response. The `messages` and `rate_events` tables are created in Postgres
on the first request after deploying.
