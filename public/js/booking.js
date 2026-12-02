/* =============================================================================
   Lash by Rita — booking form.
   Talks to:  GET /api/availability/window   →  { first, last, taken: { "YYYY-MM-DD": ["10:00", …] } }
              POST /api/bookings              →  201 with the saved booking
   The day & time picker is the schedule calendar (js/schedule.js).
   The confirmation dialog only opens after the server has saved the booking.
   ========================================================================== */
(() => {
  "use strict";
  const { $, $$, api, toast, naira, reduced, openOverlay, SITE } = window.LBR;
  const SERVICES = SITE.services;
  const LOCATIONS = SITE.locations;
  const { hours: HOURS, windowDays, closedWeekdays, timeZone } = SITE.booking;
  const Cal = window.ScheduleCalendar;
  const pad = (n) => String(n).padStart(2, "0");

  /* Dates and times are in Lagos time, like the server, whatever the
     visitor's own phone is set to. */
  function lagosNow() {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
    }).formatToParts(new Date()).map((p) => [p.type, p.value]));
    return { key: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
  }
  const utcDate = (key) => new Date(key + "T00:00:00Z");
  const fmt = (key, opts) => utcDate(key).toLocaleDateString("en-GB", { timeZone: "UTC", ...opts });
  const fmtDate = (key) => fmt(key, { weekday: "short", day: "numeric", month: "short" });
  const fmtTime = (t) => { const hr = Number(t.slice(0, 2)); return `${((hr + 11) % 12) + 1}:00 ${hr < 12 ? "AM" : "PM"}`; };
  const hourOf = (t) => Number(t.slice(0, 2));

  const state = { service: null, location: null, date: null, time: null };
  const form = $("#bookingForm");
  const hint = $("#timeHint");
  const nameEl = $("#name"), phoneEl = $("#phone"), emailEl = $("#email"), noteEl = $("#note");
  const submitBtn = $("#submitBtn"), errorEl = $("#bookingError");
  const HINT_DEFAULT = hint.textContent;

  /* ------------------------------------------------------------- availability */
  const lastSlot = hourOf(HOURS[HOURS.length - 1]);
  const avail = { status: "loading", taken: {} }; // loading | ready | failed

  /** Which days can be booked right now, in Lagos time. */
  function bookingWindow() {
    const now = lagosNow();
    return { now, first: now.key, last: Cal.addDays(now.key, windowDays - 1) };
  }
  function dayStatus(key, win = bookingWindow()) {
    if (key < win.first || key > win.last) return "out";
    if (closedWeekdays.includes(utcDate(key).getUTCDay())) return "closed";
    if (key === win.first && win.now.hour >= lastSlot) return "over"; // no times left today
    return "open";
  }
  /** Every time still offered on a day (passed hours today are dropped). */
  function slotsFor(key) {
    const now = lagosNow();
    return HOURS.filter((t) => !(key === now.key && hourOf(t) <= now.hour));
  }
  const isTaken = (key, t) => (avail.taken[key] || []).includes(t);
  const freeCount = (key) => slotsFor(key).filter((t) => !isTaken(key, t)).length;

  async function loadAvailability() {
    avail.status = avail.status === "ready" ? "ready" : "loading";
    try {
      const data = await api("/api/availability/window");
      avail.taken = data.taken || {};
      avail.status = "ready";
    } catch {
      if (avail.status !== "ready") avail.status = "failed";
    }
    // someone may have taken the time this visitor had picked
    if (state.time && isTaken(state.date, state.time)) {
      state.date = state.time = null;
      toast("Sorry, the time you picked was just taken. Please pick another.", "error");
    }
    cal.refresh(); update();
  }

  /* ------------------------------------------------------------- calendar */
  function firstOpenDay() {
    const win = bookingWindow();
    for (let k = win.first; k <= win.last; k = Cal.addDays(k, 1)) if (dayStatus(k, win) === "open") return k;
    return win.first;
  }

  function dayInfo(key) {
    const win = bookingWindow();
    const status = dayStatus(key, win);
    const free = status === "open" && avail.status === "ready" ? freeCount(key) : null;
    return {
      disabled: status !== "open",
      struck: status === "closed",
      today: key === win.first,
      dot: free > 0,
      note: { closed: "closed", over: "no times left", out: "not bookable yet" }[status]
        || (free === 0 ? "fully booked" : free ? `${free} time${free > 1 ? "s" : ""} open` : ""),
    };
  }

  function emptyState(el, big, small, action) {
    const box = document.createElement("div");
    box.className = "sched-empty";
    const a = document.createElement("p"); a.className = "big"; a.textContent = big;
    const b = document.createElement("p"); b.className = "small"; b.textContent = small;
    box.append(a, b);
    if (action) box.append(action);
    el.append(box);
  }

  function renderPanel(key, el) {
    el.textContent = "";
    if (avail.status === "loading") {
      const list = document.createElement("div");
      list.className = "sched-list"; list.setAttribute("aria-busy", "true");
      for (let i = 0; i < 4; i++) { const s = document.createElement("div"); s.className = "sched-skel"; list.append(s); }
      el.append(list);
      hint.textContent = "Checking availability…";
      return;
    }
    if (avail.status === "failed") {
      const retry = document.createElement("button");
      retry.type = "button"; retry.className = "link-btn"; retry.id = "retryTimes"; retry.textContent = "Try again";
      retry.addEventListener("click", () => { avail.status = "loading"; cal.refresh(); loadAvailability(); });
      emptyState(el, "Couldn't check which times are free.", "Check your connection and try again.", retry);
      hint.textContent = "Couldn't check which times are free.";
      return;
    }
    const slots = slotsFor(key);
    const free = slots.filter((t) => !isTaken(key, t)).length;
    if (!free) {
      emptyState(el, "Fully booked", "Pick another day with a dot under it.");
      hint.textContent = `${fmtDate(key)} is fully booked`;
      return;
    }
    hint.textContent = `${free} time${free > 1 ? "s" : ""} open on ${fmtDate(key)}`;

    const list = document.createElement("ul");
    list.className = "sched-list sched-slots";
    list.setAttribute("aria-label", `Times on ${fmt(key, { weekday: "long", day: "numeric", month: "long" })}`);
    slots.forEach((t) => {
      const taken = isTaken(key, t);
      const picked = state.date === key && state.time === t;
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button"; b.className = "sched-row slot";
      b.dataset.time = t;
      b.disabled = taken;
      b.setAttribute("aria-pressed", String(picked));
      const main = document.createElement("span"); main.className = "sched-row-main";
      const tt = document.createElement("span"); tt.className = "sched-row-t"; tt.textContent = fmtTime(t);
      const ss = document.createElement("span"); ss.className = "sched-row-s"; ss.textContent = taken ? "Taken" : picked ? "Your pick" : "Open";
      main.append(tt, ss);
      b.append(main, Cal.svgIcon(picked ? Cal.ICONS.tick : Cal.ICONS.right));
      li.append(b);
      list.append(li);
    });
    el.append(list);
  }

  const cal = Cal($("#schedule"), {
    label: "Pick a day and time",
    initialDay: firstOpenDay(),
    min: bookingWindow().first,
    max: bookingWindow().last,
    dayInfo,
    renderPanel,
  });

  $("#schedule").addEventListener("click", (e) => {
    const b = e.target.closest(".slot");
    if (!b || b.disabled) return;
    state.date = cal.day;
    state.time = b.dataset.time;
    // update the rows in place so nothing jumps
    $$(".slot", $("#schedule")).forEach((x) => {
      const on = x === b;
      x.setAttribute("aria-pressed", String(on));
      if (!x.disabled) $(".sched-row-s", x).textContent = on ? "Your pick" : "Open";
      x.lastElementChild.replaceWith(Cal.svgIcon(on ? Cal.ICONS.tick : Cal.ICONS.right));
    });
    update();
  });

  /* ------------------------------------------------------------- service + location */
  function pickService(value) {
    state.service = value;
    const r = $(`input[name="service"][value="${value}"]`);
    if (r) r.checked = true;
    $$(".svc").forEach((c) => c.classList.toggle("is-picked", c.dataset.service === value));
    update();
  }
  $$('input[name="service"]').forEach((r) => r.addEventListener("change", () => pickService(r.value)));
  $$("[data-pick]").forEach((btn) => btn.addEventListener("click", () => {
    pickService(btn.dataset.pick);
    $("#book").scrollIntoView({ behavior: reduced() ? "auto" : "smooth" });
    toast(`${SERVICES[btn.dataset.pick].name} chosen. Now pick where.`);
  }));
  $$('input[name="location"]').forEach((r) => r.addEventListener("change", () => { state.location = r.value; update(); }));

  /* ------------------------------------------------------------- details */
  const normalizePhone = (v) => {
    let d = v.replace(/\D/g, "");
    if (d.startsWith("234")) d = d.slice(3);
    if (d.startsWith("0")) d = d.slice(1);
    return /^[789][01]\d{8}$/.test(d) ? d : null;
  };
  const prettyPhone = (d) => `0${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`;
  const cleanName = (v) => v.replace(/\s+/g, " ").trim();
  const validName = (v) => /\p{L}/u.test(v);
  const cleanEmail = (v) => v.trim().toLowerCase();
  const validEmail = (v) => /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(v);

  function setInvalid(fieldId, bad) {
    const f = $(fieldId);
    f.classList.toggle("invalid", bad);
    $("input, textarea", f).setAttribute("aria-invalid", String(bad));
  }
  nameEl.addEventListener("input", () => { setInvalid("#f-name", false); update(); });
  phoneEl.addEventListener("input", () => { setInvalid("#f-phone", false); update(); });
  emailEl.addEventListener("input", () => { setInvalid("#f-email", false); update(); });
  nameEl.addEventListener("blur", () => { if (nameEl.value.trim() && !validName(nameEl.value)) setInvalid("#f-name", true); });
  phoneEl.addEventListener("blur", () => {
    const d = normalizePhone(phoneEl.value);
    if (phoneEl.value.trim() && !d) setInvalid("#f-phone", true);
    if (d) phoneEl.value = prettyPhone(d).slice(1); // tidy to "803 123 4567"
  });
  emailEl.addEventListener("blur", () => {
    const v = cleanEmail(emailEl.value);
    if (v && !validEmail(v)) setInvalid("#f-email", true);
  });

  /* ------------------------------------------------------------- summary */
  function setSum(id, text) { const el = $(id); el.textContent = text || "Not chosen"; el.classList.toggle("empty", !text); }
  function update() {
    const s = state.service && SERVICES[state.service];
    setSum("#s-service", s && s.name);
    setSum("#s-location", state.location && LOCATIONS[state.location].name);
    setSum("#s-date", state.date && fmtDate(state.date));
    setSum("#s-time", state.time && fmtTime(state.time));
    $("#s-total").textContent = naira(s ? s.price : 0);
    $("#step-service").classList.toggle("done", !!state.service);
    $("#step-location").classList.toggle("done", !!state.location);
    $("#step-when").classList.toggle("done", !!state.time);
    $("#step-details").classList.toggle("done",
      validName(nameEl.value) && !!normalizePhone(phoneEl.value) && validEmail(cleanEmail(emailEl.value)));
    errorEl.textContent = "";
  }

  function nudge(stepSel, message) {
    const step = $(stepSel);
    step.classList.remove("attn"); void step.offsetWidth; step.classList.add("attn");
    step.scrollIntoView({ behavior: reduced() ? "auto" : "smooth", block: "center" });
    errorEl.textContent = message;
    toast(message, "error");
  }

  /* ------------------------------------------------------------- submit */
  let sending = false;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (sending) return;
    const name = cleanName(nameEl.value);
    const phone = normalizePhone(phoneEl.value);
    const email = cleanEmail(emailEl.value);
    if (!state.service) return nudge("#step-service", "Choose a set first.");
    if (!state.location) return nudge("#step-location", "Pick Bingham or Kaduna.");
    if (!state.date || !state.time) return nudge("#step-when", "Pick a day and a time.");
    if (!validName(name)) { setInvalid("#f-name", true); nameEl.focus(); return nudge("#step-details", "Add your name."); }
    if (!phone) { setInvalid("#f-phone", true); phoneEl.focus(); return nudge("#step-details", "Add a valid phone number."); }
    if (!validEmail(email)) { setInvalid("#f-email", true); emailEl.focus(); return nudge("#step-details", "Add a valid email address."); }

    sending = true;
    submitBtn.disabled = true;
    submitBtn.classList.add("loading");
    submitBtn.setAttribute("aria-busy", "true");
    $(".btn-label", submitBtn).textContent = "Sending…";
    errorEl.textContent = "";

    try {
      const booking = await api("/api/bookings", {
        method: "POST",
        body: JSON.stringify({
          service: state.service,
          location: state.location,
          date: state.date,
          time: state.time,
          name,
          phone: "0" + phone,
          email,
          note: noteEl.value.trim(),
          website: form.elements.website.value, // honeypot
        }),
      });
      if (!booking || !booking.id) throw new Error("The booking couldn't be confirmed. Please try again.");
      showConfirmation(booking);
      form.reset();
      state.service = state.location = state.date = state.time = null;
      $$(".svc").forEach((c) => c.classList.remove("is-picked"));
      update();
      loadAvailability(); // the slot just booked now shows as taken
    } catch (err) {
      errorEl.textContent = err.message;
      toast(err.message, "error");
      if (err.status === 409 && /time/i.test(err.message)) {
        // someone got there first; refresh the slots so they can pick again
        state.time = null;
        await loadAvailability();
        errorEl.textContent = err.message;
        $("#step-when").scrollIntoView({ behavior: reduced() ? "auto" : "smooth", block: "center" });
      }
    } finally {
      sending = false;
      submitBtn.disabled = false;
      submitBtn.classList.remove("loading");
      submitBtn.removeAttribute("aria-busy");
      $(".btn-label", submitBtn).textContent = "Send booking";
    }
  });

  function showConfirmation(b) {
    const s = SERVICES[b.service] || { name: b.service_name, price: b.price };
    const where = b.location_name || (LOCATIONS[b.location] || {}).name || SITE.business.location;
    $("#cb-first").textContent = String(b.name || "").split(" ")[0];
    $("#cb-phone").textContent = prettyPhone(String(b.phone).slice(1));
    const ticket = $("#cb-ticket");
    ticket.textContent = "";
    [["Ref", b.id, "ref"], ["Set", `${s.name} · ${naira(b.price)}`], ["When", `${fmtDate(b.date)}, ${fmtTime(b.time)}`], ["Where", where], ["Email", b.email]]
      .forEach(([k, v, cls]) => {
        if (!v) return;
        const row = document.createElement("div"); row.className = "sum-row";
        const a = document.createElement("span"); a.textContent = k;
        const c = document.createElement("span"); c.textContent = v; if (cls) c.className = cls;
        row.append(a, c); ticket.append(row);
      });
    const msg = `Hi Rita! I just booked on your site.\n\nRef: ${b.id}\nName: ${b.name}\nPhone: ${b.phone}\nEmail: ${b.email}\nSet: ${s.name} (${naira(b.price)})\nWhere: ${where}\nWhen: ${fmtDate(b.date)}, ${fmtTime(b.time)}${b.note ? `\nNote: ${b.note}` : ""}`;
    $("#cb-wa").href = `https://wa.me/${SITE.business.whatsapp}?text=${encodeURIComponent(msg)}`;
    openOverlay($("#confirmOverlay"));
  }

  update();
  loadAvailability();

  // Coming back to the tab: pick up bookings other people made meanwhile, and
  // if it sat open past midnight, start the calendar from the new today.
  let shownFor = lagosNow().key;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    const k = lagosNow().key;
    if (k !== shownFor) {
      shownFor = k;
      if (state.date && state.date < k) { state.date = state.time = null; update(); }
      if (cal.day < k) cal.select(firstOpenDay());
    }
    loadAvailability();
  });
})();
