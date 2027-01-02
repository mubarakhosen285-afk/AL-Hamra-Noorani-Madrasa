/* =====================================================================
   আল হামরা অ্যাডমিন — ⚙️ সেটিংস (ভয়েস) + 🔐 PIN বের-হওয়া পাহারা
   - ভয়েস পছন্দ (মেয়ে/ছেলে, স্বর, গতি, আওয়াজ) এই ডিভাইসে জমা থাকে,
     QR স্ক্যানার একই সেটিংস পড়ে বলে।
   - PIN কখনো সরাসরি জমা হয় না — শুধু hash জমা থাকে, দেখাও যায় না।
   - স্ক্যান চলার সময় Back / বন্ধ / প্যানেলে ফেরা — PIN ছাড়া হবে না।
   - Admin ছেড়ে বাইরে যাওয়া / ট্যাব বন্ধে ব্রাউজারের সতর্কবার্তা আসবে।
     Admin-এর ভেতরের পেজে যাওয়া-আসায় PIN লাগবে না।
   - PIN বসানো না থাকলে পাহারা চালু থাকে না (আগে ⚙️ থেকে PIN বসাতে হবে)।
   ===================================================================== */
(function () {
  "use strict";
  if (window.AdminSettings) return;

  var VOICE_KEY = "alhamra_voice_settings";
  var CAMCOVER_KEY = "alhamra_qr_camera_cover";
  var PIN_KEY = "alhamra_exit_pin_hash";
  var GUARD_KEY = "alhamra_exit_guard";
  var INTERNAL_KEY = "alhamra_internal_nav";

  /* ---------------- ভয়েস সেটিংস ---------------- */
  var DEFAULTS = { gender: "female", pitch: 1.1, rate: 0.95, volume: 1 };
  function clamp(v, lo, hi, dflt) {
    v = parseFloat(v);
    if (!isFinite(v)) return dflt;
    return Math.min(hi, Math.max(lo, v));
  }
  function getVoiceSettings() {
    var s = {};
    try { s = JSON.parse(localStorage.getItem(VOICE_KEY) || "{}") || {}; } catch (e) { s = {}; }
    return {
      gender: s.gender === "male" ? "male" : "female",
      pitch: clamp(s.pitch, 0.5, 1.8, DEFAULTS.pitch),
      rate: clamp(s.rate, 0.6, 1.4, DEFAULTS.rate),
      volume: clamp(s.volume, 0.2, 1, DEFAULTS.volume)
    };
  }
  function saveVoiceSettings(s) {
    var clean = {
      gender: s.gender === "male" ? "male" : "female",
      pitch: clamp(s.pitch, 0.5, 1.8, DEFAULTS.pitch),
      rate: clamp(s.rate, 0.6, 1.4, DEFAULTS.rate),
      volume: clamp(s.volume, 0.2, 1, DEFAULTS.volume)
    };
    try { localStorage.setItem(VOICE_KEY, JSON.stringify(clean)); } catch (e) {}
    return clean;
  }

  /* ---------------- স্ক্যানার ক্যামেরা ঢাকনা ----------------
     চালু থাকলে ক্যামেরা stream চলতেই থাকে ও স্ক্যান হয়, শুধু
     preview-র উপর কার্ডের ছবি ঢাকা থাকে — চেহারা দেখা যায় না।
     ক্যামেরা আসলেই চালু থাকে, মোবাইলের ক্যামেরা-চিহ্ন দেখা যেতে পারে। */
  function getCameraCover() {
    try { return localStorage.getItem(CAMCOVER_KEY) === "on"; } catch (e) { return false; }
  }
  function saveCameraCover(on) {
    try { localStorage.setItem(CAMCOVER_KEY, on ? "on" : "off"); } catch (e) {}
    try { window.dispatchEvent(new CustomEvent("alhamra-camcover", { detail: { on: !!on } })); } catch (e) {}
    return !!on;
  }

  var FEMALE_HINTS = ["female", "woman", "zira", "aria", "jenny", "samantha", "tanisha", "nabanita", "sabina", "sharmila", "priya", "kalpana", "heera", "veena", "lekha", "asha", "meera"];
  var MALE_HINTS = ["male", "man", "david", "bashkar", "pradeep", "hemant", "ravi", "arjun", "kabir", "rahul", "amit", "george", "ryan", "christopher", "eric"];
  function voiceGender(v) {
    var n = ((v && v.name) || "").toLowerCase();
    var i;
    for (i = 0; i < FEMALE_HINTS.length; i++) if (n.indexOf(FEMALE_HINTS[i]) !== -1) return "female";
    for (i = 0; i < MALE_HINTS.length; i++) if (n.indexOf(MALE_HINTS[i]) !== -1) return "male";
    return "";
  }
  function bnVoices() {
    try {
      return (window.speechSynthesis ? speechSynthesis.getVoices() : [])
        .filter(function (v) { return /^bn([-_]|$)/i.test(v.lang || ""); });
    } catch (e) { return []; }
  }
  /* পছন্দের লিঙ্গের বাংলা ভয়েস থাকলে সেটা, না হলে যেটা আছে সেটা (স্বর বদলে মানিয়ে নেওয়া হয়) */
  function pickVoice(gender, voices) {
    var list = voices || bnVoices();
    if (!list.length) return { voice: null, matched: false };
    for (var i = 0; i < list.length; i++) {
      if (voiceGender(list[i]) === gender) return { voice: list[i], matched: true };
    }
    return { voice: list[0], matched: false };
  }
  function effectivePitch(settings, matched) {
    var p = settings.pitch;
    if (!matched) p = settings.gender === "female" ? Math.min(2, p * 1.12) : Math.max(0.4, p * 0.82);
    return Math.min(2, Math.max(0.4, p));
  }
  function speak(text, settingsOverride) {
    if (!("speechSynthesis" in window)) return false;
    var s = settingsOverride || getVoiceSettings();
    try {
      speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(text);
      u.lang = "bn-BD";
      var picked = pickVoice(s.gender);
      if (picked.voice) u.voice = picked.voice;
      u.pitch = effectivePitch(s, picked.matched);
      u.rate = s.rate;
      u.volume = s.volume;
      speechSynthesis.speak(u);
      return true;
    } catch (e) { return false; }
  }
  if ("speechSynthesis" in window) {
    try { speechSynthesis.getVoices(); } catch (e) {}
  }

  /* ---------------- PIN (শুধু hash জমা থাকে) ---------------- */
  function fallbackHash(text) {
    var h1 = 0x811c9dc5, h2 = 5381;
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = ((h2 * 33) ^ c) >>> 0;
    }
    return "f:" + h1.toString(16) + "-" + h2.toString(16);
  }
  function hashPin(pin) {
    var text = "alhamra-exit-pin:" + pin;
    if (window.crypto && crypto.subtle && crypto.subtle.digest && window.TextEncoder) {
      return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)).then(function (buf) {
        var hex = "";
        new Uint8Array(buf).forEach(function (b) { hex += ("0" + b.toString(16)).slice(-2); });
        return "s:" + hex;
      }).catch(function () { return fallbackHash(text); });
    }
    return Promise.resolve(fallbackHash(text));
  }
  function storedPinHash() {
    try { return localStorage.getItem(PIN_KEY) || ""; } catch (e) { return ""; }
  }
  function hasPin() { return !!storedPinHash(); }
  function setPin(pin) {
    return hashPin(pin).then(function (h) {
      try { localStorage.setItem(PIN_KEY, h); } catch (e) {}
      return true;
    });
  }
  function verifyPin(pin) {
    var stored = storedPinHash();
    if (!stored) return Promise.resolve(false);
    return hashPin(pin).then(function (h) { return h === stored; });
  }
  function guardOn() {
    try { return localStorage.getItem(GUARD_KEY) !== "off"; } catch (e) { return true; }
  }
  function guardActive() { return hasPin() && guardOn(); }

  /* ---------------- ছোট সাহায্যকারী ---------------- */
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  var CSS = [
    ".ahset-overlay{position:fixed;inset:0;background:rgba(6,32,23,.62);z-index:100000;display:flex;align-items:flex-end;justify-content:center;padding:0}",
    ".ahset-overlay.ahset-pin-overlay{align-items:center;padding:16px;box-sizing:border-box}",
    ".ahset-pin-overlay .ahset-box{border-radius:20px;max-height:calc(100dvh - 32px)}",
    "@media(min-width:640px){.ahset-overlay{align-items:center;padding:18px}}",
    ".ahset-box{background:#fffdf6;width:100%;max-width:460px;max-height:92vh;overflow-y:auto;border-radius:20px 20px 0 0;padding:18px 18px 22px;box-sizing:border-box;font-family:'Hind Siliguri',system-ui,sans-serif;color:#1f2b24;border-top:4px solid #c9a227}",
    "@media(min-width:640px){.ahset-box{border-radius:20px}}",
    ".ahset-box h2{margin:0 0 4px;font-size:1.25rem;color:#0f3d2e}",
    ".ahset-box h3{margin:18px 0 8px;font-size:1.02rem;color:#0f3d2e;border-top:1px solid #e5dfca;padding-top:14px}",
    ".ahset-note{font-size:.88rem;color:#5f6b62;margin:0 0 8px;line-height:1.6}",
    ".ahset-warn{background:#fff8e1;border:1.5px solid #e8d9a0;border-radius:12px;padding:10px 12px;font-size:.92rem;font-weight:700;color:#5b4e14;margin:10px 0}",
    ".ahset-row{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0}",
    ".ahset-gender{flex:1;min-height:52px;border:2px solid #cfd8cf;background:#fff;border-radius:14px;font:inherit;font-weight:800;font-size:1rem;cursor:pointer;color:#0f3d2e}",
    ".ahset-gender.on{background:#0f3d2e;color:#fff;border-color:#0f3d2e}",
    ".ahset-slider{margin:12px 0}",
    ".ahset-slider label{display:flex;justify-content:space-between;font-weight:700;font-size:.95rem;color:#0f3d2e}",
    ".ahset-slider input[type=range]{width:100%;height:36px;accent-color:#0f3d2e}",
    ".ahset-btn{display:block;width:100%;min-height:52px;border:0;border-radius:14px;font:inherit;font-weight:800;font-size:1rem;cursor:pointer;margin-top:10px}",
    ".ahset-btn.primary{background:#0f3d2e;color:#fff}",
    ".ahset-btn.gold{background:#c9a227;color:#0f3d2e}",
    ".ahset-btn.ghost{background:#fff;border:1.5px solid #cfd8cf;color:#0f3d2e}",
    ".ahset-pin{width:100%;box-sizing:border-box;padding:14px;border:2px solid #d6d1bd;border-radius:14px;font:inherit;font-size:1.6rem;letter-spacing:.6em;text-align:center}",
    ".ahset-msg{min-height:1.4em;font-weight:700;font-size:.92rem;margin:8px 0 0;text-align:center}",
    ".ahset-msg.bad{color:#a12626}.ahset-msg.good{color:#14573a}",
    ".ahset-toggle{display:flex;align-items:center;gap:10px;font-weight:700;margin:10px 0;cursor:pointer}",
    ".ahset-toggle input{width:24px;height:24px;accent-color:#0f3d2e}",
    ".ahset-gear{cursor:pointer}",
    "@keyframes ahset-shake{0%,100%{transform:translateX(0)}25%{transform:translateX(-7px)}75%{transform:translateX(7px)}}",
    ".ahset-shake{animation:ahset-shake .25s ease 2}"
  ].join("\n");
  function injectCss() {
    if (document.getElementById("ahset-css")) return;
    var st = document.createElement("style");
    st.id = "ahset-css";
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  /* ---------------- PIN চাওয়ার বাক্স ---------------- */
  var pinLockUntil = 0, pinFails = 0, pinOpen = false;
  function askPin(title) {
    if (!hasPin()) return Promise.resolve(true); /* PIN বসানো না থাকলে পাহারা নেই */
    if (pinOpen) return Promise.resolve(false);
    pinOpen = true;
    injectCss();
    return new Promise(function (resolve) {
      var overlay = el("div", "ahset-overlay ahset-pin-overlay");
      var box = el("div", "ahset-box");
      box.innerHTML =
        "<h2>🔐 PIN দিন</h2>" +
        '<p class="ahset-note">' + esc(title || "বের হতে হলে গোপন PIN দিতে হবে।") + "</p>" +
        '<input class="ahset-pin" type="password" inputmode="numeric" autocomplete="off" maxlength="4" placeholder="••••" aria-label="PIN">' +
        '<p class="ahset-msg bad" role="alert"></p>' +
        '<button type="button" class="ahset-btn primary">✔ ঠিক আছে</button>' +
        '<button type="button" class="ahset-btn ghost">বাতিল — থাকব</button>';
      overlay.appendChild(box);
      document.body.appendChild(overlay);
      /* কীবোর্ড উঠলেও বাক্স মাঝখানে, PIN-এর ঘর দেখা যাবে */
      var fitPin = function () {
        var vv = window.visualViewport;
        if (!vv) return;
        overlay.style.top = vv.offsetTop + "px";
        overlay.style.height = vv.height + "px";
        overlay.style.bottom = "auto";
      };
      fitPin();
      if (window.visualViewport) {
        visualViewport.addEventListener("resize", fitPin);
        visualViewport.addEventListener("scroll", fitPin);
      }
      var input = box.querySelector(".ahset-pin");
      var msg = box.querySelector(".ahset-msg");
      var okBtn = box.querySelector(".ahset-btn.primary");
      var cancelBtn = box.querySelector(".ahset-btn.ghost");
      setTimeout(function () { try { input.focus(); } catch (e) {} }, 60);

      function done(v) {
        pinOpen = false;
        if (window.visualViewport) {
          visualViewport.removeEventListener("resize", fitPin);
          visualViewport.removeEventListener("scroll", fitPin);
        }
        overlay.remove();
        resolve(v);
      }
      /* বাক্সের বাইরে টাচ করলে PIN বাক্স বন্ধ, স্ক্যানারে ফেরত */
      overlay.addEventListener("click", function (e) { if (e.target === overlay) done(false); });
      function tryPin() {
        var now = Date.now();
        if (now < pinLockUntil) {
          msg.textContent = "অনেকবার ভুল হয়েছে। " + Math.ceil((pinLockUntil - now) / 1000) + " সেকেন্ড পরে আবার চেষ্টা করুন।";
          return;
        }
        var pin = input.value.trim();
        if (!/^\d{4}$/.test(pin)) { msg.textContent = "৪ সংখ্যার PIN দিন।"; return; }
        okBtn.disabled = true;
        verifyPin(pin).then(function (ok) {
          okBtn.disabled = false;
          if (ok) { pinFails = 0; done(true); return; }
          pinFails++;
          input.value = "";
          box.classList.remove("ahset-shake"); void box.offsetWidth; box.classList.add("ahset-shake");
          if (pinFails >= 3) {
            pinLockUntil = Date.now() + 10000;
            pinFails = 0;
            msg.textContent = "৩ বার ভুল হয়েছে। ১০ সেকেন্ড অপেক্ষা করুন।";
          } else {
            msg.textContent = "PIN ভুল হয়েছে। আবার দিন।";
          }
          try { input.focus(); } catch (e) {}
        });
      }
      okBtn.addEventListener("click", tryPin);
      cancelBtn.addEventListener("click", function () { done(false); });
      input.addEventListener("keydown", function (e) { if (e.key === "Enter") tryPin(); });
      input.addEventListener("input", function () {
        input.value = input.value.replace(/\D/g, "").slice(0, 4);
        if (input.value.length === 4) tryPin();
      });
    });
  }

  /* ---------------- ⚙️ সেটিংস বাক্স ---------------- */
  var settingsOpen = false;
  function openSettings() {
    if (settingsOpen) return;
    var proceed = function () { settingsOpen = true; buildSettings(); };
    if (hasPin()) {
      askPin("সেটিংস খুলতে PIN দিন।").then(function (ok) { if (ok) proceed(); });
    } else proceed();
  }
  function buildSettings() {
    injectCss();
    var s = getVoiceSettings();
    var overlay = el("div", "ahset-overlay");
    var box = el("div", "ahset-box");
    var pinSet = hasPin();
    box.innerHTML =
      "<h2>⚙️ সেটিংস</h2>" +
      '<p class="ahset-note">ভয়েস আর বের হওয়ার PIN — এই ডিভাইসে জমা থাকবে।</p>' +
      (pinSet ? "" : '<div class="ahset-warn">⚠️ এখনো PIN বসানো হয়নি — PIN না বসালে বের হওয়ার পাহারা চালু হবে না। নিচে আগে PIN বসান।</div>') +
      "<h3>🔊 ভয়েস কেমন হবে</h3>" +
      '<div class="ahset-row">' +
      '<button type="button" class="ahset-gender" data-gender="female">👩 মেয়ের কণ্ঠ</button>' +
      '<button type="button" class="ahset-gender" data-gender="male">👨 ছেলের কণ্ঠ</button></div>' +
      '<div class="ahset-slider"><label>গলার স্বর <span data-val="pitch"></span></label>' +
      '<input type="range" data-set="pitch" min="0.5" max="1.8" step="0.05"></div>' +
      '<div class="ahset-slider"><label>বলার গতি <span data-val="rate"></span></label>' +
      '<input type="range" data-set="rate" min="0.6" max="1.4" step="0.05"></div>' +
      '<div class="ahset-slider"><label>আওয়াজ <span data-val="volume"></span></label>' +
      '<input type="range" data-set="volume" min="0.2" max="1" step="0.05"></div>' +
      '<p class="ahset-note" data-voice-note></p>' +
      '<button type="button" class="ahset-btn gold" data-act="test">🔊 শুনে দেখুন</button>' +
      '<button type="button" class="ahset-btn primary" data-act="save-voice">💾 ভয়েস সেটিংস জমা করুন</button>' +
      "<h3>📷 স্ক্যানার ক্যামেরা</h3>" +
      '<div class="ahset-row">' +
      '<button type="button" class="ahset-gender" data-camcover="off">📷 ক্যামেরার ছবি দেখাবেন</button>' +
      '<button type="button" class="ahset-gender" data-camcover="on">🪪 কার্ডের ছবি দিয়ে ঢাকবেন</button></div>' +
      '<p class="ahset-note">ঢাকনা চালু থাকলে স্ক্যান চলার সময় চেহারা দেখা যাবে না, কার্ডের নমুনা ছবি দেখা যাবে — কার্ডটা ওই ছবির মতো করে ধরলেই স্ক্যান হবে। সৎ কথা: ক্যামেরা তখনো আসলেই চালু থাকে (স্ক্যানের জন্য), মোবাইলের ক্যামেরা-চিহ্ন/বাতি দেখা যেতে পারে। এটা ক্যামেরা বন্ধ করা নয়, শুধু ছবি ঢাকা।</p>' +
      "<h3>🔐 বের হওয়ার PIN</h3>" +
      '<p class="ahset-note">' + (pinSet
        ? "PIN বসানো আছে। স্ক্যান চললে Back/বন্ধ করতে PIN লাগবে। PIN দেখা যায় না, শুধু বদলানো যায়।"
        : "৪ সংখ্যার গোপন PIN বসান। স্ক্যান চললে বাচ্চারা Back চাপলেও PIN ছাড়া বের হতে পারবে না।") + "</p>" +
      (pinSet ? '<input class="ahset-pin" data-pin="current" type="password" inputmode="numeric" autocomplete="off" maxlength="4" placeholder="পুরোনো PIN" style="font-size:1.1rem;letter-spacing:.3em;margin-bottom:8px">' : "") +
      '<input class="ahset-pin" data-pin="new" type="password" inputmode="numeric" autocomplete="off" maxlength="4" placeholder="' + (pinSet ? "নতুন PIN" : "PIN বসান") + '" style="font-size:1.1rem;letter-spacing:.3em;margin-bottom:8px">' +
      '<input class="ahset-pin" data-pin="confirm" type="password" inputmode="numeric" autocomplete="off" maxlength="4" placeholder="আবার একই PIN" style="font-size:1.1rem;letter-spacing:.3em">' +
      '<button type="button" class="ahset-btn primary" data-act="save-pin">' + (pinSet ? "🔐 PIN বদলান" : "🔐 PIN বসান") + "</button>" +
      '<label class="ahset-toggle"><input type="checkbox" data-act="guard"> বের হওয়ার পাহারা চালু রাখুন</label>' +
      '<p class="ahset-note">পাহারা চালু থাকলে Admin ছেড়ে বাইরে যাওয়া বা ট্যাব বন্ধে ব্রাউজার সতর্ক করবে। Admin-এর ভেতরে পেজ বদলালে PIN লাগবে না।</p>' +
      '<p class="ahset-msg" role="status"></p>' +
      '<button type="button" class="ahset-btn ghost" data-act="close">বন্ধ করুন</button>';
    overlay.appendChild(box);
    document.body.appendChild(overlay);

    var msg = box.querySelector(".ahset-msg");
    function showMsg(text, good) {
      msg.textContent = text;
      msg.className = "ahset-msg " + (good ? "good" : "bad");
    }
    var genderBtns = box.querySelectorAll(".ahset-gender");
    var sliders = {};
    box.querySelectorAll("[data-set]").forEach(function (inp) { sliders[inp.dataset.set] = inp; });
    function paint() {
      genderBtns.forEach(function (b) { b.classList.toggle("on", b.dataset.gender === s.gender); });
      ["pitch", "rate", "volume"].forEach(function (k) {
        sliders[k].value = s[k];
        box.querySelector('[data-val="' + k + '"]').textContent =
          k === "volume" ? Math.round(s[k] * 100) + "%" : Number(s[k]).toFixed(2);
      });
      var list = bnVoices();
      var picked = pickVoice(s.gender, list);
      var note = box.querySelector("[data-voice-note]");
      if (!list.length) note.textContent = "এই ডিভাইসে বাংলা ভয়েস পাওয়া যায়নি — অন্য ভয়েসে বলতে পারে।";
      else if (picked.matched) note.textContent = "এই ডিভাইসে পছন্দের কণ্ঠের বাংলা ভয়েস আছে: " + picked.voice.name;
      else note.textContent = "এই ডিভাইসে একটাই বাংলা ভয়েস আছে (" + picked.voice.name + ") — গলার স্বর বদলে কণ্ঠ মানিয়ে নেওয়া হবে।";
    }
    genderBtns.forEach(function (b) {
      b.addEventListener("click", function () {
        s.gender = b.dataset.gender;
        s.pitch = s.gender === "female" ? 1.1 : 0.85;
        paint();
      });
    });
    ["pitch", "rate", "volume"].forEach(function (k) {
      sliders[k].addEventListener("input", function () { s[k] = parseFloat(sliders[k].value); paint(); });
    });
    if ("speechSynthesis" in window) {
      try { speechSynthesis.addEventListener("voiceschanged", paint); } catch (e) {}
    }
    paint();

    box.querySelector('[data-act="test"]').addEventListener("click", function () {
      saveVoiceSettings(s);
      if (!speak("আসসালামু আলাইকুম। আপনার হাজিরা সম্পূর্ণ হয়েছে।", s)) {
        showMsg("এই ডিভাইসে ভয়েস বলা যাচ্ছে না।", false);
      }
    });
    box.querySelector('[data-act="save-voice"]').addEventListener("click", function () {
      s = saveVoiceSettings(s);
      paint();
      showMsg("✅ ভয়েস সেটিংস জমা হয়েছে। স্ক্যানার এখন এই কণ্ঠেই বলবে।", true);
    });
    box.querySelector('[data-act="save-pin"]').addEventListener("click", function () {
      var cur = box.querySelector('[data-pin="current"]');
      var nw = box.querySelector('[data-pin="new"]').value.trim();
      var cf = box.querySelector('[data-pin="confirm"]').value.trim();
      if (!/^\d{4}$/.test(nw)) { showMsg("PIN হতে হবে ঠিক ৪ সংখ্যার।", false); return; }
      if (nw !== cf) { showMsg("দুই জায়গায় একই PIN দিন।", false); return; }
      var doSet = function () {
        setPin(nw).then(function () {
          try { localStorage.setItem(GUARD_KEY, "on"); } catch (e) {}
          armTrap();
          showMsg("✅ PIN বসানো হয়েছে। এখন থেকে স্ক্যান চললে Back/বন্ধ করতে PIN লাগবে। PINটা মনে রাখুন, কোথাও লেখা থাকবে না।", true);
          setTimeout(close, 1600);
        });
      };
      if (hasPin()) {
        verifyPin(cur ? cur.value.trim() : "").then(function (ok) {
          if (!ok) { showMsg("পুরোনো PIN ভুল হয়েছে।", false); return; }
          doSet();
        });
      } else doSet();
    });
    var camBtns = box.querySelectorAll("[data-camcover]");
    function paintCam() {
      var on = getCameraCover();
      camBtns.forEach(function (b) { b.classList.toggle("on", (b.dataset.camcover === "on") === on); });
    }
    camBtns.forEach(function (b) {
      b.addEventListener("click", function () {
        var on = b.dataset.camcover === "on";
        saveCameraCover(on);
        paintCam();
        showMsg(on ? "✅ ঢাকনা চালু হয়েছে। স্ক্যান চললে চেহারা দেখা যাবে না, কার্ডের নমুনা দেখা যাবে।" : "✅ ক্যামেরার ছবি দেখানো চালু হয়েছে।", true);
      });
    });
    paintCam();
    var guardChk = box.querySelector('[data-act="guard"]');
    guardChk.checked = guardOn();
    guardChk.addEventListener("change", function () {
      if (!guardChk.checked && hasPin()) {
        askPin("পাহারা বন্ধ করতে PIN দিন।").then(function (ok) {
          if (!ok) { guardChk.checked = true; return; }
          try { localStorage.setItem(GUARD_KEY, "off"); } catch (e) {}
          showMsg("পাহারা বন্ধ করা হয়েছে।", true);
        });
      } else {
        try { localStorage.setItem(GUARD_KEY, guardChk.checked ? "on" : "off"); } catch (e) {}
        if (guardChk.checked) armTrap();
        showMsg(guardChk.checked ? "পাহারা চালু হয়েছে।" : "পাহারা বন্ধ করা হয়েছে।", true);
      }
    });
    function close() {
      settingsOpen = false;
      overlay.remove();
    }
    box.querySelector('[data-act="close"]').addEventListener("click", close);
    overlay.addEventListener("click", function (e) { if (e.target === overlay) close(); });
  }

  /* ---------------- ⚙️ সেটিংস শুধু ☰ মেনুতে ----------------
     Mubarak-এর নির্দেশ (2027-01-02): কোনো পেজের হেডারে/ভাসমান
     ⚙️ আইকন থাকবে না। সেটিংস শুধু index-এর ☰ মেনুর ভেতরে।
     অন্য পেজে এই script শুধু PIN/ভয়েস পাহারার জন্য অদৃশ্য থাকে। */
  function addGear() {
    if (document.querySelector(".ahset-gear")) return;
    var menu = document.querySelector(".admin-quick-menu");
    if (!menu) return;
    var b = el("button", "control-menu-link ahset-gear", "⚙️ সেটিংস");
    b.type = "button";
    b.addEventListener("click", openSettings);
    menu.insertBefore(b, menu.firstChild);
  }

  /* ---------------- বের হওয়ার পাহারা ---------------- */
  var scanningGuard = false;
  var onExitApproved = null;
  var allowUnload = false;
  var allowBackOnce = false;
  var trapArmed = false;

  function isIndexPage() {
    var p = location.pathname;
    return /\/index\.html$/.test(p) || /\/$/.test(p);
  }
  function trapNeeded() {
    return guardActive() && (scanningGuard || isIndexPage());
  }
  function armTrap() {
    if (!trapNeeded() || trapArmed) return;
    try {
      history.pushState({ alhamraGuard: 1 }, "", location.href);
      trapArmed = true;
    } catch (e) {}
  }
  function setScanning(on, exitCallback) {
    scanningGuard = !!on;
    if (exitCallback) onExitApproved = exitCallback;
    if (scanningGuard) armTrap();
  }

  window.addEventListener("popstate", function () {
    if (allowBackOnce) { allowBackOnce = false; return; }
    if (!trapNeeded()) return;
    /* Back আটকানো হলো — আমরা এখনো এই পেজেই আছি, PIN চাওয়া হবে */
    trapArmed = false;
    askPin(scanningGuard
      ? "স্ক্যানার চলছে। বের হতে হলে PIN দিন।"
      : "Admin থেকে বের হতে হলে PIN দিন।").then(function (ok) {
      if (ok) {
        allowBackOnce = true;
        allowUnload = true;
        if (scanningGuard && onExitApproved) { try { onExitApproved(); } catch (e) {} }
        scanningGuard = false;
        history.back();
      } else {
        armTrap(); /* থাকল — আবার পাহারা বসানো হলো */
      }
    });
  });

  function isInternalUrl(url) {
    try {
      var u = new URL(url, location.href);
      if (u.origin !== location.origin) return false;
      var dir = location.pathname.replace(/[^/]*$/, "");
      return u.pathname.indexOf(dir) === 0;
    } catch (e) { return false; }
  }
  document.addEventListener("click", function (e) {
    var t = e.target;
    if (t.closest && t.closest("#admin-logout-button")) { allowUnload = true; return; }
    var a = t.closest ? t.closest("a[href]") : null;
    if (!a) return;
    var href = a.getAttribute("href") || "";
    if (!href || href.charAt(0) === "#" || /^(javascript:|tel:|mailto:)/i.test(href)) return;
    if (!isInternalUrl(href)) return; /* বাইরের লিংক — beforeunload সতর্ক করবে */
    if (scanningGuard && guardActive()) {
      e.preventDefault();
      askPin("স্ক্যানার চলছে। বের হতে হলে PIN দিন।").then(function (ok) {
        if (!ok) return;
        if (onExitApproved) { try { onExitApproved(); } catch (err) {} }
        scanningGuard = false;
        allowUnload = true;
        try { sessionStorage.setItem(INTERNAL_KEY, String(Date.now())); } catch (err) {}
        location.href = a.href;
      });
      return;
    }
    /* Admin-এর ভেতরের পেজ — PIN ছাড়াই যাওয়া যাবে */
    allowUnload = true;
    try { sessionStorage.setItem(INTERNAL_KEY, String(Date.now())); } catch (err) {}
    setTimeout(function () { allowUnload = false; }, 4000);
  }, true);

  window.addEventListener("beforeunload", function (e) {
    if (!guardActive() || allowUnload) return;
    e.preventDefault();
    e.returnValue = "";
  });

  function init() {
    injectCss();
    addGear();
    /* ভেতরের পেজ থেকে ফিরে এলে PIN চাওয়া হবে না, শুধু পাহারা আবার বসবে */
    var internal = false;
    try {
      var ts = parseInt(sessionStorage.getItem(INTERNAL_KEY) || "0", 10);
      internal = ts && (Date.now() - ts < 30 * 60 * 1000);
      sessionStorage.removeItem(INTERNAL_KEY);
    } catch (e) {}
    if (isIndexPage()) armTrap();
    return internal;
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
  window.addEventListener("pageshow", function (e) {
    if (e.persisted && isIndexPage()) { trapArmed = false; armTrap(); }
  });

  window.AdminSettings = {
    open: openSettings,
    speak: speak,
    getVoiceSettings: getVoiceSettings,
    getCameraCover: getCameraCover,
    saveCameraCover: saveCameraCover,
    saveVoiceSettings: saveVoiceSettings,
    pickVoice: pickVoice,
    voiceGender: voiceGender,
    effectivePitch: effectivePitch,
    hasPin: hasPin,
    setPin: setPin,
    verifyPin: verifyPin,
    askPin: askPin,
    guardActive: guardActive,
    setScanning: setScanning,
    isInternalUrl: isInternalUrl,
    _test: { hashPin: hashPin, fallbackHash: fallbackHash, trapNeeded: trapNeeded }
  };
})();
