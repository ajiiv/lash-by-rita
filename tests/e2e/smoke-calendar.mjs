// Quick browser check of the schedule calendar (booking + admin).
//   Start a LOCAL server first (see qa.mjs), then: node smoke-calendar.mjs
import { chromium } from "playwright-core";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const BASE = process.env.BASE_URL || "http://127.0.0.1:8765";
const ADMIN = process.env.ADMIN_PASSWORD || "qa-local-admin-pass-2026";
const SHOTS = process.env.SHOTS || "screenshots";
if (/vercel\.app/.test(BASE)) throw new Error("Refusing to run against production.");
mkdirSync(SHOTS, { recursive: true });
const executablePath = [process.env.BROWSER, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe"].filter(Boolean).find(existsSync);

let fails = 0;
const check = (name, ok, detail = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const browser = await chromium.launch({ executablePath, headless: true });

for (const vp of [{ width: 1280, height: 900, tag: "desktop" }, { width: 390, height: 844, tag: "mobile" }]) {
  const ctx = await browser.newContext({ viewport: vp, isMobile: vp.width < 800, hasTouch: vp.width < 800 });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(BASE + "/#book");
  await page.waitForSelector("#schedule .slot");
  const sched = page.locator("#schedule");

  const info = await page.evaluate(() => ({
    days: document.querySelectorAll("#schedule .sched-day").length,
    selected: document.querySelector('#schedule .sched-day[aria-selected="true"]')?.dataset.key,
    slots: document.querySelectorAll("#schedule .slot").length,
    pillOn: document.querySelector("#schedule .sched-pill").classList.contains("on"),
    width: document.documentElement.scrollWidth, vw: innerWidth,
    where: [...document.querySelectorAll('[data-biz="location"]')].map((e) => e.textContent),
  }));
  check(`${vp.tag}: 7 days in the strip`, info.days === 7);
  check(`${vp.tag}: a day is selected, slots shown`, !!info.selected && info.slots > 0, `${info.selected}, ${info.slots} slots`);
  check(`${vp.tag}: pill visible`, info.pillOn);
  check(`${vp.tag}: no sideways scroll`, info.width <= info.vw, `${info.width} vs ${info.vw}`);
  check(`${vp.tag}: location reads Bingham & Kaduna`, info.where.every((t) => t === "Bingham & Kaduna"), info.where.join("|"));

  // pill sits on the selected day
  const pillOk = async () => page.evaluate(() => {
    const p = document.querySelector("#schedule .sched-pill").getBoundingClientRect();
    const b = document.querySelector('#schedule .sched-day[aria-selected="true"]')?.getBoundingClientRect();
    return b && Math.abs(p.left - b.left) < 2 && Math.abs(p.top - b.top) < 2;
  });
  await page.waitForTimeout(500);
  check(`${vp.tag}: pill on selected day`, await pillOk());

  // click another open day → pill glides there, panel changes
  const other = sched.locator(".sched-day:not([disabled]):not([aria-selected='true'])").first();
  const otherKey = await other.getAttribute("data-key");
  await other.click();
  await page.waitForTimeout(600);
  check(`${vp.tag}: clicking a day selects it`, (await sched.locator(".sched-day[aria-selected='true']").getAttribute("data-key")) === otherKey);
  check(`${vp.tag}: pill followed`, await pillOk());

  // keyboard
  await sched.locator(".sched-day[aria-selected='true']").focus();
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(500);
  const afterKey = await sched.locator(".sched-day[aria-selected='true']").getAttribute("data-key");
  check(`${vp.tag}: ArrowRight moves to next open day`, afterKey > otherKey, `${otherKey} → ${afterKey}`);

  // next week
  const nextBtn = sched.locator(".sched-arrow").nth(1);
  if (!(await nextBtn.isDisabled())) {
    await nextBtn.click();
    await page.waitForTimeout(600);
    const k = await sched.locator(".sched-day[aria-selected='true']").getAttribute("data-key");
    check(`${vp.tag}: next week selects a day there`, k > afterKey, k);
    check(`${vp.tag}: pill on new week`, await pillOk());
    await sched.locator(".sched-arrow").nth(0).click();
    await page.waitForTimeout(600);
  }
  await page.screenshot({ path: join(SHOTS, `${vp.tag}-schedule.png`), clip: await page.locator("#step-when").boundingBox() });

  // full booking
  await page.check('input[name="service"][value="hybrid"]', { force: true });
  await page.check('input[name="location"][value="kaduna"]', { force: true });
  const slot = sched.locator(".slot:not([disabled])").first();
  const time = await slot.getAttribute("data-time");
  const day = await sched.locator(".sched-day[aria-selected='true']").getAttribute("data-key");
  await slot.click();
  check(`${vp.tag}: slot marked as pick`, (await slot.getAttribute("aria-pressed")) === "true" && (await slot.textContent()).includes("Your pick"));
  check(`${vp.tag}: summary shows Kaduna`, (await page.textContent("#s-location")) === "Kaduna");
  await page.fill("#name", "Calendar Tester");
  await page.fill("#phone", vp.tag === "desktop" ? "0812 000 1111" : "0812 000 2222");
  await page.fill("#email", "bad-email");
  await page.click("#submitBtn");
  check(`${vp.tag}: bad email blocked`, (await page.getAttribute("#email", "aria-invalid")) === "true");
  await page.fill("#email", `Tester.${vp.tag}@Example.com`);
  await page.screenshot({ path: join(SHOTS, `${vp.tag}-form.png`), fullPage: false });
  await page.click("#submitBtn");
  await page.waitForSelector("#confirmOverlay.open", { timeout: 8000 });
  const ticket = await page.textContent("#cb-ticket");
  check(`${vp.tag}: confirmation shows location + email`, ticket.includes("Kaduna") && ticket.includes(`tester.${vp.tag}@example.com`), ticket);
  await page.screenshot({ path: join(SHOTS, `${vp.tag}-confirm.png`) });
  await page.click("#confirmOverlay [data-close]");
  await page.waitForTimeout(800);
  // the slot is now taken
  if ((await sched.locator(".sched-day[aria-selected='true']").getAttribute("data-key")) === day) {
    const slotLeft = await sched.locator(`.slot[data-time="${time}"]`).count();
    const ok = slotLeft ? await sched.locator(`.slot[data-time="${time}"]`).isDisabled()
      : (await sched.textContent()).includes("Fully booked");
    check(`${vp.tag}: booked slot now shows Taken (or day fully booked)`, ok);
  }
  check(`${vp.tag}: no console errors`, errors.length === 0, errors.join(" | "));
  await ctx.close();
}

// admin calendar
{
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(BASE + "/admin.html");
  await page.fill("#pw", ADMIN);
  await page.click("#loginBtn");
  await page.waitForSelector("#dashView:not([hidden])");
  const listText = await page.textContent("#list");
  check("admin list shows email + location", listText.includes("@example.com") && listText.includes("Kaduna"));
  await page.click("#tab-calendar");
  await page.waitForTimeout(400);
  const dots = await page.locator("#adminSchedule .sched-dot.has").count();
  // go to a day with bookings
  const booked = await page.evaluate(() => [...document.querySelectorAll("#adminSchedule .sched-day")].find((b) => b.getAttribute("aria-label").includes("booking"))?.dataset.key);
  let found = !!booked;
  if (!booked) {
    for (let i = 0; i < 4 && !found; i++) {
      await page.locator("#adminSchedule .sched-arrow").nth(1).click();
      await page.waitForTimeout(400);
      found = await page.evaluate(() => [...document.querySelectorAll("#adminSchedule .sched-day")].some((b) => b.getAttribute("aria-label").includes("booking")));
    }
  }
  check("admin calendar has days with bookings", found, `dots this week: ${dots}`);
  const day = page.locator("#adminSchedule .sched-day[aria-label*='booking']").first();
  await day.click();
  await page.waitForTimeout(500);
  const row = page.locator("#adminSchedule .sched-row").first();
  await row.click();
  await page.waitForTimeout(400);
  const details = await page.textContent("#adminSchedule .sched-item.open .details");
  check("admin calendar row opens to show email", /@example\.com/.test(details) && details.includes("Kaduna"), details.slice(0, 120));
  await page.screenshot({ path: join(SHOTS, "admin-calendar.png"), fullPage: true });
  await page.locator("#adminSchedule .sched-item.open .cal-actions button", { hasText: "Confirm" }).click();
  await page.waitForTimeout(600);
  check("confirm from calendar updates status", (await page.textContent("#adminSchedule .sched-item.open .pill")) === "confirmed");
  check("admin: no page errors", errors.length === 0, errors.join(" | "));
  await ctx.close();
}

await browser.close();
console.log(fails ? `\n${fails} failed` : "\nall passed");
process.exit(fails ? 1 : 0);
