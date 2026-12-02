/* =============================================================================
   Lash by Rita — schedule calendar (week strip + day panel).

   A dependency-free take on the "ScheduleCalendar" React component: a row of
   seven days with a pill that glides to the chosen day, dots under days that
   have something on, and a panel underneath whose content slides in the
   direction you moved. Used by the booking form (open times) and by Rita's
   admin page (who booked, with their email).

   window.ScheduleCalendar(root, {
     label:        "Pick a day",                 // accessible name
     initialDay:   "YYYY-MM-DD",
     min, max:     "YYYY-MM-DD" | null,          // weeks you can page between
     dayInfo(key)  → { disabled, dot, struck, note }   // per day, for the strip
     renderPanel(key, el)                        // fill the panel for a day
     onDayChange(key)
     headerExtra:  Element                       // optional, e.g. a Today button
   }) → { select(key, opts), refresh(), get day() }

   Text only ever goes in through textContent.
   ========================================================================== */
(() => {
  "use strict";
  const pad = (n) => String(n).padStart(2, "0");
  const utc = (k) => new Date(k + "T00:00:00Z");
  const keyOf = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const addDays = (k, n) => { const d = utc(k); d.setUTCDate(d.getUTCDate() + n); return keyOf(d); };
  const mondayOf = (k) => addDays(k, -((utc(k).getUTCDay() + 6) % 7));
  const fmt = (k, o) => utc(k).toLocaleDateString("en-GB", { timeZone: "UTC", ...o });
  const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
  const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
  const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  let uid = 0;

  const SVG_NS = "http://www.w3.org/2000/svg";
  function svgIcon(d) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    p.setAttribute("fill", "none");
    p.setAttribute("stroke", "currentColor");
    p.setAttribute("stroke-width", "2");
    p.setAttribute("stroke-linecap", "round");
    p.setAttribute("stroke-linejoin", "round");
    svg.append(p);
    return svg;
  }
  const ICONS = { left: "M15 5l-7 7 7 7", right: "M9 5l7 7-7 7", tick: "M5 12.5l4.5 4.5L19 7.5" };

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function ScheduleCalendar(root, o) {
    const id = `sched${++uid}`;
    let day = o.initialDay;
    let week = mondayOf(day);
    const minWeek = o.min ? mondayOf(o.min) : null;
    const maxWeek = o.max ? mondayOf(o.max) : null;

    root.classList.add("sched");
    root.setAttribute("aria-label", o.label || "Calendar");

    /* ---------- build */
    const head = el("div", "sched-head");
    const title = el("p", "sched-month");
    title.setAttribute("aria-live", "polite");
    const nav = el("div", "sched-nav");
    const prev = el("button", "sched-arrow");
    prev.type = "button"; prev.setAttribute("aria-label", "Previous week"); prev.append(svgIcon(ICONS.left));
    const next = el("button", "sched-arrow");
    next.type = "button"; next.setAttribute("aria-label", "Next week"); next.append(svgIcon(ICONS.right));
    if (o.headerExtra) nav.append(o.headerExtra);
    nav.append(prev, next);
    head.append(title, nav);

    const strip = el("div", "sched-days");
    strip.setAttribute("role", "tablist");
    strip.setAttribute("aria-label", "Days of the week");
    const pill = el("span", "sched-pill");
    pill.setAttribute("aria-hidden", "true");

    const panel = el("div", "sched-panel");
    panel.setAttribute("role", "tabpanel");
    panel.id = `${id}-panel`;
    const content = el("div", "sched-content");
    panel.append(content);

    root.textContent = "";
    root.append(head, strip, panel);

    /* ---------- strip */
    const btnFor = (key) => strip.querySelector(`.sched-day[data-key="${key}"]`);
    const enabledKeys = () => [...strip.querySelectorAll(".sched-day:not([disabled])")].map((b) => b.dataset.key);

    function renderTitle() {
      const a = week, b = addDays(week, 6);
      const sameMonth = a.slice(0, 7) === b.slice(0, 7);
      title.textContent = sameMonth
        ? fmt(a, { month: "long", year: "numeric" })
        : `${fmt(a, { month: "short" })} – ${fmt(b, { month: "short", year: "numeric" })}`;
      prev.disabled = minWeek != null && week <= minWeek;
      next.disabled = maxWeek != null && week >= maxWeek;
    }

    function renderStrip() {
      strip.textContent = "";
      strip.append(pill);
      for (let i = 0; i < 7; i++) {
        const key = addDays(week, i);
        const info = o.dayInfo(key) || {};
        const col = el("div", "sched-col");
        const wd = el("span", "sched-wd", WEEKDAYS[i]);
        wd.setAttribute("aria-hidden", "true");
        const b = el("button", "sched-day" + (info.struck ? " struck" : "") + (info.today ? " today" : ""));
        b.type = "button";
        b.id = `${id}-${key}`;
        b.dataset.key = key;
        b.setAttribute("role", "tab");
        b.setAttribute("aria-controls", panel.id);
        b.setAttribute("aria-label", fmt(key, { weekday: "long", day: "numeric", month: "long" }) + (info.note ? `, ${info.note}` : ""));
        b.disabled = !!info.disabled;
        b.append(el("span", "sched-num", String(Number(key.slice(8)))));
        const dot = el("span", "sched-dot" + (info.dot ? " has" : ""));
        dot.setAttribute("aria-hidden", "true");
        col.append(wd, b, dot);
        strip.append(col);
      }
      syncSelection();
      renderTitle();
    }

    function syncSelection() {
      const inWeek = !!btnFor(day);
      const keys = enabledKeys();
      strip.querySelectorAll(".sched-day").forEach((b) => {
        const on = b.dataset.key === day;
        b.setAttribute("aria-selected", String(on));
        b.closest(".sched-col").classList.toggle("is-on", on);
        // one Tab stop for the strip; arrow keys move inside it
        b.tabIndex = on || (!inWeek && b.dataset.key === keys[0]) ? 0 : -1;
      });
      if (inWeek) panel.setAttribute("aria-labelledby", btnFor(day).id);
    }

    /* The pill is one element that moves, so it can glide between days. */
    function placePill(instant) {
      const b = btnFor(day);
      if (!b) { pill.classList.remove("on"); return; }
      const t = `translate(${b.offsetLeft}px, ${b.offsetTop}px)`;
      if (instant || !pill.classList.contains("on") || reduced()) {
        pill.style.transition = "none";
        pill.style.transform = t;
        void pill.offsetWidth;
        pill.style.transition = "";
        pill.classList.add("on");
      } else {
        pill.style.transform = t;
      }
    }

    /* ---------- panel: old content leaves one way, new comes in from the other */
    let leaving = false, lastDir = 1;
    function swapPanel(dir) {
      if (!dir || reduced() || typeof content.animate !== "function") {
        content.getAnimations?.().forEach((a) => a.cancel());
        o.renderPanel(day, content);
        return;
      }
      lastDir = dir;
      if (leaving) return; // the running exit will render whatever day is current
      leaving = true;
      content.getAnimations().forEach((a) => a.cancel());
      const out = content.animate(
        [{ opacity: 1, transform: "none", filter: "blur(0)" },
         { opacity: 0, transform: `translateX(${-lastDir * 14}px)`, filter: "blur(2px)" }],
        { duration: 120, easing: EASE, fill: "forwards" });
      out.onfinish = () => {
        leaving = false;
        o.renderPanel(day, content);
        out.cancel();
        content.animate(
          [{ opacity: 0, transform: `translateX(${lastDir * 14}px)`, filter: "blur(2px)" },
           { opacity: 1, transform: "none", filter: "blur(0)" }],
          { duration: 200, easing: EASE });
      };
    }

    function slideStrip(dir) {
      if (reduced() || typeof strip.animate !== "function") return;
      strip.querySelectorAll(".sched-col").forEach((c) => c.animate(
        [{ opacity: 0, transform: `translateX(${dir * 18}px)` }, { opacity: 1, transform: "none" }],
        { duration: 240, easing: EASE }));
    }

    /* ---------- selecting */
    function select(key, { focus = false } = {}) {
      if (!key) return;
      const dir = key === day ? 0 : key > day ? 1 : -1;
      day = key;
      const newWeek = mondayOf(key);
      if (newWeek !== week) {
        week = newWeek;
        renderStrip();
        placePill(true);
        slideStrip(dir);
      } else {
        syncSelection();
        placePill(false);
      }
      if (dir) swapPanel(dir);
      if (focus) btnFor(key)?.focus();
      o.onDayChange?.(key);
    }

    function pageWeek(delta) {
      const target = addDays(week, 7 * delta);
      if ((minWeek && target < minWeek) || (maxWeek && target > maxWeek)) return;
      // land on the first day that can be picked in that week
      for (let i = 0; i < 7; i++) {
        const k = addDays(target, i);
        if (!(o.dayInfo(k) || {}).disabled) return select(k);
      }
      week = target; renderStrip(); placePill(true); slideStrip(delta);
    }
    prev.addEventListener("click", () => pageWeek(-1));
    next.addEventListener("click", () => pageWeek(1));

    strip.addEventListener("click", (e) => {
      const b = e.target.closest(".sched-day");
      if (b && !b.disabled) select(b.dataset.key);
    });

    // Arrows move between days that can be picked (and across weeks); Home/End
    // jump within the week. Selection follows focus, like tabs.
    strip.addEventListener("keydown", (e) => {
      const from = e.target.closest(".sched-day");
      if (!from) return;
      const keys = enabledKeys();
      let target = null;
      if (e.key === "Home") target = keys[0];
      else if (e.key === "End") target = keys[keys.length - 1];
      else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        const step = e.key === "ArrowRight" ? 1 : -1;
        let k = from.dataset.key;
        for (let i = 0; i < 14 && !target; i++) {
          k = addDays(k, step);
          if ((o.min && k < o.min) || (o.max && k > o.max)) break;
          if (!(o.dayInfo(k) || {}).disabled) target = k;
        }
      } else return;
      e.preventDefault();
      if (target) select(target, { focus: true });
    });

    // keep the pill on its day when the layout changes width
    if ("ResizeObserver" in window) new ResizeObserver(() => placePill(true)).observe(strip);

    /* ---------- go */
    renderStrip();
    o.renderPanel(day, content);
    requestAnimationFrame(() => placePill(true));

    return {
      select,
      /** Re-draw the strip and the panel for the current day (data changed). */
      refresh() { renderStrip(); placePill(true); o.renderPanel(day, content); },
      get day() { return day; },
    };
  }

  ScheduleCalendar.svgIcon = svgIcon;
  ScheduleCalendar.ICONS = ICONS;
  ScheduleCalendar.addDays = addDays;
  ScheduleCalendar.mondayOf = mondayOf;
  window.ScheduleCalendar = ScheduleCalendar;
})();
