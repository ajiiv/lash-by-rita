/* =============================================================================
   Lash by Rita — shared helpers and page interactions.
   Exposes window.LBR for booking.js and contact.js.
   No HTML from data is ever written with innerHTML: text goes in via
   textContent, so nothing typed by a visitor can run as code.
   ========================================================================== */
(() => {
  "use strict";
  document.documentElement.classList.add("js");

  const SITE = window.LASHBYRITA;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  const naira = (n) => "₦" + Number(n).toLocaleString("en-NG");

  /** Build an element: h("a", { class: "x", href: "/" }, "text", childEl) */
  function h(tag, attrs = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === false || v == null) continue;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const c of children) if (c != null) el.append(c);
    return el;
  }
  function icon(id) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", "#" + id);
    svg.append(use);
    return svg;
  }

  /** Talk to the server. Throws an Error whose message is safe to show. */
  async function api(path, options = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    let res;
    try {
      res = await fetch(path, {
        ...options,
        signal: ctrl.signal,
        headers: { "Content-Type": "application/json", Accept: "application/json", ...(options.headers || {}) },
        credentials: "same-origin",
      });
    } catch (e) {
      const msg = e.name === "AbortError"
        ? "The server took too long to answer. Please try again."
        : "No connection. Check your internet and try again.";
      throw Object.assign(new Error(msg), { status: 0 });
    } finally {
      clearTimeout(timer);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const detail = typeof data.detail === "string" ? data.detail : "";
      throw Object.assign(new Error(detail || "Something went wrong. Please try again."), { status: res.status });
    }
    return data;
  }

  /* ------------------------------------------------------------- toast */
  let toastTimer;
  function toast(text, kind = "") {
    const t = $("#toast");
    t.textContent = text;
    t.classList.toggle("error", kind === "error");
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 3200);
  }

  /* ------------------------------------------------------------- overlays */
  let lastFocus = null;
  const openOverlays = [];
  function openOverlay(o, focusEl) {
    lastFocus = document.activeElement;
    o.hidden = false;
    void o.offsetWidth; // start the transition from the hidden state
    o.classList.add("open");
    openOverlays.push(o);
    document.body.style.overflow = "hidden";
    (focusEl || $("[data-close], .btn", o))?.focus({ preventScroll: true });
  }
  function closeOverlay(o) {
    if (!o.classList.contains("open")) return;
    o.classList.remove("open");
    openOverlays.splice(openOverlays.indexOf(o), 1);
    const done = () => { if (!o.classList.contains("open")) o.hidden = true; };
    if (reduced()) done(); else setTimeout(done, 200);
    if (!openOverlays.length) document.body.style.overflow = "";
    lastFocus?.focus?.({ preventScroll: true });
  }
  $$(".overlay").forEach((o) => o.addEventListener("click", (e) => {
    if (e.target === o || e.target.closest("[data-close]")) closeOverlay(o);
  }));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && openOverlays.length) closeOverlay(openOverlays[openOverlays.length - 1]);
    // keep Tab inside the top dialog
    if (e.key === "Tab" && openOverlays.length) {
      const top = openOverlays[openOverlays.length - 1];
      const f = $$("a[href], button:not([disabled]), input, textarea, [tabindex]:not([tabindex='-1'])", top).filter((x) => x.offsetParent !== null);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });

  /* ------------------------------------------------------------- business data */
  const biz = SITE.business;
  $$('[data-biz="phone"]').forEach((el) => { el.textContent = biz.phoneDisplay; });
  $$('[data-biz="location"]').forEach((el) => { el.textContent = biz.location; });
  $$('[data-biz-href="tel"]').forEach((el) => { el.href = "tel:" + biz.phoneIntl; });
  $$('[data-biz-href="whatsapp"]').forEach((el) => { el.href = "https://wa.me/" + biz.whatsapp; });
  $$("[data-price]").forEach((el) => {
    const s = SITE.services[el.dataset.price];
    if (s) el.textContent = naira(s.price);
  });
  $("#yr").textContent = new Date().getFullYear();

  /* ------------------------------------------------------------- header + nav */
  const header = $(".site-header");
  const toggle = $(".menu-toggle");
  const mobileNav = $("#mobileNav");

  function setMenu(open) {
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
    mobileNav.classList.toggle("open", open);
    mobileNav.inert = !open;
    if (open) $("a", mobileNav).focus({ preventScroll: true });
  }
  toggle.addEventListener("click", () => setMenu(toggle.getAttribute("aria-expanded") !== "true"));
  mobileNav.addEventListener("click", (e) => { if (e.target.closest("a")) setMenu(false); });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && toggle.getAttribute("aria-expanded") === "true") { setMenu(false); toggle.focus(); }
  });
  document.addEventListener("click", (e) => {
    if (toggle.getAttribute("aria-expanded") === "true" && !header.contains(e.target)) setMenu(false);
  });
  matchMedia("(min-width: 960px)").addEventListener("change", (e) => { if (e.matches) setMenu(false); });

  // shadow under the header once the page has scrolled
  const sentinel = h("div", { "aria-hidden": "true" });
  sentinel.style.cssText = "position:absolute;top:0;height:1px;width:1px";
  document.body.prepend(sentinel);
  new IntersectionObserver(([en]) => header.classList.toggle("scrolled", !en.isIntersecting)).observe(sentinel);

  // highlight the section you're reading in the desktop nav
  const navLinks = $$(".nav-desktop a");
  const sections = navLinks.map((a) => $(a.getAttribute("href"))).filter(Boolean);
  const spy = new IntersectionObserver((entries) => {
    entries.forEach((en) => {
      if (!en.isIntersecting) return;
      navLinks.forEach((a) => a.setAttribute("aria-current", String(a.getAttribute("href") === "#" + en.target.id)));
    });
  }, { rootMargin: "-45% 0px -50% 0px" });
  sections.forEach((s) => spy.observe(s));

  // smooth-scroll in-page links, then move focus for keyboard/screen-reader users
  document.addEventListener("click", (e) => {
    const a = e.target.closest('a[href^="#"]');
    if (!a || e.defaultPrevented || e.metaKey || e.ctrlKey) return;
    const id = a.getAttribute("href");
    const target = id === "#" ? null : $(id);
    if (!target) return;
    e.preventDefault();
    target.scrollIntoView({ behavior: reduced() ? "auto" : "smooth", block: "start" });
    history.replaceState(null, "", id);
    if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
    target.focus({ preventScroll: true });
  });

  /* ------------------------------------------------------------- reveal on scroll */
  const io = new IntersectionObserver((entries) => {
    entries.forEach((en) => {
      if (!en.isIntersecting) return;
      const sib = $$(".iv", en.target.parentElement);
      const idx = Math.max(0, sib.indexOf(en.target));
      en.target.style.transitionDelay = `${[0, 60, 100, 130, 150][idx] ?? 160}ms`;
      en.target.classList.add("in");
      io.unobserve(en.target);
    });
  }, { rootMargin: "0px 0px -60px 0px" });
  $$(".iv").forEach((el) => io.observe(el));

  /* ------------------------------------------------------------- service cards */
  $$(".svc-more").forEach((btn) => btn.addEventListener("click", () => {
    const open = btn.getAttribute("aria-expanded") !== "true";
    btn.setAttribute("aria-expanded", String(open));
    $("#" + btn.getAttribute("aria-controls")).classList.toggle("open", open);
  }));

  /* ------------------------------------------------------------- gallery + lightbox */
  const gallery = $("#gallery");
  const photos = SITE.gallery || [];
  photos.forEach((p, i) => {
    const btn = h("button", { class: "g-item iv", type: "button", "aria-label": `View photo: ${p.alt}` },
      h("img", { src: p.thumb || p.src, alt: p.alt, loading: "lazy", decoding: "async" }),
      p.caption ? h("span", { class: "g-cap", text: p.caption }) : null);
    btn.addEventListener("click", () => openLightbox(i));
    gallery.append(btn);
  });
  // closing tile: honest call to action instead of fake photos
  const cta = h("a", { class: "g-cta iv", href: "#book" },
    icon("i-sparkle"),
    h("span", { class: "script", text: "your turn" }),
    h("strong", { text: "Your lashes could be next." }),
    h("span", { class: "go" }, "Book a session", icon("i-arrow")));
  cta.firstChild.classList.add("spark");
  gallery.append(cta);
  $$(".iv", gallery).forEach((el) => io.observe(el));

  const lb = $("#lightbox"), lbImg = $("#lbImg"), lbCap = $("#lbCaption"), lbCount = $("#lbCount");
  let lbIndex = 0;
  function showPhoto(i) {
    lbIndex = (i + photos.length) % photos.length;
    const p = photos[lbIndex];
    lbImg.classList.remove("ready");
    lbImg.onload = () => lbImg.classList.add("ready");
    lbImg.src = p.src;
    lbImg.alt = p.alt;
    if (lbImg.complete) lbImg.classList.add("ready");
    lbCap.textContent = p.caption || "";
    lbCount.textContent = `${lbIndex + 1} / ${photos.length}`;
    const multi = photos.length > 1;
    $(".lb-prev", lb).hidden = !multi;
    $(".lb-next", lb).hidden = !multi;
  }
  function openLightbox(i) { showPhoto(i); openOverlay(lb, $(".lb-close", lb)); }
  $(".lb-prev", lb).addEventListener("click", () => showPhoto(lbIndex - 1));
  $(".lb-next", lb).addEventListener("click", () => showPhoto(lbIndex + 1));
  document.addEventListener("keydown", (e) => {
    if (!lb.classList.contains("open")) return;
    if (e.key === "ArrowLeft") showPhoto(lbIndex - 1);
    if (e.key === "ArrowRight") showPhoto(lbIndex + 1);
  });
  // swipe: a short quick flick is enough, not just a long drag
  let sx = null, st = 0;
  lb.addEventListener("pointerdown", (e) => { if (e.isPrimary) { sx = e.clientX; st = performance.now(); } });
  lb.addEventListener("pointerup", (e) => {
    if (sx == null || photos.length < 2) return;
    const dx = e.clientX - sx, v = Math.abs(dx) / (performance.now() - st);
    sx = null;
    if (Math.abs(dx) > 60 || (Math.abs(dx) > 20 && v > 0.11)) showPhoto(lbIndex + (dx < 0 ? 1 : -1));
  });

  /* ------------------------------------------------------------- before & after */
  const pairs = SITE.beforeAfter || [];
  if (pairs.length) {
    const wrap = h("div", { class: "ba-list" });
    pairs.forEach((p) => {
      const top = h("img", { class: "ba-after", src: p.after, alt: "", loading: "lazy" });
      const range = h("input", { type: "range", min: "0", max: "100", value: "50", "aria-label": `Compare before and after: ${p.alt}` });
      const set = (v) => { top.style.clipPath = `inset(0 0 0 ${v}%)`; };
      range.addEventListener("input", () => set(range.value));
      set(50);
      wrap.append(h("figure", { class: "ba" },
        h("div", { class: "ba-stage" }, h("img", { src: p.before, alt: p.alt, loading: "lazy" }), top,
          h("span", { class: "ba-label l", text: "Before" }), h("span", { class: "ba-label r", text: "After" }), range)));
    });
    gallery.after(wrap);
  }

  /* ------------------------------------------------------------- testimonials */
  const reviews = SITE.testimonials || [];
  if (reviews.length) {
    const list = $("#reviewList");
    reviews.forEach((r) => list.append(h("figure", { class: "review" },
      h("blockquote", { text: `“${r.quote}”` }),
      h("figcaption", { text: r.service ? `${r.name} · ${r.service}` : r.name }))));
    $("#reviews").hidden = false;
  }

  /* ------------------------------------------------------------- socials */
  const socials = $("#socials");
  const SOCIAL_ICONS = { instagram: ["i-insta", "Instagram"], tiktok: ["i-tiktok", "TikTok"] };
  Object.entries(SITE.socials || {}).forEach(([k, url]) => {
    if (!url || !/^https:\/\//.test(url) || !SOCIAL_ICONS[k]) return;
    socials.append(h("a", { href: url, target: "_blank", rel: "noopener noreferrer", "aria-label": `Lash by Rita on ${SOCIAL_ICONS[k][1]}` }, icon(SOCIAL_ICONS[k][0])));
  });

  /* ------------------------------------------------------------- mobile CTA */
  const mcta = $("#mobileCta");
  const hideFor = new Set();
  const ctaIO = new IntersectionObserver((entries) => {
    entries.forEach((en) => (en.isIntersecting ? hideFor.add(en.target) : hideFor.delete(en.target)));
    mcta.classList.toggle("hide", hideFor.size > 0);
  });
  [".hero", "#book", "#contact", ".site-footer"].forEach((s) => $(s) && ctaIO.observe($(s)));

  window.LBR = { $, $$, h, icon, api, toast, naira, reduced, openOverlay, closeOverlay, SITE };
})();
