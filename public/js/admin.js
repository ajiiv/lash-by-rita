/* =============================================================================
   Lash by Rita — Rita's admin page.
   Auth: the password is sent as "Authorization: Bearer …" on each request and
   kept in sessionStorage for this tab only (cleared when the tab closes or on
   log out). All client-supplied text is rendered with textContent.
   ========================================================================== */
(() => {
  "use strict";
  const KEY = "lashbyrita.admin";
  const LOCATION = "NH3 @ LH4";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const naira = (n) => "₦" + Number(n).toLocaleString("en-NG");
  const fmtTime = (t) => { const h = Number(t.slice(0, 2)); return `${((h + 11) % 12) + 1}:00 ${h < 12 ? "AM" : "PM"}`; };
  const fmtDay = (k) => new Date(k + "T00:00:00Z").toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" });
  const fmtStamp = (iso) => { const d = new Date(iso); return isNaN(d) ? iso : d.toLocaleString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }); };
  const todayKey = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
  const waLink = (phone, text) => `https://wa.me/234${String(phone).slice(1)}?text=${encodeURIComponent(text)}`;

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  let password = sessionStorage.getItem(KEY) || "";
  let scope = "upcoming";
  let tab = "bookings";

  async function api(path, options = {}) {
    let res;
    try {
      res = await fetch(path, {
        ...options,
        cache: "no-store",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${password}` },
      });
    } catch {
      throw Object.assign(new Error("No connection to the server."), { status: 0 });
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(typeof data.detail === "string" ? data.detail : "Something went wrong."), { status: res.status });
    return data;
  }

  function show(view) {
    $("#loginView").hidden = view !== "login";
    $("#dashView").hidden = view !== "dash";
    $("#headActions").hidden = view !== "dash";
  }
  function signOut(message) {
    sessionStorage.removeItem(KEY);
    password = "";
    $("#pw").value = "";
    show("login");
    $("#loginErr").textContent = message || "";
    $("#pw").focus();
  }

  /* ------------------------------------------------------------- login */
  $("#loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    password = $("#pw").value;
    $("#loginBtn").disabled = true;
    $("#loginErr").textContent = "";
    try {
      await loadAll();
      sessionStorage.setItem(KEY, password);
      $("#pw").value = "";
      show("dash");
    } catch (err) {
      $("#loginErr").textContent = err.message;
      password = "";
    } finally {
      $("#loginBtn").disabled = false;
    }
  });
  $("#logout").addEventListener("click", () => signOut());

  /* ------------------------------------------------------------- tabs */
  $$('[role="tab"]').forEach((t) => t.addEventListener("click", () => {
    tab = t.id.replace("tab-", "");
    $$('[role="tab"]').forEach((x) => x.setAttribute("aria-selected", String(x === t)));
    $("#panel-bookings").hidden = tab !== "bookings";
    $("#panel-messages").hidden = tab !== "messages";
  }));

  /* ------------------------------------------------------------- data */
  let bookings = [], messages = [];
  async function loadAll() {
    const [b, m] = await Promise.all([api(`/api/admin/bookings?scope=${scope}`), api("/api/admin/messages")]);
    bookings = b.bookings; messages = m.messages;
    renderBookings(); renderMessages();
    $("#updated").textContent = "Updated " + new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  }
  async function refresh() {
    try { await loadAll(); }
    catch (err) {
      if (err.status === 401) return signOut("Please log in again.");
      toast(err.message);
    }
  }

  /* ------------------------------------------------------------- bookings */
  function renderBookings() {
    const live = bookings.filter((b) => b.status !== "cancelled");
    $("#stPending").textContent = live.filter((b) => b.status === "pending").length;
    $("#stToday").textContent = live.filter((b) => b.date === todayKey()).length;
    $("#stMoney").textContent = naira(live.reduce((sum, b) => sum + b.price, 0));

    const list = $("#list");
    list.textContent = "";
    if (!bookings.length) {
      list.append(el("div", "empty", "No bookings yet. They'll show up here as soon as clients book."));
      return;
    }
    const byDay = new Map();
    bookings.forEach((b) => byDay.set(b.date, [...(byDay.get(b.date) || []), b]));
    byDay.forEach((items, day) => {
      const sec = el("div", "day");
      const h = el("h2", null, day === todayKey() ? "Today" : fmtDay(day));
      const n = items.filter((b) => b.status !== "cancelled").length;
      h.append(el("small", null, `${n} booking${n === 1 ? "" : "s"}`));
      sec.append(h);
      items.forEach((b) => sec.append(bookingCard(b)));
      list.append(sec);
    });
  }

  function actionButtons(b) {
    const wrap = el("div", "actions");
    const add = (label, cls, status) => {
      const btn = el("button", `btn btn-sm ${cls}`, label);
      btn.type = "button";
      btn.addEventListener("click", () => setStatus(b, status, btn));
      wrap.append(btn);
    };
    if (b.status === "pending") { add("Confirm", "btn-ok", "confirmed"); add("Cancel", "btn-cancel", "cancelled"); }
    else if (b.status === "confirmed") add("Cancel", "btn-cancel", "cancelled");
    else add("Restore", "btn-cancel", "pending");
    return wrap;
  }

  function contactLinks(meta, phone, waText) {
    const tel = el("a", "tel", phone); tel.href = "tel:" + phone;
    const wa = el("a", "wa", "WhatsApp"); wa.href = waLink(phone, waText); wa.target = "_blank"; wa.rel = "noopener noreferrer";
    meta.append(tel, " · ", wa);
  }

  function bookingCard(b) {
    const card = el("div", `bk ${b.status}`);
    card.append(el("div", "t", fmtTime(b.time)), el("div", "who", b.name));
    const side = el("div", "side");
    side.append(el("span", `pill ${b.status}`, b.status), actionButtons(b));
    card.append(side);
    const meta = el("div", "meta", `${b.service_name} · ${naira(b.price)} · ${b.id} · `);
    contactLinks(meta, b.phone, `Hi ${b.name.split(" ")[0]}! This is Rita from Lash by Rita. Confirming your ${b.service_name} set on ${fmtDay(b.date)} at ${fmtTime(b.time)}. See you at ${LOCATION} 💕`);
    card.append(meta);
    if (b.note) card.append(el("div", "note", b.note));
    const m = actionButtons(b); m.classList.add("m"); card.append(m);
    return card;
  }

  async function setStatus(b, status, btn) {
    btn.disabled = true;
    try {
      Object.assign(b, await api(`/api/admin/bookings/${encodeURIComponent(b.id)}`, { method: "PATCH", body: JSON.stringify({ status }) }));
      renderBookings();
      toast(status === "confirmed" ? `Confirmed ${b.name.split(" ")[0]}` : status === "cancelled" ? "Booking cancelled. The slot is free again." : "Booking restored");
    } catch (err) {
      btn.disabled = false;
      if (err.status === 401) return signOut("Please log in again.");
      toast(err.message);
    }
  }

  /* ------------------------------------------------------------- messages */
  function renderMessages() {
    const fresh = messages.filter((m) => m.status === "new").length;
    $("#newCount").textContent = fresh;
    $("#newCount").hidden = !fresh;
    const list = $("#msgList");
    list.textContent = "";
    if (!messages.length) {
      list.append(el("div", "empty", "No messages yet. Questions from the contact form will appear here."));
      return;
    }
    messages.forEach((m) => {
      const card = el("div", `msg ${m.status}`);
      card.append(el("div", "who", m.name));
      const side = el("div", "side");
      side.append(el("span", `pill ${m.status}`, m.status));
      const btn = el("button", "btn btn-sm btn-cancel", m.status === "new" ? "Mark read" : "Mark unread");
      btn.type = "button";
      btn.addEventListener("click", () => setMessageStatus(m, m.status === "new" ? "read" : "new", btn));
      const actions = el("div", "actions"); actions.append(btn); side.append(actions);
      card.append(side);
      const meta = el("div", "meta", `${fmtStamp(m.created_at)} · `);
      contactLinks(meta, m.phone, `Hi ${m.name.split(" ")[0]}! This is Rita from Lash by Rita, replying to your message.`);
      card.append(meta, el("div", "body", m.message));
      list.append(card);
    });
  }

  async function setMessageStatus(m, status, btn) {
    btn.disabled = true;
    try {
      Object.assign(m, await api(`/api/admin/messages/${encodeURIComponent(m.id)}`, { method: "PATCH", body: JSON.stringify({ status }) }));
      renderMessages();
    } catch (err) {
      btn.disabled = false;
      if (err.status === 401) return signOut("Please log in again.");
      toast(err.message);
    }
  }

  /* ------------------------------------------------------------- misc */
  $$(".seg button").forEach((btn) => btn.addEventListener("click", () => {
    scope = btn.dataset.scope;
    $$(".seg button").forEach((x) => x.setAttribute("aria-pressed", String(x === btn)));
    refresh();
  }));
  $("#refresh").addEventListener("click", refresh);
  // pick up new bookings when Rita comes back to the tab
  document.addEventListener("visibilitychange", () => { if (!document.hidden && password && !$("#dashView").hidden) refresh(); });

  let toastTimer;
  function toast(text) {
    const t = $("#toast");
    t.textContent = text; t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
  }

  if (password) {
    loadAll().then(() => show("dash")).catch(() => signOut());
  } else {
    show("login");
    $("#pw").focus();
  }
})();
