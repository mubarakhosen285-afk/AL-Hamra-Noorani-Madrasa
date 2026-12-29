/* =====================================================================
   আল হামরা অ্যাডমিন — PWA সহায়ক স্ক্রিপ্ট
   কাজ: Service Worker চালু, ইনস্টল বার, অফলাইন বার্তা, আপডেট বার্তা,
        মোবাইলের জন্য ছোট স্টাইল উন্নতি এবং লগআউটের পর ব্যক্তিগত তথ্য পরিষ্কার।
   Firebase config, লগইন বা Database কোডে এই ফাইল হাত দেয় না।
   ===================================================================== */
(function () {
  'use strict';

  var scriptSrc = (document.currentScript && document.currentScript.src) || location.href;
  function safeGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function safeSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

  var isStandalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
    window.navigator.standalone === true;

  /* ---------- স্টাইল ---------- */
  var css = [
    'html{-webkit-text-size-adjust:100%;text-size-adjust:100%}',
    'body{-webkit-tap-highlight-color:rgba(27,94,66,.15)}',
    /* মোবাইলে: iPhone-এ ইনপুটে ক্লিক করলে অযথা জুম হওয়া বন্ধ, বাটন চাপতে সহজ */
    '@media (max-width:600px){',
    'input:not([type=checkbox]):not([type=radio]),select,textarea{font-size:16px}',
    'button{min-height:38px;touch-action:manipulation}',
    '}',
    '@keyframes pwaBarIn{from{transform:translateY(24px);opacity:0}to{transform:translateY(0);opacity:1}}',
    '.pwaBar{position:fixed;left:12px;right:12px;bottom:max(64px,env(safe-area-inset-bottom));z-index:2147483000;',
    'max-width:460px;margin:0 auto;background:linear-gradient(135deg,#0f3d2e,#1b6848);color:#fff;border:1.5px solid #c9a227;border-radius:18px;',
    'padding:12px 14px;box-shadow:0 14px 34px rgba(15,61,46,.4);font-family:"Hind Siliguri",system-ui,sans-serif;',
    'font-size:.95rem;line-height:1.45;display:flex;align-items:center;gap:8px;flex-wrap:nowrap;animation:pwaBarIn .35s ease}',
    '.pwaBar .pwaTxt{flex:1 1 auto;min-width:0;font-weight:600}',
    '.pwaBar button{font:inherit;font-weight:600;border:0;border-radius:999px;padding:9px 15px;min-height:42px;cursor:pointer;white-space:nowrap;flex:0 0 auto;font-weight:700}',
    '.pwaBar .pwaGo{background:linear-gradient(145deg,#f0d878,#c9a227);color:#0f3d2e;box-shadow:0 3px 10px rgba(201,162,39,.5)}',
    '.pwaBar .pwaNo{background:rgba(255,255,255,.12);color:#e7efe8;padding:9px 13px}',
    /* ছোট ভাসমান বার্তা — পেইজের একদম উপরে, ডান পাশে ✕ বাটনসহ */
    '.pwaStatus{position:fixed;left:50%;transform:translateX(-50%);top:calc(8px + env(safe-area-inset-top));',
    'z-index:2147483001;text-align:center;padding:7px 8px 7px 14px;border-radius:999px;max-width:94vw;',
    'font-family:"Hind Siliguri",system-ui,sans-serif;font-size:.8rem;font-weight:600;display:none;',
    'box-shadow:0 6px 18px rgba(0,0,0,.25);white-space:nowrap}',
    '.pwaStatus .pwaTxt{display:inline-block;vertical-align:middle;max-width:78vw;overflow:hidden;text-overflow:ellipsis}',
    '.pwaStatus .pwaClose{display:inline-flex;align-items:center;justify-content:center;vertical-align:middle;',
    'width:26px;height:26px;margin-left:8px;border:0;border-radius:50%;background:rgba(255,255,255,.22);color:#fff;',
    'font-size:.85rem;line-height:1;cursor:pointer;flex:0 0 auto}',
    '.pwaStatus.off{background:rgba(122,58,38,.95);color:#fff}',
    '.pwaStatus.on{background:rgba(20,95,60,.95);color:#fff}',
    /* ইন্টারনেট-দরকারি জায়গার নিজস্ব ছোট নোট (শুধু অফলাইনে দেখায়) */
    '.netHint{display:none;margin-top:6px;font-size:.78rem;color:#92580a;background:#fdf3e3;border:1px solid #ecd9ae;border-radius:8px;padding:5px 9px;line-height:1.45}',
    'html.net-offline .netHint{display:block}'
  ].join('');
  var st = document.createElement('style');
  st.setAttribute('data-pwa', '1');
  st.textContent = css;
  document.head.appendChild(st);

  function showBar(id, text, goLabel, onGo, noLabel, onNo) {
    var old = document.getElementById(id);
    if (old) old.remove();
    var bar = document.createElement('div');
    bar.className = 'pwaBar'; bar.id = id; bar.setAttribute('role', 'status');
    var t = document.createElement('div'); t.className = 'pwaTxt'; t.textContent = text; bar.appendChild(t);
    if (goLabel) {
      var go = document.createElement('button'); go.type = 'button'; go.className = 'pwaGo'; go.textContent = goLabel;
      go.addEventListener('click', function () { onGo && onGo(bar); }); bar.appendChild(go);
    }
    if (noLabel) {
      var no = document.createElement('button'); no.type = 'button'; no.className = 'pwaNo'; no.textContent = noLabel;
      no.addEventListener('click', function () { bar.remove(); onNo && onNo(); }); bar.appendChild(no);
    }
    document.body.appendChild(bar);
    return bar;
  }

  /* ---------- অফলাইন / অনলাইন ---------- */
  var statusEl = null, statusTimer = null, statusTxt = null;
  function hideStatus() {
    clearTimeout(statusTimer);
    if (statusEl) statusEl.style.display = 'none';
  }
  function showStatus(kind, text, autoHideMs) {
    if (!statusEl) {
      statusEl = document.createElement('div');
      statusEl.className = 'pwaStatus'; statusEl.setAttribute('role', 'status');
      statusTxt = document.createElement('span'); statusTxt.className = 'pwaTxt';
      var closeBtn = document.createElement('button');
      closeBtn.type = 'button'; closeBtn.className = 'pwaClose'; closeBtn.textContent = '✕';
      closeBtn.setAttribute('aria-label', 'বন্ধ করুন');
      closeBtn.addEventListener('click', function (e) { e.stopPropagation(); hideStatus(); });
      statusEl.appendChild(statusTxt);
      statusEl.appendChild(closeBtn);
      document.body.appendChild(statusEl);
    }
    clearTimeout(statusTimer);
    statusEl.className = 'pwaStatus ' + kind;
    statusTxt.textContent = text;
    statusEl.style.display = 'block';
    if (autoHideMs) statusTimer = setTimeout(hideStatus, autoHideMs);
  }
  function setNetClass(off) {
    try { document.documentElement.classList.toggle('net-offline', !!off); } catch (e) {}
  }
  window.addEventListener('offline', function () {
    setNetClass(true);
    showStatus('off', '📶 অফলাইন — হাজিরা, ভর্তি ও বেতন চলবে; নেট-লাগা কাজ নেট এলেই হবে');
  });
  window.addEventListener('online', function () {
    setNetClass(false);
    showStatus('on', '✅ ইন্টারনেট ফিরেছে — Pending Sync হচ্ছে', 2500);
  });
  if (navigator.onLine === false) { setNetClass(true); window.dispatchEvent(new Event('offline')); }

  /* যেসব বাটন/জায়গায় ইন্টারনেট লাগে (data-net-hint) — সেখানে ছোট নোট,
     অফলাইনে দেখাবে, অনলাইনে লুকানো থাকবে। বাকি পেইজে কোনো বার্তা আসবে না। */
  function applyNetHints() {
    var nodes = document.querySelectorAll('[data-net-hint]');
    Array.prototype.forEach.call(nodes, function (el) {
      if (el.getAttribute('data-net-hint-done')) return;
      el.setAttribute('data-net-hint-done', '1');
      var hint = document.createElement('div');
      hint.className = 'netHint';
      hint.textContent = el.getAttribute('data-net-hint');
      if (el.nextSibling) el.parentNode.insertBefore(hint, el.nextSibling);
      else el.parentNode.appendChild(hint);
    });
  }
  if (document.body) applyNetHints();
  document.addEventListener('DOMContentLoaded', applyNetHints);
  window.AlhamraNet = {
    isOnline: function () { return navigator.onLine !== false; },
    refreshHints: applyNetHints
  };

  /* ---------- ইনস্টল ---------- */
  var deferredPrompt = null, DISMISS_KEY = 'alhamra_admin_install_dismissed_at';
  function recentlyDismissed() {
    var t = parseInt(safeGet(DISMISS_KEY) || '0', 10);
    return t && (Date.now() - t) < 7 * 24 * 3600 * 1000;
  }
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault(); deferredPrompt = e;
    if (isStandalone || recentlyDismissed()) return;
    showBar('pwaInstallBar', '📲 "আল হামরা অ্যাডমিন" অ্যাপটি মোবাইলে ইনস্টল করুন', 'ইনস্টল করুন', function (bar) {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      deferredPrompt.userChoice.then(function () { deferredPrompt = null; bar.remove(); });
    }, 'পরে', function () { safeSet(DISMISS_KEY, String(Date.now())); });
  });
  window.addEventListener('appinstalled', function () {
    deferredPrompt = null; var b = document.getElementById('pwaInstallBar'); if (b) b.remove();
  });

  var isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent || '');
  if (isIOS && !isStandalone && !recentlyDismissed()) {
    window.addEventListener('load', function () {
      showBar('pwaIosBar', 'ইনস্টল করতে Safari-র শেয়ার বাটন চাপুন, তারপর "Add to Home Screen" বেছে নিন।', null, null, 'ঠিক আছে',
        function () { safeSet(DISMISS_KEY, String(Date.now())); });
    });
  }

  /* ---------- Service Worker ---------- */
  var canSW = 'serviceWorker' in navigator &&
    (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1');
  if (canSW) {
    var reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (reloading) return; reloading = true; location.reload();
    });
    window.addEventListener('load', function () {
      navigator.serviceWorker.register(new URL('service-worker.js', scriptSrc).href).then(function (reg) {
        function promptUpdate(worker) {
          showBar('pwaUpdateBar', '🔄 অ্যাপের নতুন সংস্করণ এসেছে।', 'আপডেট করুন', function () {
            worker.postMessage({ type: 'SKIP_WAITING' });
          }, 'পরে');
        }
        if (reg.waiting && navigator.serviceWorker.controller) promptUpdate(reg.waiting);
        reg.addEventListener('updatefound', function () {
          var w = reg.installing; if (!w) return;
          w.addEventListener('statechange', function () {
            if (w.state === 'installed' && navigator.serviceWorker.controller) promptUpdate(w);
          });
        });
        setInterval(function () { reg.update().catch(function () {}); }, 60 * 60 * 1000);
        try {
          if (reg.sync && reg.sync.register) reg.sync.register('alhamra-sync').catch(function () {});
        } catch (e) {}
      }).catch(function (err) { console.warn('Service Worker চালু হয়নি:', err); });
    });
  }

  /* ---------- লগআউটের পর ব্যক্তিগত তথ্য পরিষ্কার ----------
     অ্যাডমিন কোড শিক্ষার্থী/বেতন তথ্যের একটি কপি এই ডিভাইসের localStorage-এ
     (student: / fee: / settle: নামে) রাখতে পারে। লগআউট হলে সেগুলো মুছে পেজ রিলোড হয়,
     যাতে পরবর্তী ব্যবহারকারী কিছু দেখতে না পান। */
  var PRIVATE_PREFIXES = ['student:', 'fee:', 'settle:'];
  function purgePrivateData() {
    [window.localStorage, window.sessionStorage].forEach(function (store) {
      try {
        /* আগে সব কী জমা করি, তারপর মুছি (মুছতে মুছতে গুনলে কিছু কী বাদ পড়তে পারে) */
        var doomed = [];
        for (var i = 0; i < store.length; i++) {
          var k = store.key(i);
          if (k && PRIVATE_PREFIXES.some(function (p) { return k.indexOf(p) === 0; })) doomed.push(k);
        }
        doomed.forEach(function (k) { store.removeItem(k); });
      } catch (e) {}
    });
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.controller) {
        navigator.serviceWorker.controller.postMessage({ type: 'CLEAR_ADMIN_CACHES' });
      }
    } catch (e) {}
  }
  function watchLogout() {
    var body = document.body;
    var wasUnlocked = !body.classList.contains('auth-locked');
    new MutationObserver(function () {
      var locked = body.classList.contains('auth-locked');
      if (!locked) { wasUnlocked = true; return; }
      if (wasUnlocked) {
        wasUnlocked = false;
        purgePrivateData();
        setTimeout(function () { location.reload(); }, 400);
      }
    }).observe(body, { attributes: true, attributeFilter: ['class'] });
  }
  if (document.body) watchLogout(); else document.addEventListener('DOMContentLoaded', watchLogout);
})();
