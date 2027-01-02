/* =====================================================================
   আল হামরা অ্যাডমিন প্যানেল — Service Worker (কঠোর নিরাপদ সংস্করণ)

   নিরাপত্তার নিয়ম:
   - অ্যাডমিন পেজের খোলস (index.html) ও হাজিরার ফাইলগুলো ক্যাশ হয়, যাতে
     লগইন করা অ্যাডমিন ইন্টারনেট ছাড়াও প্যানেল খুলতে পারেন (v1.4.2 থেকে)।
     তবে লগইন ছাড়া কিছু দেখা যায় না: লগআউট থাকলে login-screen ছাড়া
     সবকিছু লুকানো থাকে, আর আসল তথ্য আসে Firebase/IndexedDB থেকে —
     Service Worker কোনো Firebase উত্তর ক্যাশ করে না।
   - (v1.9.4) লগআউটে অ্যাপের খোলস ক্যাশ আর মোছা হয় না — খোলসে কোনো গোপন তথ্য নেই
     (শুধু HTML/JS; তথ্য থাকে লগইনের পরে Firebase/IndexedDB-তে)। আগে লগআউটে ক্যাশ খালি হয়ে
     যেত আর কখনো ভরত না, ফলে অফলাইনে শুধু "Offline" লেখা আসত।
   - শুধু একটি নির্দিষ্ট তালিকার স্ট্যাটিক ফাইল (লোগো, আইকন, CSS) ক্যাশ হয়।
   - Firebase Database / Auth / লগইন / SMS API — কোনো অনুরোধ এই ফাইল স্পর্শ করে না।
   - ক্যাশের নাম "alhamra-admin-" দিয়ে শুরু; পাবলিক সাইটের ক্যাশ ("alhamra-shell-",
     "alhamra-runtime-") থেকে সম্পূর্ণ আলাদা, তাই একে অপরের ক্যাশ মোছে না।
   - Scope শুধু এই ফোল্ডার, পাবলিক সাইটের Service Worker-এর সাথে সংঘর্ষ নেই।
   ===================================================================== */
const VERSION = 'v1.12.57'; // v1.12.57: ভর্তি ফি হিসাব ২০২৭ পেজ (শুধু Admin) // v1.12.56: audit fix — হাজিরা Sync/স্ক্যান queue, QR এক কার্ড, প্রকাশ সততা, Practice/Diary guard // v1.12.55: স্ক্যান চললে শুধু ক্যামেরা+নাম, scroll বন্ধ, PIN বাক্স মাঝখানে ও বাইরে টাচে বন্ধ // v1.12.54: ⚙️ সেটিংস (ভয়েস মেয়ে/ছেলে) + PIN বের-হওয়া পাহারা // v1.12.53: QR পেজ সংক্ষিপ্ত, সামনে/পিছনে ক্যামেরা ঘুরানো // v1.12.52: মেনু scroll, QR বাটন উপরে, ছুটি মোবাইল/PC একই, ক্যামেরা Allow নির্দেশনা // v1.12.51: QR স্ক্যানারে বাংলা ভয়েস ঘোষণা (সফল/আগেই দেওয়া/ভুল কার্ড) // v1.12.50: QR কার্ডের প্রিমিয়াম সবুজ-সোনালি নকশা // v1.12.49: QR হাজিরা (কার্ড + স্ক্যানার, অফলাইন) // v1.12.48: বিশেষ শুভেচ্ছা কার্ড ভাঁজ করা (বাকিগুলোর মতো, ক্লিকে খোলে) // v1.12.47: শুভেচ্ছা কত সেকেন্ড চলবে সেটিং (৩–৬০, ডিফল্ট ১২) // v1.12.46: বিশেষ শুভেচ্ছা (বিশেষ বার্তা পেজ + নিয়ন্ত্রণ কেন্দ্র কার্ড) // v1.12.45: ছুটির পাবলিক অবস্থা Firebase থেকে (মোবাইল/PC একই) // v1.12.44: হাজিরা রিপোর্ট+ছুটি মোবাইল/PC একই (Firebase থেকে নতুন তথ্য, পেজ/JS নেটওয়ার্ক-আগে) // v1.12.43: সিস্টেম টেস্ট পেজ (এক ক্লিকে সব যাচাই) // v1.12.42: নিরাপত্তা ঠিক (r.id, XSS যাচাই) // v1.12.41: বইয়ের প্রশ্ন নিজে নিজে বসে ও চালু হয় // v1.12.40: বইয়ের ৩০ প্রশ্ন এক চাপে বসানো // v1.12.39: ভর্তি আবেদন বাটন উপরের সারিতে, মোবাইল ট্যাব ফিট // v1.12.38: স্মরণিকা শুধু হোম পেজে, বেতন খাতা/শিক্ষার্থী তালিকা থেকে সরানো // v1.12.37: অনলাইন অনুশীলনী পরীক্ষা — প্রশ্ন ও ফল // v1.12.34: স্মরণিকা বেতন খাতার নিচে, গুরুত্ব অনুযায়ী সাজানো, আরও বার্তা + ব্যাকআপ ডাউনলোড // v1.12.20: অভিভাবক সুবিধা ধাপ ১ — কাউন্টডাউন, সেরা ছাত্র, WhatsApp মনে করিয়ে দেওয়া (প্রথমে লুকানো) // v1.12.19: আলাদা বিশেষ বার্তা পেজ // v1.12.18: বিশেষ বার্তার ঘর শুধু পেজ/শ্রেণির কার্ডে // v1.12.17: নিয়ন্ত্রণ কেন্দ্রে বিশেষ বার্তা // v1.12.16: প্রিভিউতে শুধু বর্তমান বিষয়
// আগের সংস্করণ: v1.12.14 // v1.12.14: শ্রেণি+পরীক্ষা অনুযায়ী আলাদা প্রকাশ
// আগের সংস্করণ: v1.12.13 // v1.12.13: প্রশ্ন টেবিল আকারে ও যোগফল যাচাই
// আগের সংস্করণ: v1.12.12 // v1.12.12: প্রকাশ চেকবক্স উপরে, পরীক্ষার নাম ঠিক
// আগের সংস্করণ: v1.12.11 // v1.12.11: সিলেবাস লেখায় নতুন ঘর
// আগের সংস্করণ: v1.12.10 // v1.12.10: সিলেবাস কার্ডের ভেতরে লেখার বাটন
// আগের সংস্করণ: v1.12.9 // v1.12.9: নিয়ন্ত্রণ কেন্দ্রে সিলেবাস লেখার লিংক
// আগের সংস্করণ: v1.12.8 // v1.12.8: একবারে একটি কার্ড খোলা ও সুন্দর তীর বাটন
// আগের সংস্করণ: v1.12.7 // v1.12.7: নিয়ন্ত্রণ কেন্দ্রের কার্ড ভাঁজ করা যায়
// আগের সংস্করণ: v1.12.6 // v1.12.6: সিলেবাস লেখার পেজ
// আগের সংস্করণ: v1.12.5 // v1.12.5: Control Center ধাপ ২গ + কার্যকলাপ/ব্লক
// আগের সংস্করণ: v1.12.4 // v1.12.4: Control Center ধাপ ২খ + মেনু বাটনের ডিজাইন মিল
// আগের সংস্করণ: v1.12.3 // v1.12.3: Control Center ধাপ ২ক
// আগের সংস্করণ: v1.12.2 // v1.12.2: Control Center ধাপ ১খ (হোম পেজের অংশ)
// আগের সংস্করণ: v1.12.1 // v1.12.1: Control Center ধাপ ১ক (শ্রেণির কার্ড/পেজ নিয়ন্ত্রণ)
// আগের সংস্করণ: v1.12.0 // v1.12.0: ভর্তি আবেদন ট্যাব (অনলাইন ভর্তি ফরমের আবেদন); v1.11.1: অনলাইন পেমেন্ট 'মুছুন' বাটনের "f is not defined" বাগ ঠিক // v1.11.0: বেতন খাতা একই পেজে (reload নেই) + খাতা parallel load ও local-first + পেজ navigation cache-first (background-এ নতুন কপি) // v1.10.1: টাকার ঘরে numeric ও মোবাইলের ঘরে tel keyboard (inputmode), বেতন খাতায় ভুল শ্রেণিতে সতর্কবার্তা, খালি script.js বাদ // v1.10.0: প্রতিটি শ্রেণির বেতন খাতা আলাদা পেজে (fee-ledger.html), লগআউট ৩-দাগ মেনুতে, প্রফেশনাল ফুটার, শ্রেণিভিত্তিক ছুটি; v1.9.4: অফলাইনে "Offline" সাদা পাতা ঠিক — লগআউটে শেল ক্যাশ আর মোছা হয় না, প্রতিবার অনলাইনে খুললে index.html ক্যাশে নতুন করে জমা হয়, Firebase SDK ইনস্টলের সময়ই ক্যাশ হয়; v1.9.3: v1.8.1: ফলাফল সেভে মার্ক ফাঁকা + ফলাফল টেবিল sticky হেডার; v1.8.0: মূল JS আলাদা ফাইলে (admin-main.js/admin-firebase.js) — পাতায় কোড ভেসে ওঠা অসম্ভব; v1.7.3: পুরনো ক্যাশ জোর করে মোছা (skipWaiting + navigation no-store) — আগের পাতা ক্যাশে আটকে থাকা ঠিক করা; v1.7.1: অ্যাডমিন পেজে কোড ভেসে ওঠা ঠিক করা (PDF প্রিন্ট script স্ট্রিং); v1.7.0: মোবাইল/কম্পিউটার হাজিরা সিঙ্ক ও লাইভ লক, অফলাইন ভর্তি Pending+অটো সিঙ্ক, সবার ফলাফল A4 মেরিট PDF; v1.6.0: ডিজাইন — পাবলিক প্যানেলের সাথে মিলিয়ে অ্যাডমিন ডিজাইন (design-only); v1.5.0: হাজিরা মোবাইল ডিজাইন, সবাই উপস্থিত চেকবক্স, মুছুন, A4 মাসিক PDF
const STATIC_CACHE = 'alhamra-admin-static-' + VERSION;
const RUNTIME_CACHE = 'alhamra-admin-runtime-' + VERSION;

const STATIC_FILES = [
  'index.html',
  'fee-ledger.html',
  'student-history.html',
  'admin-main.js',
  'admin-firebase.js',
  'offline.html',
  'style.css',
  'design-upgrade.css',
  'madrasa.jpeg',
  'manifest.json',
  'pwa-admin.js',
  'admin-settings.js',
  'exam-routine-admin.js',
  'attendance-db.js',
  'attendance.js',
  'ai-history.html',
  'ai-teach.html',
  'control-center.html',
  'syllabus-admin.html',
  'notice-admin.html',
  'best-student-admin.html',
  'diary-admin.html',
  'leave-admin.html',
  'message-center.html',
  'practice-admin.html',
  'system-test.html',
  'site-content.html',
  'qr-attendance.html',
  'qr-cards.html',
  'admission-fee-2027.html',
  'qr-lib.js',
  'qr-encode-lib.js',
  'jsqr-lib.js',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-192.png',
  'icons/maskable-512.png',
  'icons/apple-touch-icon.png',
  'icons/favicon-32.png'
];
const STATIC_PATHS = STATIC_FILES.map(function (f) {
  return new URL(f, self.location.href).pathname;
});

function isCacheableCrossOrigin(url) {
  if (url.hostname === 'fonts.googleapis.com') return true;
  if (url.hostname === 'fonts.gstatic.com') return true;
  if (url.hostname === 'www.gstatic.com' && url.pathname.indexOf('/firebasejs/') === 0) return true;
  return false;
}


/* Firebase SDK (মডিউল) — অফলাইনে admin-firebase.js চালু হতে এগুলো ক্যাশে থাকা চাই।
   ইনস্টলের সময় প্রধান ৩টি ফাইল ও তাদের ভেতরের import করা ফাইলগুলো নিজে থেকে খুঁজে ক্যাশ করা হয়। */
const FIREBASE_BASE = 'https://www.gstatic.com/firebasejs/12.17.1/';
const FIREBASE_ENTRIES = ['firebase-app.js', 'firebase-auth.js', 'firebase-database.js'];

function precacheModule(cache, url, seen) {
  if (seen[url]) return Promise.resolve();
  seen[url] = 1;
  return fetch(url, { mode: 'cors' }).then(function (res) {
    if (!res || !res.ok) return;
    return cache.put(url, res.clone()).then(function () { return res.text(); }).then(function (text) {
      var re = /(?:from|import)\s*["']([^"']+)["']/g, m, kids = [];
      while ((m = re.exec(text))) {
        var spec = m[1];
        if (spec.charAt(0) === '.' || spec.charAt(0) === '/') {
          try { kids.push(new URL(spec, url).href); } catch (e) {}
        }
      }
      return Promise.all(kids.map(function (k) { return precacheModule(cache, k, seen); }));
    });
  }).catch(function () {});
}

function precacheFirebase() {
  return caches.open(RUNTIME_CACHE).then(function (cache) {
    var seen = {};
    return Promise.all(FIREBASE_ENTRIES.map(function (f) { return precacheModule(cache, FIREBASE_BASE + f, seen); }));
  });
}

/* খোলস (index.html) ক্যাশে রাখা — অনলাইনে প্রতিবার পাতা খুললে নতুন কপি জমা হয় */
function rememberShell(url, res) {
  try {
    if (!res || !res.ok || res.type !== 'basic') return;
    var u = new URL(url);
    var key = u.origin + u.pathname;
    var isRoot = u.pathname.endsWith('/');
    caches.open(STATIC_CACHE).then(function (cache) {
      cache.put(isRoot ? new Request(new URL('index.html', u.origin + u.pathname).href) : new Request(key), res.clone());
    }).catch(function () {});
  } catch (e) {}
}

const OFFLINE_FALLBACK_HTML = '<!DOCTYPE html><html lang="bn"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>ইন্টারনেট নেই</title></head><body style="font-family:system-ui,sans-serif;background:#0f3d2e;color:#fff;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:20px;text-align:center">' +
  '<div><h2>📡 ইন্টারনেট সংযোগ নেই</h2><p>অ্যাপটি একবার ইন্টারনেট চালু অবস্থায় খুলুন, তারপর থেকে অফলাইনেও খুলবে।</p>' +
  '<button onclick="location.reload()" style="padding:12px 20px;border:0;border-radius:10px;font-size:1rem">🔄 আবার চেষ্টা করুন</button></div></body></html>';

self.addEventListener('install', function (event) {
  self.skipWaiting();
  event.waitUntil(Promise.all([
    caches.open(STATIC_CACHE).then(function (cache) {
      return Promise.allSettled(STATIC_FILES.map(function (f) {
        return cache.add(new Request(f, { cache: 'reload' }));
      }));
    }),
    precacheFirebase()
  ]));
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) {
        return k.indexOf('alhamra-admin-') === 0 && k !== STATIC_CACHE && k !== RUNTIME_CACHE;
      }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('message', function (event) {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
  /* CLEAR_ADMIN_CACHES: v1.9.4 থেকে খোলস ক্যাশ মোছা হয় না (গোপন তথ্য নেই, আর মুছলে অফলাইনে অ্যাপ খোলে না)।
     এর বদলে অনলাইনে থাকলে খোলস নতুন করে ভরে রাখা হয়। */
  if (event.data && event.data.type === 'CLEAR_ADMIN_CACHES') {
    event.waitUntil(Promise.all([
      caches.open(STATIC_CACHE).then(function (cache) {
        return Promise.allSettled(STATIC_FILES.map(function (f) { return cache.add(new Request(f, { cache: 'reload' })); }));
      }),
      precacheFirebase()
    ]).catch(function () {}));
  }
});

/* Background Sync: নেট ফিরলে খোলা প্যানেলকে জানানো হয়, প্যানেলই Sync করে।
   (Service Worker নিজে Firebase লেখে না — Firebase কোড পেজেই থাকে।) */
self.addEventListener('sync', function (event) {
  if (event.tag === 'attendance-sync' || event.tag === 'alhamra-sync') {
    event.waitUntil(
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
        list.forEach(function (c) {
          c.postMessage({ type: event.tag === 'alhamra-sync' ? 'ALHAMRA_SYNC_NOW' : 'ATTENDANCE_SYNC_NOW' });
        });
      })
    );
  }
});

/* নেটওয়ার্ক আগে (৪ সেকেন্ড পর্যন্ত), না পেলে ক্যাশ — অনলাইনে থাকলে
   পুরোনো পেজ/JS একবারের জন্যও দেখাবে না (মোবাইল/PC অমিলের এক কারণ),
   অফলাইনে ক্যাশ দিয়েই চলবে। */
function networkFirstShort(request, cacheName) {
  var fetching = fetch(request.url, { cache: 'no-store' }).then(function (res) {
    if (res && (res.ok || res.type === 'opaque')) {
      var copy = res.clone();
      caches.open(cacheName).then(function (c) { c.put(request, copy); });
    }
    return res;
  });
  var timeout = new Promise(function (_, reject) { setTimeout(reject, 4000); });
  return Promise.race([fetching, timeout]).catch(function () {
    return caches.match(request, { ignoreSearch: true, ignoreVary: true })
      .then(function (hit) { return hit || fetching; });
  });
}

function staleWhileRevalidate(request, cacheName) {
  return caches.open(cacheName).then(function (cache) {
    return cache.match(request, { ignoreSearch: true, ignoreVary: true }).then(function (hit) {
      var fetching = fetch(request).then(function (res) {
        if (res && (res.ok || res.type === 'opaque')) cache.put(request, res.clone());
        return res;
      }).catch(function () { return hit; });
      return hit || fetching;
    });
  });
}

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;
  var url = new URL(request.url);

  if (url.origin === self.location.origin) {
    if (request.mode === 'navigate') {
      /* নেটওয়ার্ক আগে (৬ সেকেন্ড পর্যন্ত); না পেলে বা ধীর হলে ক্যাশ করা পেজ।
         সফল হলে পেজটি ক্যাশে নতুন করে রাখা হয়, তাই ক্যাশ কখনো খালি থাকে না।
         লগইন ছাড়া ক্যাশ করা পেজেও login-screen ছাড়া কিছু দেখা যায় না। */
      var cachedPage = function () {
        return caches.match(request, { ignoreSearch: true, ignoreVary: true }).then(function (hit) {
          if (hit) return hit;
          var p = url.pathname;
          var looksLikePage = p.endsWith('/') || p.indexOf('.') === -1 || /\/index\.html?$/.test(p);
          return (looksLikePage ? caches.match('index.html', { ignoreVary: true }) : Promise.resolve(null));
        }).then(function (hit) {
          return hit || caches.match('offline.html', { ignoreVary: true });
        }).then(function (r) {
          return r || new Response(OFFLINE_FALLBACK_HTML, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
        });
      };
      /* cache-first: ক্যাশ থাকলে সঙ্গে সঙ্গে দেখাও (reload-এর অপেক্ষা নেই);
         পেছনে background-এ নতুন কপি এনে ক্যাশ আপডেট রাখি — পরের বার নতুনটাই আসবে */
      var netTry = fetch(request.url, { cache: 'no-store' }).then(function (res) {
        rememberShell(request.url, res.clone());
        return res;
      });
      var navTimeout = new Promise(function (_, reject) { setTimeout(reject, 4000); });
      event.respondWith(
        Promise.race([netTry, navTimeout]).catch(cachedPage)
      );
      return;
    }
    if (STATIC_PATHS.indexOf(url.pathname) !== -1 && !url.pathname.endsWith('/service-worker.js')) {
      /* HTML/JS/CSS নেটওয়ার্ক-আগে, ছবি/আইকন ক্যাশ-আগে */
      if (/\.(html|js|css)$/i.test(url.pathname)) {
        event.respondWith(networkFirstShort(request, STATIC_CACHE));
      } else {
        event.respondWith(staleWhileRevalidate(request, STATIC_CACHE));
      }
    }
    /* তালিকার বাইরের সবকিছু সরাসরি নেটওয়ার্কে */
    return;
  }

  if (isCacheableCrossOrigin(url)) {
    event.respondWith(staleWhileRevalidate(request, RUNTIME_CACHE));
  }
  /* Firebase Database, Auth, SMS API ইত্যাদি — কখনো ক্যাশ নয় */
});