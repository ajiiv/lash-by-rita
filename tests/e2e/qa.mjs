// Browser QA for Lash by Rita.
//
//   1. Start a LOCAL server with a throwaway database:
//        LASH_DB=/tmp/qa.db ADMIN_PASSWORD=qa-local-admin-pass-2026 PORT=8765 python server/app.py
//   2. cd tests/e2e && npm install && npm test
//
// Env: BASE_URL (default http://127.0.0.1:8765), ADMIN_PASSWORD, BROWSER (path
// to Edge/Chrome), SHOTS (folder for screenshots). Never point this at production:
// it creates real bookings and messages.
import { chromium } from "playwright-core";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const BASE = process.env.BASE_URL || "http://127.0.0.1:8765";
const ADMIN = process.env.ADMIN_PASSWORD || "qa-local-admin-pass-2026";
const SHOTS = process.env.SHOTS || "screenshots";
if (/vercel\.app|lashbyrita\.com/.test(BASE)) throw new Error("Refusing to run QA against production.");
mkdirSync(SHOTS, { recursive: true });

const BROWSERS = [
  process.env.BROWSER,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
].filter(Boolean);
const executablePath = BROWSERS.find((p) => existsSync(p));
if (!executablePath) throw new Error("No Chrome/Edge found. Set BROWSER=/path/to/browser.");

const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const runId = Date.now().toString().slice(-4);
const phoneFor = (n) => `081${runId}${String(n).padStart(4, "0")}`.slice(0, 11);

const browser = await chromium.launch({ executablePath, headless: true });

async function openPage(viewport, name, { reducedMotion = "no-preference" } = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion, hasTouch: viewport.width < 800, isMobile: viewport.width < 800 });
  const page = await ctx.newPage();
  const problems = [];
  page.on("console", (m) => { if (m.type() === "error") problems.push("console: " + m.text()); });
  page.on("pageerror", (e) => problems.push("pageerror: " + e.message));
  page.on("requestfailed", (r) => { if (!r.url().includes("fonts.g")) problems.push("requestfailed: " + r.url()); });
  page.on("response", (r) => { if (r.status() >= 400 && !r.url().includes("/api/")) problems.push(`http ${r.status()}: ${r.url()}`); });
  await page.goto(BASE + "/", { waitUntil: "load" });
  await page.waitForTimeout(900); // let the hero entrance finish
  return { ctx, page, problems, name };
}

/* ------------------------------------------------------------------ layout on 3 sizes */
const sizes = [
  ["mobile", { width: 390, height: 844 }],
  ["tablet", { width: 820, height: 1180 }],
  ["desktop", { width: 1366, height: 900 }],
];
for (const [name, vp] of sizes) {
  const { ctx, page, problems } = await openPage(vp, name);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(`[${name}] no horizontal scroll`, overflow <= 0, `overflow ${overflow}px`);
  const layoutW = await page.evaluate(() => window.innerWidth);
  check(`[${name}] layout viewport matches screen`, layoutW === vp.width, `innerWidth ${layoutW}`);
  // reveal everything for the screenshot
  await page.evaluate(() => document.querySelectorAll(".iv").forEach((e) => e.classList.add("in")));
  await page.screenshot({ path: join(SHOTS, `${name}-full.png`), fullPage: true });
  await page.screenshot({ path: join(SHOTS, `${name}-hero.png`) });
  const broken = await page.evaluate(() => [...document.images].filter((i) => i.getAttribute("src") && i.complete && i.naturalWidth === 0).map((i) => i.src));
  check(`[${name}] all images load`, broken.length === 0, broken.join(", "));
  const menuVisible = await page.locator(".menu-toggle").isVisible();
  const navVisible = await page.locator(".nav-desktop").isVisible();
  check(`[${name}] navigation available`, menuVisible || navVisible, menuVisible ? "hamburger" : "desktop links");
  check(`[${name}] no console/CSP/asset errors`, problems.length === 0, problems.join(" | "));
  await ctx.close();
}

/* ------------------------------------------------------------------ desktop interactions */
{
  const { ctx, page, problems } = await openPage({ width: 1366, height: 900 }, "desktop");

  // structure + accessibility basics
  const a11y = await page.evaluate(() => {
    const out = {};
    out.h1 = document.querySelectorAll("h1").length;
    out.imgNoAlt = [...document.images].filter((i) => !i.hasAttribute("alt")).length;
    out.unnamedButtons = [...document.querySelectorAll("button, a[href]")].filter((b) => b.offsetParent !== null && !(b.getAttribute("aria-label") || b.textContent.trim())).map((b) => b.outerHTML.slice(0, 80));
    out.unlabelled = [...document.querySelectorAll("input:not([type=hidden]):not([type=radio]), textarea")].filter((i) => !i.closest(".hp") && !(i.id && document.querySelector(`label[for="${i.id}"]`)) && !i.getAttribute("aria-label")).map((i) => i.name);
    out.badAnchors = [...document.querySelectorAll('a[href^="#"]')].map((a) => a.getAttribute("href")).filter((h) => h !== "#" && !document.querySelector(h));
    out.lang = document.documentElement.lang;
    out.dupIds = (() => { const ids = [...document.querySelectorAll("[id]")].map((e) => e.id); return ids.filter((id, i) => ids.indexOf(id) !== i); })();
    return out;
  });
  check("exactly one h1", a11y.h1 === 1);
  check("every image has alt", a11y.imgNoAlt === 0);
  check("every visible button/link has a name", a11y.unnamedButtons.length === 0, a11y.unnamedButtons.join(" "));
  check("every form field has a label", a11y.unlabelled.length === 0, a11y.unlabelled.join(","));
  check("all in-page links have targets", a11y.badAnchors.length === 0, a11y.badAnchors.join(","));
  check("no duplicate ids", a11y.dupIds.length === 0, a11y.dupIds.join(","));
  check("html lang set", a11y.lang === "en");

  await page.keyboard.press("Tab");
  check("first Tab reaches skip link", await page.evaluate(() => document.activeElement?.classList.contains("skip")));

  // desktop nav scroll
  await page.click('.nav-desktop a[href="#pricing"]');
  await page.waitForTimeout(1200);
  const pricingTop = await page.evaluate(() => document.querySelector("#pricing").getBoundingClientRect().top);
  check("nav link scrolls to section (below sticky header)", pricingTop >= 60 && pricingTop < 140, `top=${Math.round(pricingTop)}`);
  check("active nav link marked", (await page.getAttribute('.nav-desktop a[href="#pricing"]', "aria-current")) === "true");

  // service card details
  const more = page.locator('.svc[data-service="classic"] .svc-more');
  await more.click();
  check("service 'What to expect' expands", (await more.getAttribute("aria-expanded")) === "true" && await page.locator("#svc-classic-more.open").count() === 1);
  await more.click();
  check("service details collapse again", (await more.getAttribute("aria-expanded")) === "false");

  // Book Classic preselects
  await page.click('[data-pick="hybrid"]');
  await page.waitForTimeout(800);
  check("'Book Hybrid' selects Hybrid in the form", await page.isChecked('input[name=service][value=hybrid]'));
  check("summary shows Hybrid price", (await page.textContent("#s-total")).includes("3,000"));

  // gallery + lightbox
  await page.locator("#portfolio").scrollIntoViewIfNeeded();
  const tiles = await page.locator(".g-item").count();
  check("portfolio shows photos", tiles >= 1, `${tiles} photos`);
  await page.locator(".g-item").first().click();
  await page.waitForTimeout(400);
  check("lightbox opens", await page.locator("#lightbox.open").count() === 1);
  check("lightbox focus moves into dialog", await page.evaluate(() => !!document.activeElement?.closest("#lightbox")));
  const firstSrc = await page.getAttribute("#lbImg", "src");
  await page.keyboard.press("ArrowRight");
  const secondSrc = await page.getAttribute("#lbImg", "src");
  check("lightbox arrow key goes to next photo", tiles < 2 || firstSrc !== secondSrc);
  await page.screenshot({ path: join(SHOTS, "desktop-lightbox.png") });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  check("Escape closes lightbox", await page.locator("#lightbox").isHidden());

  // booking: validation with nothing filled
  await page.locator("#book").scrollIntoViewIfNeeded();
  await page.uncheck?.("input[name=service][value=hybrid]").catch(() => {});
  let posted = 0;
  page.on("request", (r) => { if (r.url().endsWith("/api/bookings") && r.method() === "POST") posted++; });
  await page.evaluate(() => { document.querySelectorAll("input[name=service]").forEach((r) => (r.checked = false)); });
  await page.reload({ waitUntil: "load" });
  await page.locator("#submitBtn").click();
  await page.waitForTimeout(300);
  check("empty booking is stopped in the browser", posted === 0 && (await page.textContent("#bookingError")).length > 0, await page.textContent("#bookingError"));

  // schedule calendar (week strip + times)
  await page.waitForSelector("#schedule .slot, #schedule .sched-empty");
  const cal = await page.evaluate(() => {
    const days = [...document.querySelectorAll("#schedule .sched-day")];
    const sundays = days.filter((b) => new Date(b.dataset.key + "T00:00:00Z").getUTCDay() === 0);
    return {
      title: document.querySelector("#schedule .sched-month").textContent,
      days: days.length,
      open: days.filter((b) => !b.disabled).length,
      sundaysClosed: sundays.every((b) => b.disabled),
      today: document.querySelectorAll("#schedule .sched-day.today").length,
      tabStops: days.filter((b) => b.tabIndex === 0).length,
      prevDisabled: document.querySelectorAll("#schedule .sched-arrow")[0].disabled,
    };
  });
  check("calendar shows a week strip", /\d{4}/.test(cal.title) && cal.days === 7 && cal.open > 0, `${cal.title}: ${cal.open} open days`);
  check("calendar: Sundays closed, today marked", cal.sundaysClosed && cal.today === 1);
  check("calendar: one Tab stop, can't go before this week", cal.tabStops === 1 && cal.prevDisabled);
  const firstOpen = page.locator("#schedule .sched-day[aria-selected='true']");
  await firstOpen.focus();
  const k1 = await firstOpen.getAttribute("data-key");
  await page.keyboard.press("ArrowRight");
  const k2 = await page.evaluate(() => document.activeElement?.dataset.key);
  check("calendar: arrow key moves to next open day", k2 && k2 > k1, `${k1} → ${k2}`);
  check("calendar: selection follows the arrow key", (await page.getAttribute(`#schedule .sched-day[data-key="${k2}"]`, "aria-selected")) === "true");
  const nextWeek = page.locator("#schedule .sched-arrow").nth(1);
  if (!(await nextWeek.isDisabled())) {
    await nextWeek.click();
    await page.waitForTimeout(400);
    const k3 = await page.getAttribute("#schedule .sched-day[aria-selected='true']", "data-key");
    check("calendar: next week button works", k3 > k2, `${k2} → ${k3}`);
    await page.locator("#schedule .sched-arrow").nth(0).click();
    await page.waitForTimeout(400);
  }
  await page.screenshot({ path: join(SHOTS, "desktop-calendar.png"), clip: await page.locator("#step-when").boundingBox() });

  // availability failure → retry (the network error it logs is deliberate)
  const before = problems.length;
  await page.route("**/api/availability/**", (r) => r.abort());
  await page.reload({ waitUntil: "load" });
  await page.waitForSelector("#retryTimes", { timeout: 8000 }).catch(() => {});
  check("availability error shows message + retry", (await page.textContent("#timeHint")).includes("Couldn't") && await page.locator("#retryTimes").isVisible());
  await page.unroute("**/api/availability/**");
  problems.splice(before);
  await page.click("#retryTimes");
  await page.waitForTimeout(600);
  check("retry loads times", /open|fully/.test(await page.textContent("#timeHint")), await page.textContent("#timeHint"));

  // full booking
  await page.check("input[name=service][value=classic]", { force: true });
  await page.check("input[name=location][value=bingham]", { force: true });
  const times = page.locator("#schedule .slot:not([disabled])");
  if (await times.count() === 0) { await page.locator("#schedule .sched-day:not([disabled])").nth(1).click(); await page.waitForTimeout(600); }
  const chosenTime = await page.locator("#schedule .slot:not([disabled]) .sched-row-t").first().textContent();
  await times.first().click();
  await page.fill("#name", "QA <b>Tester</b>");
  await page.fill("#phone", "bad");
  await page.locator("#phone").blur();
  check("invalid phone flagged on blur", await page.locator("#f-phone.invalid").count() === 1);
  const phone = phoneFor(1);
  await page.fill("#phone", phone);
  await page.fill("#email", "nope");
  await page.locator("#email").blur();
  check("invalid email flagged on blur", await page.locator("#f-email.invalid").count() === 1);
  await page.fill("#email", "qa.tester@example.com");
  await page.fill("#note", "QA run <script>alert(1)</script>");
  await page.locator("#submitBtn").click();
  await page.waitForSelector("#confirmOverlay.open", { timeout: 8000 }).catch(() => {});
  const confirmed = await page.locator("#confirmOverlay.open").count() === 1;
  check("booking submits and shows confirmation", confirmed, await page.textContent("#bookingError"));
  const ref = confirmed ? (await page.textContent("#cb-ticket .ref")).trim() : "";
  check("confirmation shows server reference", /^LR-[A-Z2-9]{5}$/.test(ref), ref);
  check("name rendered as text, not HTML", (await page.textContent("#cb-first")) === "QA" && await page.locator("#confirmOverlay b").count() === 0);
  const wa = await page.getAttribute("#cb-wa", "href");
  check("WhatsApp hand-off link built", wa?.startsWith("https://wa.me/2347038833634?text="));
  await page.screenshot({ path: join(SHOTS, "desktop-confirmation.png") });
  await page.click("#confirmOverlay [data-close]");
  await page.waitForTimeout(300);
  check("form resets after booking", (await page.inputValue("#name")) === "" && (await page.inputValue("#email")) === "" && (await page.textContent("#s-total")) === "₦0");

  // contact form
  await page.locator("#contact").scrollIntoViewIfNeeded();
  await page.click("#contactBtn");
  check("empty contact form flagged", await page.locator("#contactForm .field.invalid").count() === 3);
  await page.fill("#c-name", "QA Contact");
  await page.fill("#c-phone", phoneFor(2));
  await page.fill("#c-message", "Do you do lash removal? <img src=x onerror=alert(1)>");
  await page.click("#contactBtn");
  await page.waitForSelector("#contactSuccess:not([hidden])", { timeout: 8000 }).catch(() => {});
  check("contact message sends and shows success", await page.locator("#contactSuccess").isVisible(), await page.textContent("#contactError"));
  await page.screenshot({ path: join(SHOTS, "desktop-contact.png") });

  // server-side truth
  const api = await page.evaluate(async ([pw]) => {
    const h = { Authorization: "Bearer " + pw };
    const b = await (await fetch("/api/admin/bookings?scope=all", { headers: h })).json();
    const m = await (await fetch("/api/admin/messages", { headers: h })).json();
    return { b: b.bookings, m: m.messages };
  }, [ADMIN]);
  const saved = api.b.find((x) => x.id === ref);
  check("booking really saved in the database", saved && saved.phone === phone && saved.email === "qa.tester@example.com" && saved.location === "bingham" && saved.status === "pending" && saved.time && chosenTime.includes(String(Number(saved.time.slice(0, 2)) % 12 || 12)));
  check("message really saved in the database", api.m.some((x) => x.name === "QA Contact"));

  check("[desktop flow] no console/CSP errors", problems.length === 0, problems.join(" | "));

  // network failure on submit shows an error, never a fake success (errors below are deliberate)
  await page.locator("#book").scrollIntoViewIfNeeded();
  await page.check("input[name=service][value=hybrid]", { force: true });
  await page.check("input[name=location][value=kaduna]", { force: true });
  await page.locator("#schedule .sched-day:not([disabled])").nth(1).click();
  await page.waitForTimeout(600);
  await page.locator("#schedule .slot:not([disabled])").first().click();
  await page.fill("#name", "Offline Test");
  await page.fill("#phone", phoneFor(3));
  await page.fill("#email", "offline@example.com");
  await page.route("**/api/bookings", (r) => r.abort());
  await page.locator("#submitBtn").click();
  await page.waitForTimeout(600);
  check("offline submit shows error, no confirmation", await page.locator("#confirmOverlay.open").count() === 0 && (await page.textContent("#bookingError")).includes("connection"));
  await page.unroute("**/api/bookings");
  // server error (500) also shows a message
  await page.route("**/api/bookings", (r) => r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "Something went wrong on our side." }) }));
  await page.locator("#submitBtn").click();
  await page.waitForTimeout(600);
  check("server error shows message, no confirmation", await page.locator("#confirmOverlay.open").count() === 0 && (await page.textContent("#bookingError")).includes("wrong"));
  await page.unroute("**/api/bookings");

  // performance
  const perf = await page.evaluate(() => {
    const n = performance.getEntriesByType("navigation")[0];
    const res = performance.getEntriesByType("resource");
    const kb = Math.round(res.reduce((s, r) => s + (r.encodedBodySize || 0), n.encodedBodySize || 0) / 1024);
    return { dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd), kb, requests: res.length + 1 };
  });
  check("page weight is reasonable (< 1.5 MB)", perf.kb < 1500, `${perf.kb} KB in ${perf.requests} requests, DOMContentLoaded ${perf.dcl} ms, load ${perf.load} ms (local)`);
  await ctx.close();
}

/* ------------------------------------------------------------------ mobile interactions */
{
  const { ctx, page, problems } = await openPage({ width: 390, height: 844 }, "mobile");
  const toggle = page.locator(".menu-toggle");
  await toggle.click();
  await page.waitForTimeout(300);
  check("[mobile] menu opens", (await toggle.getAttribute("aria-expanded")) === "true" && await page.locator("#mobileNav.open").count() === 1);
  await page.screenshot({ path: join(SHOTS, "mobile-menu.png") });
  await page.click('#mobileNav a[href="#services"]');
  await page.waitForTimeout(1000);
  check("[mobile] menu link closes menu", (await toggle.getAttribute("aria-expanded")) === "false");
  const top = await page.evaluate(() => document.querySelector("#services").getBoundingClientRect().top);
  check("[mobile] menu link scrolls to section", top >= 40 && top < 120, `top=${Math.round(top)}`);
  await toggle.click(); await page.keyboard.press("Escape");
  check("[mobile] Escape closes menu", (await toggle.getAttribute("aria-expanded")) === "false");

  await page.evaluate(() => window.scrollTo(0, 2400));
  await page.waitForTimeout(500);
  const ctaShown = await page.evaluate(() => !document.querySelector("#mobileCta").classList.contains("hide"));
  check("[mobile] sticky Book button appears mid-page", ctaShown);
  await page.locator("#book").scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  check("[mobile] sticky Book button hides over booking form", await page.evaluate(() => document.querySelector("#mobileCta").classList.contains("hide")));

  const tap = await page.evaluate(() => [...document.querySelectorAll("button, a.btn")].filter((b) => b.offsetParent && b.getBoundingClientRect().height > 0 && b.getBoundingClientRect().height < 40).map((b) => (b.className || b.tagName) + ":" + Math.round(b.getBoundingClientRect().height)));
  check("[mobile] tap targets at least 40px tall", tap.length === 0, tap.slice(0, 6).join(", "));
  const zoom = await page.evaluate(() => [...document.querySelectorAll("input:not([type=radio]):not([type=range]), textarea")].filter((i) => !i.closest(".hp") && parseFloat(getComputedStyle(i).fontSize) < 16).length);
  check("[mobile] inputs are 16px (no iOS zoom on focus)", zoom === 0);
  check("[mobile] no console/CSP errors", problems.length === 0, problems.join(" | "));
  await ctx.close();
}

/* ------------------------------------------------------------------ reduced motion */
{
  const { ctx, page, problems } = await openPage({ width: 1366, height: 900 }, "reduced", { reducedMotion: "reduce" });
  const visible = await page.evaluate(() => getComputedStyle(document.querySelector("h1")).opacity);
  check("[reduced motion] hero content visible", Number(visible) === 1);
  check("[reduced motion] no errors", problems.length === 0, problems.join(" | "));
  await ctx.close();
}

/* ------------------------------------------------------------------ admin */
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const problems = [];
  page.on("console", (m) => { if (m.type() === "error" && !/401|Failed to load resource/.test(m.text())) problems.push(m.text()); });
  page.on("pageerror", (e) => problems.push(e.message));
  await page.goto(BASE + "/admin.html");
  await page.fill("#pw", "wrong-password");
  await page.click("#loginBtn");
  await page.waitForTimeout(500);
  check("[admin] wrong password refused", (await page.textContent("#loginErr")).includes("Wrong"));
  await page.fill("#pw", ADMIN);
  await page.click("#loginBtn");
  await page.waitForSelector("#dashView:not([hidden])", { timeout: 5000 }).catch(() => {});
  check("[admin] correct password opens dashboard", await page.locator("#dashView").isVisible());
  check("[admin] booking listed", await page.locator(".bk").count() >= 1);
  check("[admin] client HTML shown as text", await page.locator(".bk b, .bk script, .msg img").count() === 0);
  await page.screenshot({ path: join(SHOTS, "admin-bookings.png"), fullPage: true });
  const badge = await page.textContent("#newCount");
  check("[admin] unread message badge", Number(badge) >= 1, badge);
  await page.click("#tab-messages");
  check("[admin] messages tab shows message", await page.locator(".msg").count() >= 1);
  await page.locator(".msg.new .btn").first().click();
  await page.waitForTimeout(500);
  check("[admin] mark message read", await page.locator(".msg.read").count() >= 1);
  await page.screenshot({ path: join(SHOTS, "admin-messages.png"), fullPage: true });
  await page.click("#tab-bookings");
  const confirmBtn = page.locator(".bk.pending .actions.m .btn-ok").first();
  if (await confirmBtn.count()) {
    await confirmBtn.click();
    await page.waitForTimeout(500);
    check("[admin] confirm a booking", await page.locator(".bk.confirmed").count() >= 1);
  }
  await page.click("#logout");
  check("[admin] log out clears session", (await page.evaluate(() => sessionStorage.length)) === 0 && await page.locator("#loginView").isVisible());
  check("[admin] no console errors", problems.length === 0, problems.join(" | "));
  await ctx.close();
}

/* ------------------------------------------------------------------ CSP really blocks inline script */
{
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(BASE + "/");
  const blocked = await page.evaluate(() => new Promise((res) => {
    document.addEventListener("securitypolicyviolation", () => res(true), { once: true });
    const s = document.createElement("script"); s.textContent = "window.__pwned = 1"; document.body.append(s);
    setTimeout(() => res(!window.__pwned), 300);
  }));
  check("CSP blocks injected inline script", blocked);
  await ctx.close();
}

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
process.exit(failed.length ? 1 : 0);
