/*
 * HoneyBot embeddable widget (< 15 KB): streaming replies, quick-reply chips,
 * catalogue product cards, English/Twi/Pidgin support, conversation memory,
 * and safe WhatsApp human handoff.
 *   <script src="https://YOUR-LEADS-APP/honeybot.js" data-api="https://YOUR-LEADS-APP" defer></script>
 */
(function () {
  var sc = document.currentScript;
  var API = (sc && sc.getAttribute("data-api")) || "";
  var SALES_WA = (sc && sc.getAttribute("data-whatsapp")) || "233502606270";
  var CONSENT =
    "By sharing your contact details with HoneyBot, you agree that The Honey Palace Africa Ltd may respond to your enquiry via WhatsApp, SMS, or email under Ghana's Data Protection Act (Act 843). Send STOP or UNSUBSCRIBE at any time to opt out.";
  var CHIPS = [
    { label: "Gift ideas", text: "What honey gift jars or bundles do you recommend?" },
    { label: "Bulk prices", text: "What are your bulk and wholesale honey prices?" },
    { label: "Delivery", text: "How does delivery work in Accra and across Ghana?" },
    { label: "Beekeeping training", text: "Tell me about your beekeeping training and CSR programmes." },
  ];
  var WELCOME =
    "Akwaaba! I'm HoneyBot from The Honey Palace Africa. Ask me in English, Twi, or Pidgin about our raw Ghanaian honey, prices, bulk orders, delivery, or beekeeping training.";

  function makeSid() {
    return "s_" + Math.random().toString(36).slice(2) + Date.now().toString(36);
  }
  function safeGet(k) {
    try { return localStorage.getItem(k); } catch (_) { return null; }
  }
  function safeSet(k, v) {
    try { localStorage.setItem(k, v); } catch (_) {}
  }

  var sid = safeGet("hp_sid");
  if (!sid) {
    sid = makeSid();
    safeSet("hp_sid", sid);
  }
  var utm = new URLSearchParams(location.search).get("utm_campaign") || undefined;
  var histKey = "hp_hist_" + sid;
  var busy = false;
  var synced = false;
  var history = [];
  try {
    var saved = JSON.parse(safeGet(histKey) || "[]");
    if (Array.isArray(saved)) history = saved.slice(-30);
  } catch (_) {}

  var css = document.createElement("style");
  css.textContent =
    "#hpb-btn{position:fixed;right:18px;bottom:18px;z-index:99999;background:#18120c;color:#fff;border:0;border-radius:999px;padding:13px 18px;font:600 14px 'Poppins',system-ui,sans-serif;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.25)}" +
    "#hpb-box{position:fixed;right:18px;bottom:76px;z-index:99999;width:360px;max-width:calc(100vw - 28px);height:530px;max-height:78vh;background:#fff;border:1px solid #e7dfd4;border-radius:16px;box-shadow:0 16px 44px rgba(0,0,0,.28);display:none;flex-direction:column;overflow:hidden;font:14px/1.45 'Poppins',system-ui,sans-serif;color:#18120c}" +
    "#hpb-h{background:#18120c;color:#fff;padding:11px 14px;display:flex;align-items:center;justify-content:space-between;gap:8px}" +
    "#hpb-ht{font-weight:700;font-size:13.5px}#hpb-hs{font-size:11px;color:#d6cbbd}" +
    ".hpb-hb{background:transparent;color:#fff;border:1px solid rgba(255,255,255,.28);border-radius:8px;padding:4px 8px;font:600 11px 'Poppins',system-ui,sans-serif;cursor:pointer}" +
    "#hpb-m{flex:1;overflow:auto;padding:12px;background:#fffcf7;display:flex;flex-direction:column;gap:8px}" +
    ".hpb-b{padding:9px 12px;border-radius:13px;max-width:86%;white-space:pre-wrap;word-wrap:break-word}" +
    ".hpb-u{background:#18120c;color:#fff;align-self:flex-end;border-bottom-right-radius:4px}" +
    ".hpb-a{background:#fff;border:1px solid #e7dfd4;align-self:flex-start;border-bottom-left-radius:4px}" +
    ".hpb-prods{display:flex;flex-wrap:wrap;gap:5px;margin-top:7px}" +
    ".hpb-prod{font-size:11.5px;background:#f6efe4;border:1px solid #e7dfd4;border-radius:8px;padding:4px 8px;color:#3d240c;font-weight:600}" +
    "#hpb-chips{display:flex;flex-wrap:wrap;gap:6px;padding:8px 10px 6px;background:#fff;border-top:1px solid #eee}" +
    ".hpb-chip{background:#f6efe4;color:#18120c;border:1px solid #dfd3c0;border-radius:999px;padding:5px 10px;font:600 12px 'Poppins',system-ui,sans-serif;cursor:pointer}" +
    ".hpb-chip:hover{background:#18120c;color:#fff}" +
    "#hpb-wa-bar{padding:6px 10px;background:#fafafa;border-top:1px solid #eee;display:flex;align-items:center;justify-content:space-between;gap:8px}" +
    "#hpb-wa{display:inline-flex;align-items:center;gap:6px;background:#18120c;color:#fff;text-decoration:none;border-radius:999px;padding:6px 12px;font:600 12px 'Poppins',system-ui,sans-serif}" +
    "#hpb-f{display:flex;border-top:1px solid #eee;background:#fff}#hpb-i{flex:1;border:0;padding:11px 12px;font:14px 'Poppins',system-ui,sans-serif;outline:0}" +
    "#hpb-s{border:0;background:#18120c;color:#fff;padding:0 16px;cursor:pointer;font:600 13.5px 'Poppins',system-ui,sans-serif}#hpb-s:disabled{opacity:.5;cursor:not-allowed}" +
    "#hpb-c{font-size:10px;line-height:1.3;color:#666;background:#fafafa;border-top:1px solid #eee;padding:5px 10px}";
  document.head.appendChild(css);

  var btn = document.createElement("button");
  btn.id = "hpb-btn";
  btn.type = "button";
  btn.setAttribute("aria-label", "Chat with HoneyBot");
  btn.textContent = "🍯 Chat with HoneyBot";

  var box = document.createElement("div");
  box.id = "hpb-box";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-label", "HoneyBot chat");
  box.innerHTML =
    '<div id="hpb-h"><div><div id="hpb-ht">HoneyBot · The Honey Palace Africa</div><div id="hpb-hs">English · Twi · Pidgin · FDA/GSA/Halal</div></div>' +
    '<div><button type="button" class="hpb-hb" id="hpb-reset">New chat</button> <button type="button" class="hpb-hb" id="hpb-x" aria-label="Close">✕</button></div></div>' +
    '<div id="hpb-m" aria-live="polite"></div>' +
    '<div id="hpb-chips"></div>' +
    '<div id="hpb-wa-bar"><span style="font-size:11.5px;color:#574b40">Need a human?</span><a id="hpb-wa" target="_blank" rel="noopener noreferrer">Chat on WhatsApp</a></div>' +
    '<div id="hpb-c"></div>' +
    '<form id="hpb-f"><input id="hpb-i" maxlength="1000" placeholder="Ask about honey, prices, delivery, Twi/Pidgin ok…" autocomplete="off"/><button id="hpb-s" type="submit">Send</button></form>';

  box.querySelector("#hpb-c").textContent = CONSENT;
  var waLink = box.querySelector("#hpb-wa");
  function setHandoff(h) {
    if (h && h.url) {
      waLink.href = h.url;
      waLink.textContent = h.label || "Chat on WhatsApp";
    } else {
      waLink.href = "https://wa.me/" + SALES_WA + "?text=" + encodeURIComponent("Hello Honey Palace Africa! I'd like to speak with your team.");
      waLink.textContent = "Chat on WhatsApp";
    }
  }
  setHandoff(null);

  document.body.appendChild(btn);
  document.body.appendChild(box);

  var msgs = box.querySelector("#hpb-m");
  var input = box.querySelector("#hpb-i");
  var sendBtn = box.querySelector("#hpb-s");
  var chipsWrap = box.querySelector("#hpb-chips");

  CHIPS.forEach(function (c) {
    var cb = document.createElement("button");
    cb.type = "button";
    cb.className = "hpb-chip";
    cb.textContent = c.label;
    cb.onclick = function () { send(c.text); };
    chipsWrap.appendChild(cb);
  });

  function persist() {
    safeSet(histKey, JSON.stringify(history.slice(-30)));
  }

  function addBubble(text, who, products) {
    var d = document.createElement("div");
    d.className = "hpb-b " + (who === "u" ? "hpb-u" : "hpb-a");
    var t = document.createElement("div");
    t.textContent = text;
    d.appendChild(t);
    appendProducts(d, products);
    msgs.appendChild(d);
    msgs.scrollTop = msgs.scrollHeight;
    return { wrap: d, textEl: t };
  }

  function appendProducts(wrap, products) {
    if (!Array.isArray(products) || !products.length) return;
    var old = wrap.querySelector(".hpb-prods");
    if (old) old.remove();
    var pBox = document.createElement("div");
    pBox.className = "hpb-prods";
    products.slice(0, 3).forEach(function (p) {
      if (!p || !p.name || !p.price) return;
      var chip = document.createElement("span");
      chip.className = "hpb-prod";
      chip.textContent = p.name + " · " + p.price + (p.promoPrice ? " (promo " + p.promoPrice + ")" : "");
      pBox.appendChild(chip);
    });
    if (pBox.childNodes.length) wrap.appendChild(pBox);
  }

  function renderHistory() {
    msgs.innerHTML = "";
    addBubble(WELCOME, "a");
    history.forEach(function (m) {
      addBubble(m.text, m.role === "user" ? "u" : "a", m.products);
    });
  }
  renderHistory();

  function syncMemory() {
    if (synced) return;
    synced = true;
    fetch(API + "/api/public/bot?session_id=" + encodeURIComponent(sid))
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (j && Array.isArray(j.messages) && j.messages.length > history.length) {
          history = j.messages.slice(-30);
          persist();
          renderHistory();
        }
      })
      .catch(function () {});
  }

  btn.onclick = function () {
    var open = box.style.display === "flex";
    box.style.display = open ? "none" : "flex";
    if (!open) {
      syncMemory();
      input.focus();
    }
  };
  box.querySelector("#hpb-x").onclick = function () { box.style.display = "none"; };
  box.querySelector("#hpb-reset").onclick = function () {
    sid = makeSid();
    safeSet("hp_sid", sid);
    histKey = "hp_hist_" + sid;
    history = [];
    persist();
    setHandoff(null);
    renderHistory();
  };

  function send(raw) {
    var text = (raw || "").trim();
    if (!text || busy) return;
    busy = true;
    sendBtn.disabled = true;
    input.value = "";
    addBubble(text, "u");
    history.push({ role: "user", text: text });
    persist();

    var botBubble = addBubble("…", "a");
    var streamed = "";

    fetch(API + "/api/public/bot", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream, application/json" },
      body: JSON.stringify({
        session_id: sid,
        message: text,
        page_url: location.href,
        utm_campaign: utm,
        consent_text: CONSENT,
        stream: true,
      }),
    })
      .then(function (res) {
        var ct = (res.headers.get("content-type") || "").toLowerCase();
        if (res.ok && ct.indexOf("text/event-stream") !== -1 && res.body && res.body.getReader) {
          var reader = res.body.getReader();
          var dec = new TextDecoder();
          var buf = "";
          var finalData = null;

          function pump() {
            return reader.read().then(function (chunk) {
              if (chunk.done) return finalData;
              buf += dec.decode(chunk.value, { stream: true });
              var events = buf.split("\n\n");
              buf = events.pop() || "";
              events.forEach(function (evt) {
                var evName = "message";
                var dataLine = "";
                evt.split("\n").forEach(function (line) {
                  if (line.indexOf("event:") === 0) evName = line.slice(6).trim();
                  else if (line.indexOf("data:") === 0) dataLine += line.slice(5).trim();
                });
                if (!dataLine) return;
                try {
                  var obj = JSON.parse(dataLine);
                  if (evName === "delta" && obj.text) {
                    streamed += obj.text;
                    botBubble.textEl.textContent = streamed;
                    msgs.scrollTop = msgs.scrollHeight;
                  } else if (evName === "done") {
                    finalData = obj;
                  }
                } catch (_) {}
              });
              return pump();
            });
          }
          return pump();
        }
        return res.json();
      })
      .then(function (j) {
        var reply = (j && j.reply) || streamed || "Please WhatsApp us on +233 50 260 6270.";
        botBubble.textEl.textContent = reply;
        var prods = (j && j.recommended_products) || [];
        appendProducts(botBubble.wrap, prods);
        if (j && j.whatsapp_handoff) setHandoff(j.whatsapp_handoff);
        history.push({ role: "model", text: reply, products: prods });
        persist();
        msgs.scrollTop = msgs.scrollHeight;
      })
      .catch(function () {
        botBubble.textEl.textContent = "Connection problem — please WhatsApp us on +233 50 260 6270.";
      })
      .finally(function () {
        busy = false;
        sendBtn.disabled = false;
        input.focus();
      });
  }

  box.querySelector("#hpb-f").onsubmit = function (e) {
    e.preventDefault();
    send(input.value);
  };
})();
