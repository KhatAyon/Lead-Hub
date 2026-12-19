(() => {
  "use strict";
  const form = document.querySelector("form[data-hp-capture]");
  if (!form) return;

  const params = new URLSearchParams(window.location.search);
  const skuParam = (params.get("sku") || "").trim();
  const skuBanner = document.getElementById("hp-sku-banner");
  let activeSkuLabel = "";

  if (skuParam && skuBanner) {
    try {
      const map = JSON.parse(skuBanner.getAttribute("data-skus") || "{}");
      if (map && typeof map[skuParam] === "string") {
        activeSkuLabel = map[skuParam];
        skuBanner.textContent = "Bottle detected: " + activeSkuLabel + " — 10% off your next refill with PURE10.";
        skuBanner.hidden = false;
      }
    } catch (_) {
      // ignore malformed SKU map
    }
  }

  const statusEl = document.getElementById("hp-status");
  const submitBtn = form.querySelector('button[type="submit"]');
  const defaultBtnText = submitBtn ? submitBtn.textContent : "Submit";

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!submitBtn) return;

    const fd = new FormData(form);
    const phone = String(fd.get("phone") || "").trim();
    if (!phone || phone.replace(/\D/g, "").length < 9) {
      if (statusEl) {
        statusEl.className = "hp-status hp-err";
        statusEl.textContent = "Please enter a valid Ghana WhatsApp number (e.g. 050 260 6270 or +233 50 260 6270).";
      }
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = "Sending…";
    if (statusEl) {
      statusEl.className = "hp-status";
      statusEl.textContent = "";
    }

    const baseInterest = String(fd.get("interest") || form.getAttribute("data-interest") || "").trim();
    const interest = activeSkuLabel
      ? (baseInterest ? baseInterest + " · " + activeSkuLabel : activeSkuLabel)
      : baseInterest;

    const utmSource = params.get("utm_source") || form.getAttribute("data-utm-source") || "landing";
    const utmMedium = params.get("utm_medium") || form.getAttribute("data-utm-medium") || "web";
    const utmCampaign = params.get("utm_campaign") || form.getAttribute("data-utm-campaign") || "";

    const payload = {
      phone,
      name: String(fd.get("name") || "").trim() || undefined,
      company: String(fd.get("company") || "").trim() || undefined,
      email: String(fd.get("email") || "").trim() || undefined,
      location: String(fd.get("location") || "").trim() || undefined,
      interest: interest || undefined,
      message: String(fd.get("message") || "").trim() || undefined,
      source: form.getAttribute("data-source") || "website_form",
      track: form.getAttribute("data-track") || "unknown",
      marketing_consent: fd.get("marketing_consent") === "true",
      consent_text: form.getAttribute("data-consent-text") || undefined,
      consent_source: form.getAttribute("data-consent-source") || undefined,
      utm_source: utmSource || undefined,
      utm_medium: utmMedium || undefined,
      utm_campaign: utmCampaign || undefined,
      landing_page: (window.location.pathname + window.location.search).slice(0, 500),
      referrer: document.referrer ? document.referrer.slice(0, 500) : undefined,
      website: String(fd.get("website") || ""),
    };

    try {
      const res = await fetch("/api/public/capture", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Could not submit right now.");
      }

      const successText = form.getAttribute("data-success") || "Thank you! Our team will reach out on WhatsApp shortly.";
      const waMsg = form.getAttribute("data-wa-message") || "Hello Honey Palace Africa, I just submitted my request.";
      const waHref = "https://wa.me/233502606270?text=" + encodeURIComponent(waMsg);

      form.innerHTML = "";
      const box = document.createElement("div");
      box.className = "hp-success";
      box.setAttribute("role", "status");

      const p = document.createElement("p");
      p.textContent = successText;
      box.appendChild(p);

      const a = document.createElement("a");
      a.className = "hp-btn";
      a.href = waHref;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = "Message us on WhatsApp now";
      box.appendChild(a);

      form.appendChild(box);
    } catch (err) {
      if (statusEl) {
        statusEl.className = "hp-status hp-err";
        statusEl.textContent =
          (err && err.message ? err.message + " " : "") +
          "You can also WhatsApp +233 50 260 6270 directly.";
      }
      submitBtn.disabled = false;
      submitBtn.textContent = defaultBtnText;
    }
  });
})();
