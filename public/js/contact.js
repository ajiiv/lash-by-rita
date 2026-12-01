/* =============================================================================
   Lash by Rita — contact form.
   POST /api/messages → 201 { id, status: "received" }
   Success is shown only after the server says the message was saved.
   ========================================================================== */
(() => {
  "use strict";
  const { $, api, toast } = window.LBR;
  const form = $("#contactForm");
  const btn = $("#contactBtn"), errorEl = $("#contactError");
  const success = $("#contactSuccess"), successText = $("#contactSuccessText");
  const fields = { name: $("#c-name"), phone: $("#c-phone"), message: $("#c-message") };
  const boxes = { name: "#cf-name", phone: "#cf-phone", message: "#cf-message" };

  const normalizePhone = (v) => {
    let d = v.replace(/\D/g, "");
    if (d.startsWith("234")) d = d.slice(3);
    if (d.startsWith("0")) d = d.slice(1);
    return /^[789][01]\d{8}$/.test(d) ? "0" + d : null;
  };
  const checks = {
    name: (v) => /\p{L}/u.test(v),
    phone: (v) => !!normalizePhone(v),
    message: (v) => v.trim().length >= 2,
  };
  function setInvalid(k, bad) {
    $(boxes[k]).classList.toggle("invalid", bad);
    fields[k].setAttribute("aria-invalid", String(bad));
  }
  Object.entries(fields).forEach(([k, el]) => {
    el.addEventListener("input", () => { setInvalid(k, false); errorEl.textContent = ""; });
    el.addEventListener("blur", () => { if (el.value.trim() && !checks[k](el.value)) setInvalid(k, true); });
  });

  let sending = false;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (sending) return;
    success.hidden = true;
    const bad = Object.keys(fields).filter((k) => !checks[k](fields[k].value));
    bad.forEach((k) => setInvalid(k, true));
    if (bad.length) { fields[bad[0]].focus(); return; }

    sending = true;
    btn.disabled = true; btn.classList.add("loading"); btn.setAttribute("aria-busy", "true");
    $(".btn-label", btn).textContent = "Sending…";
    errorEl.textContent = "";
    try {
      const res = await api("/api/messages", {
        method: "POST",
        body: JSON.stringify({
          name: fields.name.value.replace(/\s+/g, " ").trim(),
          phone: normalizePhone(fields.phone.value),
          message: fields.message.value.trim(),
          website: form.elements.website.value, // honeypot
        }),
      });
      if (!res || res.status !== "received") throw new Error("Your message couldn't be sent. Please try again.");
      const phone = normalizePhone(fields.phone.value);
      form.reset();
      successText.textContent = `Rita will get back to you on ${phone}.`;
      success.hidden = false;
      success.focus();
    } catch (err) {
      errorEl.textContent = err.message;
      toast(err.message, "error");
    } finally {
      sending = false;
      btn.disabled = false; btn.classList.remove("loading"); btn.removeAttribute("aria-busy");
      $(".btn-label", btn).textContent = "Send message";
    }
  });
})();
