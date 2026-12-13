/* =====================================================================
   আল হামরা অ্যাডমিন প্যানেল — Service Worker (কঠোর নিরাপদ সংস্করণ)

   নিরাপত্তার নিয়ম:
   - অ্যাডমিন পেজের খোলস (index.html) ও হাজিরার ফাইলগুলো ক্যাশ হয়, যাতে
     লগইন করা অ্যাডমিন ইন্টারনেট ছাড়াও প্যানেল খুলতে পারেন (v1.4.2 থেকে)।
     তবে লগইন ছাড়া কিছু দেখা যায় না: লগআউট থাকলে login-screen ছাড়া
     সবকিছু লুকানো থাকে, আর আসল তথ্য আসে Firebase/IndexedDB থেকে —
     Service Worker কোনো Firebase উত্তর ক্যাশ করে না।
   - লগআউট হলে CLEAR_ADMIN_CACHES বার্তায় সব ক্যাশ মোছা হয় (আগের মতোই),
     তাই লগআউটের পর অফলাইনে প্যানেল খুলতে আবার অনলাইনে লগইন লাগবে।
   - শুধু একটি নির্দিষ্ট তালিকার স্ট্যাটিক ফাইল (লোগো, আইকন, CSS) ক্যাশ হয়।
   - Firebase Database / Auth / লগইন / SMS API — কোনো অনুরোধ এই ফাইল স্পর্শ করে না।
   - ক্যাশের নাম "alhamra-admin-" দিয়ে শুরু; পাবলিক সাইটের ক্যাশ ("alhamra-shell-",
     "alhamra-runtime-") থেকে সম্পূর্ণ আলাদা, তাই একে অপরের ক্যাশ মোছে না।
   - Scope শুধু এই ফোল্ডার, পাবলিক সাইটের Service Worker-এর সাথে সংঘর্ষ নেই।
   ===================================================================== */
const VERSION = 'v1.9.0'; // v1.8.1: ফলাফল সেভে মার্ক ফাঁকা + ফলাফল টেবিল sticky হেডার; v1.8.0: মূল JS আলাদা ফাইলে (admin-main.js/admin-firebase.js) — পাতায় কোড ভেসে ওঠা অসম্ভব; v1.7.3: পুরনো ক্যাশ জোর করে মোছা (skipWaiting + navigation no-store) — আগের পাতা ক্যাশে আটকে থাকা ঠিক করা; v1.7.1: অ্যাডমিন পেজে কোড ভেসে ওঠা ঠিক করা (PDF প্রিন্ট script স্ট্রিং); v1.7.0: মোবাইল/কম্পিউটার হাজিরা সিঙ্ক ও লাইভ লক, অফলাইন ভর্তি Pending+অটো সিঙ্ক, সবার ফলাফল A4 মেরিট PDF; v1.6.0: ডিজাইন — পাবলিক প্যানেলের সাথে মিলিয়ে অ্যাডমিন ডিজাইন (design-only); v1.5.0: হাজিরা মোবাইল ডিজাইন, সবাই উপস্থিত চেকবক্স, মুছুন, A4 মাসিক PDF
const STATIC_CACHE = 'alhamra-admin-static-' + VERSION;
const RUNTIME_CACHE = 'alhamra-admin-runtime-' + VERSION;

const STATIC_FILES = [
  'index.html',
  'student-history.html',
  'admin-main.js',
  'admin-firebase.js',
  'offline.html',
  'style.css',
  'design-upgrade.css',
  'madrasa.jpeg',
  'manifest.json',
  'pwa-admin.js',
  'exam-routine-admin.js',
  'attendance-db.js',
  'attendance.js',
  'ai-history.html',
  'ai-teach.html',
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

self.addEventListener('install', function (event) {
  self.skipWaiting();
  event.waitUntil(
    caches.open(STATIC_CACHE).then(function (cache) {
      return Promise.allSettled(STATIC_FILES.map(function (f) {
        return cache.add(new Request(f, { cache: 'reload' }));
      }));
    })
  );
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
  if (event.data && event.data.type === 'CLEAR_ADMIN_CACHES') {
    event.waitUntil(caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k.indexOf('alhamra-admin-') === 0; })
        .map(function (k) { return caches.delete(k); }));
    }));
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

function staleWhileRevalidate(request, cacheName) {
  return caches.open(cacheName).then(function (cache) {
    return cache.match(request).then(function (hit) {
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
      /* নেটওয়ার্ক আগে; না পেলে ক্যাশ করা পেজ, তাও না পেলে offline.html।
         লগইন ছাড়া ক্যাশ করা পেজেও login-screen ছাড়া কিছু দেখা যায় না। */
      event.respondWith(
        fetch(request.url, { cache: 'no-store' }).catch(function () {
          return caches.match(request, { ignoreSearch: true }).then(function (hit) {
            if (hit) return hit;
            if (url.pathname === '/' || url.pathname.endsWith('/')) {
              return caches.match('index.html');
            }
            return caches.match('offline.html');
          }).then(function (r) {
            return r || new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
          });
        })
      );
      return;
    }
    if (STATIC_PATHS.indexOf(url.pathname) !== -1 && !url.pathname.endsWith('/service-worker.js')) {
      event.respondWith(staleWhileRevalidate(request, STATIC_CACHE));
    }
    /* তালিকার বাইরের সবকিছু সরাসরি নেটওয়ার্কে */
    return;
  }

  if (isCacheableCrossOrigin(url)) {
    event.respondWith(staleWhileRevalidate(request, RUNTIME_CACHE));
  }
  /* Firebase Database, Auth, SMS API ইত্যাদি — কখনো ক্যাশ নয় */
});