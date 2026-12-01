# QA report: Lash by Rita

**Date:** 2026-12-01 · **Build:** this commit · **Environment:** local server
(`server/app.py`) with a throwaway SQLite database, headless Microsoft Edge (Chromium).

## Summary

| Suite | Result |
| --- | --- |
| API tests (`tests/test_api.py`) | 16 / 16 pass |
| Security tests (`tests/test_security.py`) | 27 / 27 pass |
| Browser QA (`tests/e2e/qa.mjs`): mobile 390×844, tablet 820×1180, desktop 1366×900 | 73 / 73 pass |
| Bandit (Python static analysis) | No issues |
| pip-audit / npm audit | No known vulnerabilities |
| JS syntax (`node --check` on every file) | OK |

## Bugs found during QA and fixed

| # | Bug | Where | Fix |
| --- | --- | --- | --- |
| 1 | On phones the page was 590px wide on a 390px screen (a decorative background wash poked 200px off-screen), so the page rendered zoomed out and in-page links stopped short of their section | `css/style.css` | Washes became body background gradients, which can't overflow |
| 2 | Duplicate id `c-phone` (booking dialog and contact field) | `index.html` | Dialog ids renamed `cb-*` |
| 3 | Booking step borders notched around each heading (fieldset/legend rendering) | `css/style.css` | Legend floated |
| 4 | Portfolio columns unequal width on mobile; CTA tile stranded alone | `css/style.css` | `minmax(0, 1fr)` columns; CTA spans the row when alone |
| 5 | "What to expect" buttons 38px tall (below the 44px touch target) | `css/style.css` | `min-height: 44px` |
| 6 | Admin "Mark read" button hidden on phones | `css/admin.css` | Mobile rule scoped to booking cards |
| 7 | Booking calendar used the visitor's own time zone; a visitor outside Nigeria saw the wrong "today" and wrong past times | `js/booking.js` | All dates and times computed in Africa/Lagos, like the server |
| 8 | Mobile nav links were hidden with no menu (no way to navigate on phones) | `index.html`, `main.js` | Hamburger menu (Escape / outside-click / link closes it) |
| 9 | If availability failed to load, there was no way to retry | `js/booking.js` | "Try again" button |
| 10 | Confirmation said "You're booked" for a booking that is still pending | `index.html` | Now "Request sent… Rita will call to confirm" |

## What was tested (browser)

- **Layout:** no horizontal scroll and a correct layout viewport at 3 sizes; all images load; screenshots reviewed by eye.
- **Navigation:** desktop links scroll to the right place below the sticky header; active-section highlight; mobile menu open, close, Escape, and link closes it; skip link is the first Tab stop; all in-page links have targets.
- **Interactive elements:** service cards expand and collapse; "Book Hybrid" preselects the form and updates the total; gallery lightbox opens, moves focus inside, arrow keys navigate, Escape closes.
- **Booking:** empty submit blocked in the browser with no request sent; invalid phone flagged; availability failure → message + retry → recovers; real submission → confirmation with server reference `LR-XXXXX`; visitor HTML shown as text; WhatsApp link built; form resets; **the booking was confirmed to exist in the database via the admin API**.
- **Error states:** offline submit and HTTP 500 each show an error message and never a confirmation.
- **Contact form:** empty fields flagged; real submission → success; **message confirmed in the database**.
- **Admin:** wrong password refused; dashboard loads; booking listed; unread badge; messages tab; mark read; confirm a booking; log out clears session storage.
- **Accessibility basics:** one `h1`, all images have `alt`, every visible control has a name, every field has a label, no duplicate ids, `lang` set, tap targets ≥ 40px, inputs at 16px (no iOS zoom), reduced-motion mode shows all content.
- **Console:** no JavaScript errors, CSP violations or failed assets on any page or viewport. The deliberately simulated failures are excluded.
- **Performance (local):** about 485 KB over 27 requests; DOMContentLoaded about 120 ms. Images are lazy-loaded below the hero.

## Not tested / outstanding

1. **Real devices.** Testing used Chromium emulation only. Please check on a real
   iPhone (Safari) and Android phone, especially the date strip swipe, the sticky
   button and the lightbox swipe.
2. **Firefox and Safari engines** were not run. `:has()` (used for the selected-set
   highlight) needs Safari 15.4+ or Firefox 121+, and older browsers still work,
   just without that highlight.
3. **Production / Postgres** wasn't exercised (see SECURITY.md, residual risk 3).
   Click through a Vercel preview before promoting.
4. **Real-network performance** (Lighthouse on 3G/4G) was not measured.
5. **Content still needed from Rita:** real portfolio photos (the two current photos
   are crops of the flyer), her own "About" story, client reviews, social links, and
   before/after photos. These sections are built and appear once the data is
   added to `public/js/site-data.js`.
6. `public/assets/hero-eye.png` (3.5 MB) is unused. It's an earlier generated image
   that isn't Rita's work, so it's deliberately not shown as portfolio.
