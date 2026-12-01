/* =============================================================================
   Lash by Rita — booking form.
   Talks to:  GET /api/availability?date=YYYY-MM-DD   →  { taken: ["10:00", …] }
              POST /api/bookings                       →  201 with the saved booking
   The confirmation dialog only opens after the server has saved the booking.
   ========================================================================== */
(() => {
  "use strict";
  const { $, $$, api, toast, naira, reduced, openOverlay, SITE } = window.LBR;
  const SERVICES = SITE.services;
  const { hours: HOURS, windowDays, closedWeekdays, timeZone } = SITE.booking;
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
  const keyOf = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const fmt = (key, opts) => utcDate(key).toLocaleDateString("en-GB", { timeZone: "UTC", ...opts });
  const fmtDate = (key) => fmt(key, { weekday: "short", day: "numeric", month: "short" });
  const fmtTime = (t) => { const hr = Number(t.slice(0, 2)); return `${((hr + 11) % 12) + 1}:00 ${hr < 12 ? "AM" : "PM"}`; };

  const state = { service: null, date: null, time: null };
  const form = $("#bookingForm");
  const datesEl = $("#dates"), timesEl = $("#times"), hint = $("#timeHint"), retryBtn = $("#retryTimes");
  const nameEl = $("#name"), phoneEl = $("#phone"), noteEl = $("#note");
  const submitBtn = $("#submitBtn"), errorEl = $("#bookingError");

  /* ------------------------------------------------------------- days (month calendar) */
  const calTitle = $("#calTitle"), calPrev = $("#calPrev"), calNext = $("#calNext");
  const lastSlot = Number(HOURS[HOURS.length - 1].slice(0, 2));
  const monthOf = (key) => key.slice(0, 7);
  let viewMonth = null; // "YYYY-MM" currently shown

  /** Which days can be booked right now, in Lagos time. */
  function bookingWindow() {
    const now = lagosNow();
    const start = utcDate(now.key);
    const end = new Date(start); end.setUTCDate(start.getUTCDate() + windowDays - 1);
    return { now, first: now.key, last: keyOf(end) };
  }
  function dayStatus(key, win) {
    if (key < win.first || key > win.last) return "out";
    if (closedWeekdays.includes(utcDate(key).getUTCDay())) return "closed";
    if (key === win.first && win.now.hour >= lastSlot) return "over"; // no times left today
    return "open";
  }

  function renderDates(focusKey) {
    const win = bookingWindow();
    if (!viewMonth) viewMonth = monthOf(state.date || win.first);
    const [y, m] = viewMonth.split("-").map(Number);
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7; // weeks start Monday

    calTitle.textContent = new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-GB", { timeZone: "UTC", month: "long", year: "numeric" });
    calPrev.disabled = viewMonth <= monthOf(win.first);
    calNext.disabled = viewMonth >= monthOf(win.last);

    datesEl.textContent = "";
    for (let i = 0; i < lead; i++) { const pad = document.createElement("span"); pad.className = "cal-pad"; datesEl.append(pad); }
    for (let d = 1; d <= daysInMonth; d++) {
      const key = `${viewMonth}-${pad(d)}`;
      const status = dayStatus(key, win);
      const b = document.createElement("button");
      b.type = "button";
      b.className = "date" + (status === "open" ? " open" : "") + (status === "closed" ? " closed" : "") + (key === win.first ? " today" : "");
      b.dataset.key = key;
      b.textContent = String(d);
      b.disabled = status !== "open";
      b.tabIndex = -1;
      b.setAttribute("aria-pressed", String(state.date === key));
      const why = { closed: ", closed", over: ", no times left", out: "" }[status] || "";
      b.setAttribute("aria-label", fmt(key, { weekday: "long", day: "numeric", month: "long" }) + (key === win.first ? ", today" : "") + why);
      datesEl.append(b);
    }
    // one Tab stop for the whole grid; arrow keys move inside it
    const keep = (focusKey && $(`.date[data-key="${focusKey}"]:not([disabled])`, datesEl))
      || (state.date && $(`.date[data-key="${state.date}"]`, datesEl)) || $(".date:not([disabled])", datesEl);
    if (keep) keep.tabIndex = 0;
    if (focusKey && keep) keep.focus();
  }

  function selectDay(key) {
    state.date = key; state.time = null;
    $$(".date", datesEl).forEach((x) => {
      x.setAttribute("aria-pressed", String(x.dataset.key === key));
      x.tabIndex = x.dataset.key === key ? 0 : -1;
    });
    renderTimes(); update();
  }
  datesEl.addEventListener("click", (e) => {
    const b = e.target.closest(".date");
    if (!b || b.disabled) return;
    selectDay(b.dataset.key);
  });
  calPrev.addEventListener("click", () => shiftMonth(-1));
  calNext.addEventListener("click", () => shiftMonth(1));
  function shiftMonth(delta) {
    const [y, m] = viewMonth.split("-").map(Number);
    const d = new Date(Date.UTC(y, m - 1 + delta, 1));
    viewMonth = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
    renderDates();
  }

  // Arrow keys: move between bookable days (crossing months), Enter/Space picks.
  datesEl.addEventListener("keydown", (e) => {
    const from = e.target.closest(".date");
    if (!from) return;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (!step) return;
    e.preventDefault();
    const win = bookingWindow();
    const d = utcDate(from.dataset.key);
    for (let i = 0; i < 14; i++) {
      d.setUTCDate(d.getUTCDate() + step);
      const key = keyOf(d);
      if (key < win.first || key > win.last) return;
      if (dayStatus(key, win) === "open") {
        if (monthOf(key) !== viewMonth) { viewMonth = monthOf(key); renderDates(key); }
        else {
          $$(".date", datesEl).forEach((x) => { x.tabIndex = x.dataset.key === key ? 0 : -1; });
          $(`.date[data-key="${key}"]`, datesEl).focus();
        }
        return;
      }
    }
  });

  /* ------------------------------------------------------------- times */
  let timesRequest = 0;
  async function renderTimes() {
    timesEl.textContent = "";
    retryBtn.hidden = true;
    if (!state.date) {
      const empty = document.createElement("div");
      empty.className = "times-empty";
      empty.textContent = "Pick a day to see open times.";
      timesEl.append(empty);
      hint.textContent = "Choose a day first";
      return;
    }
    // Draw the slots straight away (dimmed), then fill in what's taken.
    const day = state.date;
    const now = lagosNow();
    const buttons = HOURS.map((t) => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "time"; b.dataset.time = t;
      b.textContent = fmtTime(t);
      b.setAttribute("aria-pressed", String(state.time === t));
      b.disabled = day === now.key && Number(t.slice(0, 2)) <= now.hour;
      timesEl.append(b);
      return b;
    });
    timesEl.setAttribute("aria-busy", "true");
    hint.textContent = "Checking availability…";

    const req = ++timesRequest;
    let taken = new Set(), failed = false;
    try {
      taken = new Set((await api(`/api/availability?date=${encodeURIComponent(day)}`)).taken || []);
    } catch {
      failed = true;
    }
    if (req !== timesRequest) return; // a newer day was picked meanwhile

    let open = 0;
    buttons.forEach((b) => {
      if (taken.has(b.dataset.time)) { b.disabled = true; b.setAttribute("aria-label", fmtTime(b.dataset.time) + ", taken"); }
      if (b.disabled && state.time === b.dataset.time) { state.time = null; b.setAttribute("aria-pressed", "false"); }
      if (!b.disabled) open++;
    });
    timesEl.removeAttribute("aria-busy");
    if (failed) {
      hint.textContent = "Couldn't check which times are free.";
      retryBtn.hidden = false;
    } else {
      hint.textContent = open ? `${open} time${open > 1 ? "s" : ""} open` : "Fully booked. Try another day.";
    }
    update();
  }
  timesEl.addEventListener("click", (e) => {
    const b = e.target.closest(".time");
    if (!b || b.disabled) return;
    state.time = b.dataset.time;
    $$(".time", timesEl).forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    update();
  });
  retryBtn.addEventListener("click", renderTimes);

  /* ------------------------------------------------------------- service */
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
    toast(`${SERVICES[btn.dataset.pick].name} chosen. Now pick a day.`);
  }));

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

  function setInvalid(fieldId, bad) {
    const f = $(fieldId);
    f.classList.toggle("invalid", bad);
    $("input, textarea", f).setAttribute("aria-invalid", String(bad));
  }
  nameEl.addEventListener("input", () => { setInvalid("#f-name", false); update(); });
  phoneEl.addEventListener("input", () => { setInvalid("#f-phone", false); update(); });
  nameEl.addEventListener("blur", () => { if (nameEl.value.trim() && !validName(nameEl.value)) setInvalid("#f-name", true); });
  phoneEl.addEventListener("blur", () => {
    const d = normalizePhone(phoneEl.value);
    if (phoneEl.value.trim() && !d) setInvalid("#f-phone", true);
    if (d) phoneEl.value = prettyPhone(d).slice(1); // tidy to "803 123 4567"
  });

  /* ------------------------------------------------------------- summary */
  function setSum(id, text) { const el = $(id); el.textContent = text || "Not chosen"; el.classList.toggle("empty", !text); }
  function update() {
    const s = state.service && SERVICES[state.service];
    setSum("#s-service", s && s.name);
    setSum("#s-date", state.date && fmtDate(state.date));
    setSum("#s-time", state.time && fmtTime(state.time));
    $("#s-total").textContent = naira(s ? s.price : 0);
    $("#step-service").classList.toggle("done", !!state.service);
    $("#step-date").classList.toggle("done", !!state.date);
    $("#step-time").classList.toggle("done", !!state.time);
    $("#step-details").classList.toggle("done", validName(nameEl.value) && !!normalizePhone(phoneEl.value));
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
    if (!state.service) return nudge("#step-service", "Choose a set first.");
    if (!state.date) return nudge("#step-date", "Pick a day.");
    if (!state.time) return nudge("#step-time", "Pick a time.");
    if (!validName(name)) { setInvalid("#f-name", true); nameEl.focus(); return nudge("#step-details", "Add your name."); }
    if (!phone) { setInvalid("#f-phone", true); phoneEl.focus(); return nudge("#step-details", "Add a valid phone number."); }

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
          date: state.date,
          time: state.time,
          name,
          phone: "0" + phone,
          note: noteEl.value.trim(),
          website: form.elements.website.value, // honeypot
        }),
      });
      if (!booking || !booking.id) throw new Error("The booking couldn't be confirmed. Please try again.");
      showConfirmation(booking);
      form.reset();
      state.service = state.date = state.time = null;
      $$(".svc").forEach((c) => c.classList.remove("is-picked"));
      viewMonth = null; renderDates();
      renderTimes(); update();
    } catch (err) {
      errorEl.textContent = err.message;
      toast(err.message, "error");
      if (err.status === 409 && /time/i.test(err.message)) {
        // someone got there first; refresh the slots so they can pick again
        state.time = null; renderTimes(); update();
        errorEl.textContent = err.message;
        $("#step-time").scrollIntoView({ behavior: reduced() ? "auto" : "smooth", block: "center" });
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
    $("#cb-first").textContent = String(b.name || "").split(" ")[0];
    $("#cb-phone").textContent = prettyPhone(String(b.phone).slice(1));
    const ticket = $("#cb-ticket");
    ticket.textContent = "";
    [["Ref", b.id, "ref"], ["Set", `${s.name} · ${naira(b.price)}`], ["When", `${fmtDate(b.date)}, ${fmtTime(b.time)}`], ["Where", SITE.business.location]]
      .forEach(([k, v, cls]) => {
        const row = document.createElement("div"); row.className = "sum-row";
        const a = document.createElement("span"); a.textContent = k;
        const c = document.createElement("span"); c.textContent = v; if (cls) c.className = cls;
        row.append(a, c); ticket.append(row);
      });
    const msg = `Hi Rita! I just booked on your site.\n\nRef: ${b.id}\nName: ${b.name}\nPhone: ${b.phone}\nSet: ${s.name} (${naira(b.price)})\nWhen: ${fmtDate(b.date)}, ${fmtTime(b.time)}${b.note ? `\nNote: ${b.note}` : ""}`;
    $("#cb-wa").href = `https://wa.me/${SITE.business.whatsapp}?text=${encodeURIComponent(msg)}`;
    openOverlay($("#confirmOverlay"));
  }

  renderDates(); renderTimes(); update();
  // If the tab sat open past midnight, rebuild the calendar when it's revisited.
  let shownFor = lagosNow().key;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    const k = lagosNow().key;
    if (k !== shownFor) { shownFor = k; state.date = state.time = null; viewMonth = null; renderDates(); renderTimes(); update(); }
  });
})();
