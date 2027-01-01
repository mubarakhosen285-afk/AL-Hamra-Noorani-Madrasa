/* =====================================================================
   attendance-db.js — আল হামরা নূরানী মাদ্রাসা: হাজিরা অফলাইন স্তর
   ---------------------------------------------------------------------
   • IndexedDB-তে হাজিরা, ছাত্রের তালিকা ও ছুটির তথ্য থাকে।
   • Pending হাজিরা Firebase-এ Sync সফল না হওয়া পর্যন্ত কোনোভাবেই
     মোছা হয় না — অ্যাপ বন্ধ, Refresh বা Logout হলেও থাকে।
     (Logout শুধু Firebase সেশন শেষ করে; IndexedDB ছোঁয় না।)
   • এক দিনে এক শ্রেণির একটাই রেকর্ড (চাবি: তারিখ|শ্রেণি) — তাই
     একই হাজিরা দুবার তৈরি বা Sync হয় না।
   • Conflict: সংরক্ষণ/Sync-এর আগে সার্ভারের version মিলিয়ে দেখা হয়।
     না মিললে নীরবে লেখা হয় না — Conflict হিসেবে চিহ্নিত হয়।
   • পরিচয়: studentUid (স্থায়ী আইডি); পুরোনো ছাত্রের না থাকলে
     studentKey। রোল শুধু দেখানোর জন্য, চাবি নয়।
   • দুটি Sync অবস্থা আলাদা: attendance Sync ও publicAttendance প্রকাশ।
   • Firebase-এর জন্য অ্যাডমিনের বিদ্যমান window.firebaseFns /
     waitForFirebase() ব্যবহার করা হয় — নতুন Firebase init নেই।
   ===================================================================== */
(function () {
    'use strict';

    var DB_NAME = 'alhamra-attendance-v1';
    var DB_VERSION = 1;

    var CLASS_NAMES = {
        c0: 'শিশু শ্রেণি',
        c1: 'প্রথম শ্রেণি',
        c2: 'দ্বিতীয় শ্রেণি',
        c3: 'তৃতীয় শ্রেণি'
    };

    var supported = (function () {
        try { return typeof indexedDB !== 'undefined' && !!indexedDB.open; }
        catch (e) { return false; }
    })();

    var dbPromise = null;

    /* ---------------- তারিখ সহায়ক ---------------- */

    function pad2(n) { return (n < 10 ? '0' : '') + n; }

    function fmtDate(d) {
        return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    }

    /* আজকের তারিখ সবসময় বাংলাদেশের (Asia/Dhaka) সময়ে — মোবাইল/PC-র
       ঘড়ি বা টাইমজোন আলাদা হলেও দুই ডিভাইসে একই তারিখ দেখাবে। */
    function dhakaDateStr(d) {
        try {
            var parts = new Intl.DateTimeFormat('en-CA', {
                timeZone: 'Asia/Dhaka', year: 'numeric', month: '2-digit', day: '2-digit'
            }).formatToParts(d || new Date());
            var o = {};
            parts.forEach(function (x) { o[x.type] = x.value; });
            if (o.year && o.month && o.day) return o.year + '-' + o.month + '-' + o.day;
        } catch (e) {}
        return fmtDate(d || new Date());
    }
    function todayStr() { return dhakaDateStr(new Date()); }

    function isFuture(dateStr) { return dateStr > todayStr(); }

    function isBackdated(dateStr) { return dateStr < todayStr(); }

    function newSyncId() {
        return 'att_' + Date.now().toString(36) + '_' +
            Math.random().toString(36).slice(2, 8);
    }

    function newHistoryKey() {
        return 'h' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    }

    function adminIdentity() {
        try {
            var u = window.firebaseAuth && window.firebaseAuth.currentUser;
            return (u && (u.email || u.uid)) || 'admin';
        } catch (e) { return 'admin'; }
    }

    function isOnline() {
        return typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
    }

    /* ---------------- IndexedDB খোলা ---------------- */

    function openDB() {
        if (!supported) return Promise.reject(new Error('IndexedDB এই ব্রাউজারে চলছে না।'));
        if (dbPromise) return dbPromise;
        dbPromise = new Promise(function (resolve, reject) {
            var req;
            try { req = indexedDB.open(DB_NAME, DB_VERSION); }
            catch (e) { reject(e); return; }
            req.onupgradeneeded = function (ev) {
                var db = ev.target.result;
                if (!db.objectStoreNames.contains('students')) {
                    var s = db.createObjectStore('students', { keyPath: 'id' });
                    s.createIndex('code', 'code', { unique: false });
                }
                if (!db.objectStoreNames.contains('attendance')) {
                    db.createObjectStore('attendance', { keyPath: 'key' });
                }
                if (!db.objectStoreNames.contains('holidays')) {
                    db.createObjectStore('holidays', { keyPath: 'date' });
                }
                if (!db.objectStoreNames.contains('meta')) {
                    db.createObjectStore('meta', { keyPath: 'k' });
                }
            };
            req.onsuccess = function (ev) {
                var db = ev.target.result;
                /* আগের বার Sync/প্রকাশের মাঝখানে অ্যাপ বন্ধ হয়ে গেলে অবস্থা
                   'syncing'/'publishing'-এ আটকে যায় — সেগুলো আবার চেষ্টার
                   উপযোগী অবস্থায় ফিরিয়ে আনা হয়। */
                recoverStuck(db).then(function () { resolve(db); }, function () { resolve(db); });
            };
            req.onerror = function (ev) { reject(ev.target.error || new Error('IndexedDB খোলা যায়নি।')); };
            req.onblocked = function () { reject(new Error('IndexedDB বন্ধ আছে — অন্য ট্যাব বন্ধ করে আবার চেষ্টা করুন।')); };
        });
        return dbPromise;
    }

    function recoverStuck(db) {
        return new Promise(function (resolve) {
            try {
                var t = db.transaction('attendance', 'readwrite');
                var store = t.objectStore('attendance');
                var cur = store.openCursor();
                cur.onsuccess = function (ev) {
                    var c = ev.target.result;
                    if (!c) return;
                    var r = c.value;
                    var changed = false;
                    if (r.syncStatus === 'syncing') { r.syncStatus = 'pending'; changed = true; }
                    if (r.publishStatus === 'publishing') { r.publishStatus = 'publish-failed'; changed = true; }
                    if (changed) c.update(r);
                    c.continue();
                };
                t.oncomplete = function () { resolve(); };
                t.onerror = function () { resolve(); };
                t.onabort = function () { resolve(); };
            } catch (e) { resolve(); }
        });
    }

    function storeOp(storeName, mode, op) {
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var t, store, req;
                try {
                    t = db.transaction(storeName, mode);
                    store = t.objectStore(storeName);
                    req = op(store);
                } catch (e) { reject(e); return; }
                req.onsuccess = function (ev) { resolve(ev.target.result); };
                req.onerror = function (ev) { reject(ev.target.error || new Error('ডেটাবেজ পড়া/লেখা যায়নি।')); };
            });
        });
    }

    function idbGet(storeName, key) {
        return storeOp(storeName, 'readonly', function (s) { return s.get(key); })
            .then(function (v) { return v === undefined ? null : v; });
    }

    function idbPut(storeName, value) {
        return storeOp(storeName, 'readwrite', function (s) { return s.put(value); });
    }

    function idbGetAll(storeName) {
        return storeOp(storeName, 'readonly', function (s) { return s.getAll(); })
            .then(function (v) { return v || []; });
    }

    function idbDelete(storeName, key) {
        return storeOp(storeName, 'readwrite', function (s) { return s.delete(key); });
    }

    /* ---------------- Firebase সহায়ক ---------------- */

    function getDb() {
        if (typeof window.waitForFirebase === 'function') {
            return window.waitForFirebase().catch(function () { return window.firebaseDb || null; });
        }
        return Promise.resolve(window.firebaseDb || null);
    }

    function fbFns() { return window.firebaseFns || null; }

    function fbRef(db, path) {
        var F = fbFns();
        return F.ref(db, path);
    }

    /* QR পেজগুলো window.firebaseFns-এ শুধু ref/get/set/update দেয় —
       runTransaction/remove/onValue থাকে না (অডিট 🔴৭)। অন্য ফাইল না
       ছুঁয়ে, দরকার হলে একই Firebase সংস্করণের মডিউল এখান থেকে আনা হয়।
       মূল Admin পেজে ফাংশন আগে থেকেই আছে, তখন import হয় না। */
    var fbModPromise = null;
    function fbFn(name) {
        var F = fbFns();
        if (F && typeof F[name] === 'function') return Promise.resolve(F[name]);
        if (!fbModPromise) {
            try {
                fbModPromise = import('https://www.gstatic.com/firebasejs/12.17.1/firebase-database.js');
            } catch (e) { fbModPromise = Promise.reject(e); }
        }
        return fbModPromise.then(function (m) {
            return (m && typeof m[name] === 'function') ? m[name] : null;
        }).catch(function () { return null; });
    }

    /* ---------------- ছাত্রের তালিকা ---------------- */

    function studentRecordKey(code, roll) { return 'student:' + code + ':' + roll; }

    function normalizeStudent(key, raw) {
        var code = '';
        var parts = String(key).split(':');
        if (parts.length >= 2) code = parts[1];
        return {
            id: key,
            studentUid: (raw && raw.studentUid) ? String(raw.studentUid) : '',
            code: code,
            roll: raw && raw.roll !== undefined ? String(raw.roll) : '',
            name: raw && raw.name ? String(raw.name) : '',
            photo: raw && raw.photo ? String(raw.photo) : '',
            admissionDate: raw && raw.admissionDate ? String(raw.admissionDate) : '',
            className: (raw && raw.className) ? String(raw.className) : (CLASS_NAMES[code] || ''),
            cachedAt: Date.now()
        };
    }

    /* অনলাইনে থাকলে Firebase থেকে ছাত্রের তালিকা এনে IndexedDB-তে ক্যাশ করা।
       অফলাইনে থাকলে আগের ক্যাশই ব্যবহার করা হয়। */
    function syncStudents() {
        if (!isOnline()) return Promise.resolve({ ok: false, reason: 'offline', count: 0 });
        return getDb().then(function (db) {
            var F = fbFns();
            if (!db || !F) return { ok: false, reason: 'no-firebase', count: 0 };
            return F.get(fbRef(db, 'madrasaData')).then(function (snap) {
                var all = snap.exists() ? snap.val() : {};
                var list = [];
                Object.keys(all || {}).forEach(function (k) {
                    if (k.indexOf('student:') !== 0) return;
                    var raw = all[k];
                    try { if (typeof raw === 'string') raw = JSON.parse(raw); } catch (e) { return; }
                    if (!raw || !raw.name) return;
                    list.push(normalizeStudent(k, raw));
                });
                var jobs = list.map(function (st) { return idbPut('students', st); });
                /* সার্ভারে আর নেই (প্রমোশন/বাদ পড়া) এমন ছাত্র ক্যাশ থেকে সরানো।
                   তালিকা খালি এলে (সন্দেহজনক) কিছু মোছা হয় না। */
                if (list.length) {
                    var keep = {};
                    list.forEach(function (st) { keep[st.id] = true; });
                    jobs.push(idbGetAll('students').then(function (cached) {
                        return Promise.all(cached.filter(function (c) { return !keep[c.id]; })
                            .map(function (c) { return idbDelete('students', c.id); }));
                    }));
                }
                return Promise.all(jobs).then(function () {
                    return idbPut('meta', { k: 'lastStudentsSync', v: Date.now() }).then(function () {
                        return { ok: true, count: list.length };
                    });
                });
            });
        }).catch(function (e) {
            return { ok: false, reason: 'error', error: String(e && e.message || e), count: 0 };
        });
    }

    function getStudentsByClass(code) {
        return idbGetAll('students').then(function (all) {
            return all.filter(function (s) { return s.code === code; })
                .sort(function (a, b) {
                    var ra = parseInt(a.roll, 10), rb = parseInt(b.roll, 10);
                    if (!isNaN(ra) && !isNaN(rb) && ra !== rb) return ra - rb;
                    return String(a.roll).localeCompare(String(b.roll), 'bn');
                });
        });
    }

    function getAllStudents() { return idbGetAll('students'); }

    /* ---------------- হাজিরা রেকর্ড (লোকাল) ---------------- */

    function attendanceKey(dateStr, classCode) { return dateStr + '|' + classCode; }

    function newLocalRecord(dateStr, classCode) {
        var now = Date.now();
        return {
            key: attendanceKey(dateStr, classCode),
            date: dateStr,
            classCode: classCode,
            className: CLASS_NAMES[classCode] || '',
            isBackdated: isBackdated(dateStr),
            isCompleted: false,
            completedAt: 0,
            completedBy: '',
            version: 0,
            baseVersion: 0,
            baseUpdatedAt: 0,
            baseRecords: {},
            baseIsCompleted: false,
            syncId: newSyncId(),
            counts: { total: 0, present: 0, absent: 0, leave: 0 },
            records: {},
            createdAt: now,
            updatedAt: now,
            createdBy: adminIdentity(),
            updatedBy: adminIdentity(),
            lastChangeNote: '',
            history: [],
            syncStatus: 'draft',
            publishStatus: 'not-published',
            serverSummary: null,
            lastSyncError: '',
            lastPublishError: '',
            localUpdatedAt: now
        };
    }

    function getLocalAttendance(dateStr, classCode) {
        return idbGet('attendance', attendanceKey(dateStr, classCode));
    }

    function saveLocalAttendance(rec) {
        rec.localUpdatedAt = Date.now();
        return idbPut('attendance', rec).then(function () { return rec; });
    }

    /* একই দিন/শ্রেণির লোকাল কাজ (Sync, সার্ভার-লোড, QR স্ক্যান) এক পেজে
       একটার পর একটা চলবে — একসাথে চললে একটা আরেকটার লেখা মুছে দিত
       (অডিট 🔴৩)। অন্য ট্যাবের ক্ষেত্রে updateLocalAttendance-এর একটাই
       IndexedDB transaction পড়া+লেখা atomic রাখে। */
    var localQueues = {};
    function queueLocal(key, fn) {
        var prev = localQueues[key] || Promise.resolve();
        var run = prev.then(fn, fn);
        localQueues[key] = run.then(function () {}, function () {});
        return run;
    }

    /* mutator(আগের রেকর্ড|null) -> {record: সেভ করার রেকর্ড} অথবা
       {record: null, ...} (সেভ নয়)। ফিরতি mutator-এরই অবজেক্ট। */
    function updateLocalAttendance(dateStr, classCode, mutator) {
        var key = attendanceKey(dateStr, classCode);
        return queueLocal(key, function () {
            return openDB().then(function (db) {
                return new Promise(function (resolve, reject) {
                    var t, outcome = null, settled = false;
                    try {
                        t = db.transaction('attendance', 'readwrite');
                        var store = t.objectStore('attendance');
                        var getReq = store.get(key);
                        getReq.onsuccess = function (ev) {
                            try {
                                outcome = mutator(ev.target.result || null) || {};
                                if (outcome.record) {
                                    outcome.record.localUpdatedAt = Date.now();
                                    store.put(outcome.record);
                                }
                            } catch (e) {
                                if (!settled) { settled = true; reject(e); }
                                try { t.abort(); } catch (e2) {}
                            }
                        };
                        getReq.onerror = function (ev) {
                            if (!settled) { settled = true; reject(ev.target.error || new Error('ডেটাবেজ পড়া যায়নি।')); }
                        };
                    } catch (e) { reject(e); return; }
                    t.oncomplete = function () { if (!settled) { settled = true; resolve(outcome); } };
                    t.onerror = function () {
                        if (!settled) { settled = true; reject(t.error || new Error('ডেটাবেজ লেখা যায়নি।')); }
                    };
                    t.onabort = function () {
                        if (!settled) { settled = true; reject(t.error || new Error('ডেটাবেজ লেখা বাতিল হয়েছে।')); }
                    };
                });
            });
        });
    }

    function cloneObj(o) {
        return o ? JSON.parse(JSON.stringify(o)) : o;
    }

    /* দুই রেকর্ড-এন্ট্রি একই কি না — শুধু status-ই আসল; নাম/রোল বদল
       Conflict নয়। status ফাঁকা এন্ট্রি = চিহ্ন দেওয়া হয়নি। */
    function sameEntry(a, b) {
        var sa = (a && a.status) ? a.status : '';
        var sb = (b && b.status) ? b.status : '';
        return sa === sb;
    }

    function recordsDiffer(a, b) {
        var ids = {};
        Object.keys(a || {}).forEach(function (k) { ids[k] = true; });
        Object.keys(b || {}).forEach(function (k) { ids[k] = true; });
        return Object.keys(ids).some(function (id) {
            return !sameEntry((a || {})[id], (b || {})[id]);
        });
    }

    function isDirtyLocal(rec) {
        return !!rec && ['draft', 'pending', 'failed', 'conflict', 'syncing']
            .indexOf(rec.syncStatus) >= 0;
    }

    /* সার্ভার ও লোকাল রেকর্ড মেলানো (অডিট 🔴১/২): baseRecords = শেষ
       Sync/লোডের সময় সার্ভারে যা ছিল। যে ছাত্রকে শুধু এক পক্ষ বদলেছে
       তারটা নেওয়া হয়; দুই পক্ষই আলাদাভাবে বদলালে Conflict (নীরবে
       কারোটা মোছা হয় না)। পুরোনো রেকর্ডে baseRecords না থাকলে:
       আলাদা ছাত্রের চিহ্ন মেলে, একই ছাত্রের ভিন্ন চিহ্নে Conflict। */
    function mergeAttendanceRecords(server, local) {
        var serverRecords = (server && server.records) || {};
        var localRecords = (local && local.records) || {};
        var base = (local && local.baseRecords && typeof local.baseRecords === 'object')
            ? local.baseRecords : null;
        var ids = {};
        Object.keys(serverRecords).forEach(function (k) { ids[k] = true; });
        Object.keys(localRecords).forEach(function (k) { ids[k] = true; });
        if (base) Object.keys(base).forEach(function (k) { ids[k] = true; });
        var merged = {};
        var conflicts = [];
        Object.keys(ids).forEach(function (id) {
            var s = serverRecords[id], l = localRecords[id], b = base ? base[id] : undefined;
            if (sameEntry(s, l)) {
                var keep = (l && l.status) ? l : s;
                if (keep && keep.status) merged[id] = cloneObj(keep);
                return;
            }
            if (base) {
                if (sameEntry(l, b)) {           /* শুধু সার্ভার বদলেছে */
                    if (s && s.status) merged[id] = cloneObj(s);
                    return;
                }
                if (sameEntry(s, b)) {           /* শুধু লোকাল বদলেছে */
                    if (l && l.status) merged[id] = cloneObj(l);
                    return;
                }
                conflicts.push(id);
                return;
            }
            if (!s || !s.status) { if (l && l.status) merged[id] = cloneObj(l); return; }
            if (!l || !l.status) { merged[id] = cloneObj(s); return; }
            if (server && (server.version || 0) === (local.baseVersion || 0)) {
                merged[id] = cloneObj(l);        /* সার্ভারই ভিত্তি, লোকাল নতুন */
                return;
            }
            conflicts.push(id);
        });
        return { records: merged, conflicts: conflicts };
    }

    /* সম্পূর্ণ/আনলক অবস্থা মেলানো — baseIsCompleted-এর তুলনায় যে
       পক্ষ বদলেছে তারটাই জেতে। */
    function mergeCompleted(server, local) {
        var sDone = !!(server && server.isCompleted);
        var lDone = !!(local && local.isCompleted);
        if (local && typeof local.baseIsCompleted === 'boolean') {
            if (lDone === local.baseIsCompleted) return sDone;
            if (sDone === local.baseIsCompleted) return lDone;
            return lDone; /* দুজনেই বদলেছে মানে দুজনেই একই দিকে */
        }
        if (server && (server.version || 0) === ((local && local.baseVersion) || 0)) return lDone;
        return sDone || lDone;
    }

    /* Sync/প্রকাশের শেষে লোকাল সেভ: মাঝখানে অন্য ট্যাব/স্ক্যান নতুন
       চিহ্ন দিয়ে থাকলে (localUpdatedAt নতুন ও records আলাদা) সেই
       চিহ্ন মুছা হয় না — শুধু base/publish তথ্য হালনাগাদ হয় এবং
       বাড়তি চিহ্ন Pending থাকে। */
    function saveLocalGuarded(local) {
        return getLocalAttendance(local.date, local.classCode).then(function (cur) {
            if (cur && (cur.localUpdatedAt || 0) > (local.localUpdatedAt || 0) &&
                recordsDiffer(cur.records, local.records)) {
                cur.baseVersion = local.baseVersion;
                cur.baseUpdatedAt = local.baseUpdatedAt;
                cur.baseRecords = cloneObj(local.baseRecords || {});
                cur.baseIsCompleted = !!local.baseIsCompleted;
                cur.version = local.version;
                if (!!cur.isCompleted === !!local.isCompleted) {
                    cur.publishStatus = local.publishStatus;
                    cur.lastPublishError = local.lastPublishError || '';
                }
                if (cur.syncStatus === 'synced' || cur.syncStatus === 'syncing') {
                    cur.syncStatus = 'pending';
                }
                return saveLocalAttendance(cur);
            }
            return saveLocalAttendance(local);
        }).catch(function () { return saveLocalAttendance(local); });
    }

    function listLocalAttendance() {
        return idbGetAll('attendance').then(function (all) {
            return all.sort(function (a, b) {
                if (a.date !== b.date) return a.date < b.date ? 1 : -1;
                return a.classCode < b.classCode ? -1 : 1;
            });
        });
    }

    function countPending() {
        return listLocalAttendance().then(function (all) {
            var n = 0;
            all.forEach(function (r) {
                if (r.syncStatus === 'pending' || r.syncStatus === 'failed' ||
                    r.syncStatus === 'conflict' || r.publishStatus === 'publish-failed' ||
                    /* আনলক/খসড়ার পর পাবলিকে পুরোনো হাজিরা থেকে গেলে
                       সেটাও Pending হিসেবে দেখাতে হবে (অডিট 🔴৮)। */
                    (r.publishStatus === 'published' && !r.isCompleted)) n++;
            });
            return n;
        });
    }

    function computeCounts(records) {
        var c = { total: 0, present: 0, absent: 0, leave: 0 };
        Object.keys(records || {}).forEach(function (k) {
            var st = records[k];
            if (!st || !st.status) return;
            c.total++;
            if (st.status === 'present') c.present++;
            else if (st.status === 'absent') c.absent++;
            else if (st.status === 'leave') c.leave++;
        });
        return c;
    }

    function allMarked(records, students) {
        for (var i = 0; i < students.length; i++) {
            var id = students[i].studentUid || students[i].id;
            var r = records[id];
            if (!r || !r.status) return false;
        }
        return true;
    }

    /* ---------------- Firebase-এ লেখার আকৃতি ---------------- */

    function toFirebaseRecord(local, version, now) {
        var historyObj = {};
        (local.history || []).forEach(function (h) {
            historyObj[newHistoryKey()] = { at: h.at || now, by: h.by || '', note: h.note || '' };
        });
        var rec = {
            date: local.date,
            classCode: local.classCode,
            className: local.className,
            version: version,
            syncId: local.syncId,
            counts: local.counts,
            records: local.records,
            createdAt: local.createdAt,
            updatedAt: now,
            createdBy: local.createdBy,
            updatedBy: adminIdentity()
        };
        if (local.isBackdated) rec.isBackdated = true;
        if (local.isCompleted) {
            rec.isCompleted = true;
            rec.completedAt = local.completedAt || now;
            rec.completedBy = local.completedBy || adminIdentity();
        }
        if (local.lastChangeNote) rec.lastChangeNote = local.lastChangeNote;
        if (Object.keys(historyObj).length) rec.history = historyObj;
        return rec;
    }

    function publicSnapshot(local, now) {
        var records = {};
        Object.keys(local.records || {}).forEach(function (k) {
            var r = local.records[k];
            if (!r || !r.status) return;
            records[k] = {
                id: r.id,
                studentUid: r.studentUid || '',
                roll: r.roll,
                name: r.name,
                status: r.status
            };
        });
        return {
            date: local.date,
            classCode: local.classCode,
            className: local.className,
            counts: local.counts,
            records: records,
            publishedAt: now,
            publishedBy: adminIdentity()
        };
    }

    /* ---------------- Sync ---------------- */

    var syncingAll = false;

    /* শুধু প্রকাশের ধাপ (attendance Sync সফল হওয়ার পর)।
       অডিট 🔴৮: প্রকাশ/সরানো ব্যর্থ হলে ok:false ফেরত যাবে — আগে
       ok:true যেত বলে "প্রকাশিত হয়েছে" মিথ্যা বার্তা দেখাত। synced:true
       থাকলে বোঝা যাবে হাজিরা Firebase-এ গেছে, শুধু প্রকাশ বাকি।
       source = প্রকাশ করার বিষয়বস্তু (Sync-এর পর সার্ভারের মেলানো
       রেকর্ড); না দিলে local-ই। */
    function publishStep(local, db, source) {
        var F = fbFns();
        var src = source || local;
        var pubPath = 'publicAttendance/' + local.date + '/' + local.classCode;
        if (!src.isCompleted) {
            /* আনলক/খসড়া হলে পাবলিক কপি সবসময় সরানোর চেষ্টা হয় —
               এই ডিভাইসের publishStatus 'not-published' থাকলেও অন্য
               ডিভাইস প্রকাশ করে থাকতে পারে, পুরোনো কপি থেকে যেত। */
            return fbFn('remove').then(function (removeFn) {
                if (!removeFn) throw new Error('Firebase remove পাওয়া যায়নি।');
                return removeFn(fbRef(db, pubPath));
            }).then(function () {
                local.publishStatus = 'not-published';
                local.lastPublishError = '';
                return saveLocalGuarded(local).then(function () {
                    return { ok: true, synced: true, published: false, reason: 'unpublished' };
                });
            }).catch(function (e) {
                local.publishStatus = 'publish-failed';
                local.lastPublishError = String(e && e.message || e);
                return saveLocalGuarded(local).then(function () {
                    return { ok: false, synced: true, published: false, reason: 'unpublish-failed', error: local.lastPublishError };
                });
            });
        }
        local.publishStatus = 'publishing';
        return saveLocalGuarded(local).then(function () {
            var now = Date.now();
            return F.set(fbRef(db, pubPath), publicSnapshot(src, now)).then(function () {
                local.publishStatus = 'published';
                local.lastPublishError = '';
                return saveLocalGuarded(local).then(function () {
                    return { ok: true, synced: true, published: true };
                });
            }).catch(function (e) {
                local.publishStatus = 'publish-failed';
                local.lastPublishError = String(e && e.message || e);
                return saveLocalGuarded(local).then(function () {
                    return { ok: false, synced: true, published: false, reason: 'publish-failed', error: local.lastPublishError };
                });
            });
        });
    }

    /* প্রকাশিত রেকর্ড আনলক করলে পাবলিক কপিও সরিয়ে দেওয়া হয়।
       publishStatus যাই থাকুক, সরানোর চেষ্টা সবসময় হয়। */
    function unpublishStep(local, db) {
        return fbFn('remove').then(function (removeFn) {
            if (!removeFn) throw new Error('Firebase remove পাওয়া যায়নি।');
            return removeFn(fbRef(db, 'publicAttendance/' + local.date + '/' + local.classCode));
        }).then(function () {
            local.publishStatus = 'not-published';
            local.lastPublishError = '';
            return saveLocalGuarded(local).then(function () { return { ok: true, published: false }; });
        }).catch(function (e) {
            local.publishStatus = 'publish-failed';
            local.lastPublishError = String(e && e.message || e);
            return saveLocalGuarded(local).then(function () {
                return { ok: false, published: false, reason: 'unpublish-failed', error: local.lastPublishError };
            });
        });
    }

    function serverSummaryOf(server) {
        return {
            version: server.version,
            updatedBy: server.updatedBy || '',
            updatedAt: server.updatedAt || 0,
            counts: server.counts || null,
            isCompleted: !!server.isCompleted
        };
    }

    /* Sync-এর পর সার্ভারের চূড়ান্ত রেকর্ড লোকালে বসানো। */
    function adoptServerRecord(local, serverFinal) {
        local.records = cloneObj(serverFinal.records || {});
        local.counts = serverFinal.counts || computeCounts(local.records);
        local.isCompleted = !!serverFinal.isCompleted;
        local.completedAt = serverFinal.completedAt || 0;
        local.completedBy = serverFinal.completedBy || '';
        local.version = serverFinal.version || 0;
        local.baseVersion = serverFinal.version || 0;
        local.baseUpdatedAt = serverFinal.updatedAt || 0;
        local.baseRecords = cloneObj(serverFinal.records || {});
        local.baseIsCompleted = !!serverFinal.isCompleted;
        local.updatedAt = serverFinal.updatedAt || local.updatedAt;
        local.history = historyFromServer(serverFinal);
        local.syncStatus = 'synced';
        local.serverSummary = null;
        local.lastSyncError = '';
        return local;
    }

    /* অডিট 🔴১: আগে get-then-set ছিল — দুই ডিভাইস একসাথে Sync করলে
       শেষের লেখা আগেরটা চুপচাপ মুছে দিত। এখন runTransaction-এর
       ভেতরে সার্ভারের তখনকার রেকর্ডের সাথে মিলিয়ে (merge) লেখা হয়:
       আলাদা ছাত্রের চিহ্ন দুটোই থাকে, একই ছাত্রের ভিন্ন চিহ্নে
       transaction বাতিল হয়ে Conflict দেখায়। */
    function syncOneAttendance(key, opts) {
        return queueLocal(key, function () { return syncOneInner(key, opts); });
    }

    function syncOneInner(key, opts) {
        opts = opts || {};
        return idbGet('attendance', key).then(function (local) {
            if (!local) return { ok: false, reason: 'not-found' };
            var stalePublic = local.publishStatus === 'publish-failed' ||
                (local.publishStatus === 'published' && !local.isCompleted);
            if (local.syncStatus === 'draft' && !stalePublic) {
                return { ok: false, reason: 'draft' };
            }
            if (local.syncStatus === 'synced' && !stalePublic) {
                return { ok: true, already: true, published: local.publishStatus === 'published' };
            }
            if (!isOnline()) return { ok: false, reason: 'offline' };
            return getDb().then(function (db) {
                var F = fbFns();
                if (!db || !F) return { ok: false, reason: 'no-firebase' };
                /* শুধু প্রকাশ/সরানো আবার চেষ্টা: attendance আগেই Sync
                   হয়েছে, অথবা খসড়া হলেও পাবলিকে পুরোনো কপি আছে। */
                if ((local.syncStatus === 'synced' || local.syncStatus === 'draft') && stalePublic) {
                    return publishStep(local, db);
                }
                local.syncStatus = 'syncing';
                return saveLocalAttendance(local).then(function () {
                    return fbFn('runTransaction');
                }).then(function (runTx) {
                    if (!runTx) {
                        /* Transaction ছাড়া লিখলে আবার চুপচাপ হারানোর
                           ঝুঁকি — না লিখে ব্যর্থ হিসেবে জানানো হয়। */
                        local.syncStatus = 'failed';
                        local.lastSyncError = 'Firebase runTransaction পাওয়া যায়নি — Sync করা হয়নি।';
                        return saveLocalGuarded(local).then(function () {
                            return { ok: false, reason: 'no-transaction', error: local.lastSyncError };
                        });
                    }
                    var attPath = 'attendance/' + local.date + '/' + local.classCode;
                    var attempt = function (triesLeft) {
                        /* আগে তাজা তথ্য: transaction callback প্রথমে
                           স্থানীয় ক্যাশ থেকে null পেতে পারে, সার্ভারে
                           রেকর্ড থাকলেও। তখন এই তাজা তথ্যই ভিত্তি। */
                        return F.get(fbRef(db, attPath)).then(function (snap) {
                            var fresh = snap.exists() ? snap.val() : null;
                            if (fresh && fresh.syncId === local.syncId && local.version > 0) {
                                var sameContent = !recordsDiffer(fresh.records, local.records) &&
                                    !!fresh.isCompleted === !!local.isCompleted;
                                if (sameContent && (fresh.version || 0) >= local.version) {
                                    adoptServerRecord(local, fresh);
                                    return saveLocalGuarded(local).then(function () {
                                        return publishStep(local, db, fresh);
                                    });
                                }
                            }
                            var conflictIds = null;
                            return runTx(fbRef(db, attPath), function (cur) {
                                var server = cur || fresh;
                                var m = mergeAttendanceRecords(server, local);
                                if (m.conflicts.length) {
                                    conflictIds = m.conflicts;
                                    return undefined; /* বাতিল — কারো চিহ্ন মোছা নয় */
                                }
                                conflictIds = null;
                                var done = mergeCompleted(server, local);
                                var mergedLocal = cloneObj(local);
                                mergedLocal.records = m.records;
                                mergedLocal.counts = computeCounts(m.records);
                                mergedLocal.isCompleted = done;
                                if (done && !(server && server.isCompleted) && !local.isCompleted) {
                                    mergedLocal.completedAt = Date.now();
                                    mergedLocal.completedBy = adminIdentity();
                                } else if (done && server && server.isCompleted &&
                                           local.baseIsCompleted !== false) {
                                    mergedLocal.completedAt = server.completedAt || local.completedAt;
                                    mergedLocal.completedBy = server.completedBy || local.completedBy;
                                }
                                if (!done) { mergedLocal.completedAt = 0; mergedLocal.completedBy = ''; }
                                mergedLocal.history = mergeHistory(
                                    historyFromServer(server), local.history);
                                mergedLocal.createdAt = (server && server.createdAt) || local.createdAt;
                                mergedLocal.createdBy = (server && server.createdBy) || local.createdBy;
                                var version = ((server && server.version) || 0) + 1;
                                return toFirebaseRecord(mergedLocal, version, Date.now());
                            }).then(function (txRes) {
                                if (txRes && txRes.committed) {
                                    var finalRec = txRes.snapshot && txRes.snapshot.val
                                        ? txRes.snapshot.val() : null;
                                    var finish = function (serverFinal) {
                                        adoptServerRecord(local, serverFinal);
                                        return saveLocalGuarded(local).then(function () {
                                            return publishStep(local, db, serverFinal);
                                        });
                                    };
                                    if (finalRec) return finish(finalRec);
                                    return F.get(fbRef(db, attPath)).then(function (s2) {
                                        return finish(s2.exists() ? s2.val() : fresh);
                                    });
                                }
                                /* বাতিল হয়েছে: সত্যিকারের Conflict কি না
                                   তাজা তথ্য দিয়ে আবার যাচাই; ক্যাশের পুরোনো
                                   তথ্যে বাতিল হয়ে থাকলে আবার চেষ্টা। */
                                return F.get(fbRef(db, attPath)).then(function (s3) {
                                    var serverNow = s3.exists() ? s3.val() : null;
                                    var m2 = mergeAttendanceRecords(serverNow, local);
                                    if (!m2.conflicts.length && triesLeft > 1) {
                                        return attempt(triesLeft - 1);
                                    }
                                    local.syncStatus = 'conflict';
                                    local.serverSummary = serverNow ? serverSummaryOf(serverNow) : null;
                                    return saveLocalGuarded(local).then(function () {
                                        return { ok: false, reason: 'conflict',
                                                 conflicts: m2.conflicts.length ? m2.conflicts : conflictIds,
                                                 server: local.serverSummary };
                                    });
                                });
                            });
                        });
                    };
                    return attempt(3);
                }).catch(function (e) {
                    if (local.syncStatus === 'syncing') {
                        local.syncStatus = 'failed';
                        local.lastSyncError = String(e && e.message || e);
                        return saveLocalGuarded(local).then(function () {
                            return { ok: false, reason: 'error', error: local.lastSyncError };
                        });
                    }
                    return { ok: false, reason: 'error', error: String(e && e.message || e) };
                });
            });
        });
    }

    function syncAllPending() {
        if (syncingAll) return Promise.resolve({ ok: false, reason: 'already-running' });
        syncingAll = true;
        return listLocalAttendance().then(function (all) {
            var jobs = [];
            all.forEach(function (r) {
                if (r.syncStatus === 'pending' || r.syncStatus === 'failed' ||
                    r.publishStatus === 'publish-failed' ||
                    (r.publishStatus === 'published' && !r.isCompleted)) {
                    jobs.push(r.key);
                }
            });
            var results = [];
            var chain = Promise.resolve();
            jobs.forEach(function (k) {
                chain = chain.then(function () {
                    return syncOneAttendance(k).then(function (res) {
                        results.push({ key: k, res: res });
                    });
                });
            });
            return chain.then(function () {
                return syncHolidays().then(function (hres) {
                    syncingAll = false;
                    var synced = results.filter(function (x) { return x.res.ok || x.res.synced; }).length;
                    var conflicts = results.filter(function (x) { return x.res.reason === 'conflict'; }).length;
                    var publishFailed = results.filter(function (x) {
                        return x.res.reason === 'publish-failed' || x.res.reason === 'unpublish-failed';
                    }).length;
                    return { ok: publishFailed === 0 && conflicts === 0, total: results.length,
                             synced: synced, conflicts: conflicts, publishFailed: publishFailed,
                             holidays: hres, results: results };
                });
            });
        }).catch(function (e) {
            syncingAll = false;
            return { ok: false, reason: 'error', error: String(e && e.message || e) };
        });
    }

    /* Conflict সমাধান: 'theirs' = সার্ভারেরটা রাখা, 'mine' = নিজেরটা দিয়ে বদলানো।
       'mine'-ও transaction দিয়ে, যাতে মাঝখানের নতুন লেখা হারিয়ে না যায়;
       প্রকাশ ব্যর্থ হলে ok:false (আগে সফল দেখাত)। */
    function resolveConflict(key, choice) {
        return queueLocal(key, function () {
            return idbGet('attendance', key).then(function (local) {
                if (!local) return { ok: false, reason: 'not-found' };
                if (local.syncStatus !== 'conflict') return { ok: false, reason: 'not-conflict' };
                if (!isOnline()) return { ok: false, reason: 'offline' };
                return getDb().then(function (db) {
                    var F = fbFns();
                    if (!db || !F) return { ok: false, reason: 'no-firebase' };
                    var attPath = 'attendance/' + local.date + '/' + local.classCode;
                    return F.get(fbRef(db, attPath)).then(function (snap) {
                        var server = snap.exists() ? snap.val() : null;
                        if (!server) return { ok: false, reason: 'server-gone' };
                        if (choice === 'theirs') {
                            var merged = localFromServer(server, local);
                            return saveLocalAttendance(merged).then(function () {
                                return publishStep(merged, db, server).then(function (pres) {
                                    return { ok: pres.ok, choice: 'theirs', synced: true,
                                             published: pres.published, reason: pres.reason, error: pres.error };
                                });
                            });
                        }
                        return fbFn('runTransaction').then(function (runTx) {
                            if (!runTx) return { ok: false, reason: 'no-transaction' };
                            var fresh = server;
                            return runTx(fbRef(db, attPath), function (cur) {
                                var base = cur || fresh;
                                var now = Date.now();
                                var mine = cloneObj(local);
                                mine.history = mergeHistory(historyFromServer(base), local.history).concat([{
                                    at: now, by: adminIdentity(),
                                    note: 'Conflict সমাধান: অন্য ডিভাইসের সংস্করণের ওপর নিজের হাজিরা লেখা হয়েছে।'
                                }]);
                                mine.lastChangeNote = 'Conflict সমাধান করে নিজের হাজিরা লেখা হয়েছে।';
                                mine.counts = computeCounts(mine.records);
                                return toFirebaseRecord(mine, ((base && base.version) || 0) + 1, now);
                            }).then(function (txRes) {
                                if (!txRes || !txRes.committed) {
                                    return { ok: false, reason: 'conflict' };
                                }
                                var finalRec = txRes.snapshot && txRes.snapshot.val
                                    ? txRes.snapshot.val() : null;
                                var finish = function (serverFinal) {
                                    adoptServerRecord(local, serverFinal);
                                    return saveLocalGuarded(local).then(function () {
                                        return publishStep(local, db, serverFinal).then(function (pres) {
                                            return { ok: pres.ok, choice: 'mine', synced: true,
                                                     published: pres.published, reason: pres.reason, error: pres.error };
                                        });
                                    });
                                };
                                if (finalRec) return finish(finalRec);
                                return F.get(fbRef(db, attPath)).then(function (s2) {
                                    return finish(s2.exists() ? s2.val() : fresh);
                                });
                            });
                        });
                    });
                });
            });
        });
    }

    /* সার্ভারের history (অবজেক্ট) থেকে সময়ানুসারে তালিকা। */
    function historyFromServer(server) {
        var out = [];
        var h = server && server.history;
        if (h && typeof h === 'object') {
            Object.keys(h).forEach(function (k) {
                var e = h[k];
                if (e && e.note) out.push({ at: e.at || 0, by: e.by || '', note: e.note });
            });
        }
        out.sort(function (a, b) { return a.at - b.at; });
        return out;
    }

    /* দুই history জুড়ে একই (সময়+লেখা) এন্ট্রি একবারই রাখা। */
    function mergeHistory(a, b) {
        var seen = {};
        var out = [];
        (a || []).concat(b || []).forEach(function (e) {
            if (!e) return;
            var k = (e.at || 0) + '|' + (e.note || '');
            if (seen[k]) return;
            seen[k] = true;
            out.push(e);
        });
        out.sort(function (x, y) { return (x.at || 0) - (y.at || 0); });
        return out;
    }

    /* সার্ভারের রেকর্ড থেকে লোকাল রেকর্ড বানানো (Conflict-এ 'theirs' বাছলে)। */
    function localFromServer(server, oldLocal) {
        var now = Date.now();
        return {
            key: attendanceKey(server.date, server.classCode),
            date: server.date,
            classCode: server.classCode,
            className: server.className || '',
            isBackdated: !!server.isBackdated,
            isCompleted: !!server.isCompleted,
            completedAt: server.completedAt || 0,
            completedBy: server.completedBy || '',
            version: server.version || 0,
            baseVersion: server.version || 0,
            baseUpdatedAt: server.updatedAt || 0,
            baseRecords: cloneObj(server.records || {}),
            baseIsCompleted: !!server.isCompleted,
            syncId: server.syncId || (oldLocal && oldLocal.syncId) || newSyncId(),
            counts: server.counts || computeCounts(server.records || {}),
            records: cloneObj(server.records || {}),
            createdAt: server.createdAt || now,
            updatedAt: server.updatedAt || now,
            createdBy: server.createdBy || '',
            updatedBy: server.updatedBy || '',
            lastChangeNote: server.lastChangeNote || '',
            history: historyFromServer(server),
            syncStatus: 'synced',
            publishStatus: (oldLocal && oldLocal.publishStatus) || 'not-published',
            serverSummary: null,
            lastSyncError: '',
            lastPublishError: (oldLocal && oldLocal.lastPublishError) || '',
            localUpdatedAt: now
        };
    }

    /* সার্ভার থেকে একটি দিনের হাজিরা এনে লোকালে রাখা (সম্পাদনার সময়)।
       অডিট 🔴২: আগে সার্ভারের রেকর্ড লোকালের ওপর বসে যেত — অফলাইনে
       দেওয়া খসড়া/Pending চিহ্ন নীরবে মুছে যেত। এখন লোকাল unsynced
       চিহ্ন সার্ভারের সাথে মিলিয়ে রাখা হয়; একই ছাত্রের ভিন্ন চিহ্নে
       নিজেরটা রেখে Conflict চিহ্ন দেওয়া হয়। পাবলিক কপির আসল অবস্থাও
       দেখে publishStatus মেলানো হয় (পুরোনো কপি থাকলে ব্যাজে ধরা পড়ে)। */
    function loadFromServer(dateStr, classCode) {
        if (!isOnline()) return Promise.resolve({ ok: false, reason: 'offline' });
        return queueLocal(attendanceKey(dateStr, classCode), function () {
            return getDb().then(function (db) {
                var F = fbFns();
                if (!db || !F) return { ok: false, reason: 'no-firebase' };
                return Promise.all([
                    F.get(fbRef(db, 'attendance/' + dateStr + '/' + classCode)),
                    F.get(fbRef(db, 'publicAttendance/' + dateStr + '/' + classCode))
                        .catch(function () { return null; }),
                    getLocalAttendance(dateStr, classCode)
                ]).then(function (parts) {
                    var snap = parts[0], pubSnap = parts[1], oldLocal = parts[2];
                    if (!snap.exists()) return { ok: false, reason: 'not-found' };
                    var server = snap.val();
                    var merged = localFromServer(server, oldLocal);
                    var preserved = false;
                    var conflictIds = [];
                    if (oldLocal && isDirtyLocal(oldLocal) &&
                        (recordsDiffer(oldLocal.records, server.records) ||
                         !!oldLocal.isCompleted !== !!server.isCompleted)) {
                        var m = mergeAttendanceRecords(server, oldLocal);
                        conflictIds = m.conflicts;
                        merged.records = m.records;
                        /* Conflict ছাত্রের ক্ষেত্রে নিজের চিহ্নই পর্দায়
                           থাকবে, সিদ্ধান্ত শিক্ষকের — মোছা হবে না। */
                        conflictIds.forEach(function (id) {
                            var l = (oldLocal.records || {})[id];
                            if (l && l.status) merged.records[id] = cloneObj(l);
                            else delete merged.records[id];
                        });
                        merged.counts = computeCounts(merged.records);
                        merged.isCompleted = mergeCompleted(server, oldLocal);
                        if (!merged.isCompleted) {
                            merged.completedAt = 0;
                            merged.completedBy = '';
                        } else if (!server.isCompleted && oldLocal.isCompleted) {
                            merged.completedAt = oldLocal.completedAt || merged.completedAt;
                            merged.completedBy = oldLocal.completedBy || merged.completedBy;
                        }
                        merged.history = mergeHistory(historyFromServer(server), oldLocal.history);
                        merged.syncId = oldLocal.syncId || merged.syncId;
                        merged.publishStatus = oldLocal.publishStatus || merged.publishStatus;
                        merged.lastPublishError = oldLocal.lastPublishError || '';
                        if (conflictIds.length) {
                            merged.syncStatus = 'conflict';
                            merged.serverSummary = serverSummaryOf(server);
                        } else if (!recordsDiffer(merged.records, server.records) &&
                                   merged.isCompleted === !!server.isCompleted) {
                            merged.syncStatus = 'synced';
                        } else if (oldLocal.syncStatus === 'draft' && !server.isCompleted) {
                            merged.syncStatus = 'draft';
                        } else {
                            /* সার্ভার সম্পূর্ণ/লক হলেও বাড়তি চিহ্ন Pending
                               থাকবে — Sync-এ merge হয়ে যাবে, হারাবে না। */
                            merged.syncStatus = 'pending';
                        }
                        preserved = merged.syncStatus !== 'synced';
                    }
                    /* পাবলিক অবস্থা সার্ভার থেকেই মেলানো (পড়া গেলে)। */
                    if (pubSnap) {
                        var pub = pubSnap.exists() ? pubSnap.val() : null;
                        if (pub && !merged.isCompleted) {
                            merged.publishStatus = 'publish-failed';
                            merged.lastPublishError = merged.lastPublishError ||
                                'পাবলিকে পুরোনো হাজিরা আছে — সরানো বাকি।';
                        } else if (pub && merged.isCompleted && merged.syncStatus === 'synced') {
                            merged.publishStatus = recordsDiffer(pub.records, merged.records)
                                ? 'publish-failed' : 'published';
                        } else if (!pub && merged.isCompleted && merged.syncStatus === 'synced') {
                            merged.publishStatus = 'publish-failed';
                            merged.lastPublishError = merged.lastPublishError ||
                                'সম্পূর্ণ হাজিরা পাবলিকে প্রকাশ হয়নি।';
                        } else if (!pub && !merged.isCompleted &&
                                   merged.publishStatus === 'published') {
                            merged.publishStatus = 'not-published';
                        }
                    }
                    return saveLocalAttendance(merged).then(function () {
                        return { ok: true, record: merged, preservedPending: preserved,
                                 conflict: conflictIds.length > 0, conflicts: conflictIds };
                    });
                });
            });
        });
    }

    /* সার্ভারের রেকর্ড শুধু পড়া (লোকাল না বদলিয়ে) — অন্য ডিভাইস লক করেছে কি না দেখতে। */
    function peekServerAttendance(dateStr, classCode) {
        if (!isOnline()) return Promise.resolve(null);
        return getDb().then(function (db) {
            var F = fbFns();
            if (!db || !F) return null;
            return F.get(fbRef(db, 'attendance/' + dateStr + '/' + classCode)).then(function (snap) {
                return snap.exists() ? snap.val() : null;
            });
        }).catch(function () { return null; });
    }

    /* লাইভ ওয়াচ — অন্য ডিভাইসে বদল হলে সাথে সাথে callback(serverVal); ফিরতি হয় unsubscribe function-এর Promise। */
    function watchAttendance(dateStr, classCode, cb) {
        return getDb().then(function (db) {
            var F = fbFns();
            if (!db || !F) return null;
            return fbFn('onValue').then(function (onValueFn) {
                if (!onValueFn) return null;
                try {
                    return onValueFn(fbRef(db, 'attendance/' + dateStr + '/' + classCode), function (snap) {
                        try { cb(snap.exists() ? snap.val() : null); } catch (e) {}
                    });
                } catch (e) { return null; }
            });
        }).catch(function () { return null; });
    }

    /* ---------------- ছুটির দিন ---------------- */

    function getHoliday(dateStr) { return idbGet('holidays', dateStr); }

    /* ছুটি কি এই শ্রেণির জন্য প্রযোজ্য?
       h.classes না থাকলে বা খালি থাকলে = পুরো মাদ্রাসা বন্ধ (আগের ছুটিগুলো এভাবেই কাজ করবে)।
       h.classes = ['c0'] হলে শুধু সেই শ্রেণি বন্ধ — বাকি শ্রেণির হাজিরা নেওয়া যাবে। */
    function holidayAppliesTo(h, classCode) {
        if (!h) return false;
        var c = h.classes;
        if (!c || !c.length) return true;
        if (!classCode) return true;
        return Array.prototype.indexOf.call(c, classCode) !== -1;
    }
    function normalizeHolidayClasses(list) {
        var all = Object.keys(CLASS_NAMES);
        var out = (list || []).filter(function (c) { return all.indexOf(c) !== -1; });
        out = out.filter(function (c, i) { return out.indexOf(c) === i; });
        if (!out.length || out.length >= all.length) return null;   // null = সব শ্রেণি
        return out;
    }
    function holidayPayload(rec) {
        var o = { date: rec.date, type: rec.type, note: rec.note, createdAt: rec.createdAt, createdBy: rec.createdBy };
        if (rec.classes && rec.classes.length) o.classes = rec.classes;
        return o;
    }

    function listHolidays() {
        return idbGetAll('holidays').then(function (all) {
            return all.sort(function (a, b) { return a.date < b.date ? -1 : 1; });
        });
    }

    /* পাবলিক প্যানেলের জন্য ছুটির কপি (publicSite/holidays) — আগের publicSite পাথেই, নতুন রুলস লাগবে না। ব্যর্থ হলে চুপচাপ, মূল কাজ আটকাবে না। */
    function mirrorHoliday(rec) {
        if (!rec || !rec.date) return Promise.resolve();
        return getDb().then(function (db) {
            var F = fbFns();
            if (!db || !F) return;
            var pub = { date: rec.date, type: rec.type || 'বিশেষ ছুটি', note: rec.note || '' };
            if (rec.classes && rec.classes.length) pub.classes = rec.classes;
            return F.set(fbRef(db, 'publicSite/holidays/' + rec.date), pub).then(function () { return true; });
        }).catch(function () { return false; });
    }
    function unmirrorHoliday(dateStr) {
        return getDb().then(function (db) {
            var F = fbFns();
            if (!db || !F) return false;
            return fbFn('remove').then(function (removeFn) {
                if (!removeFn) return false;
                return removeFn(fbRef(db, 'publicSite/holidays/' + dateStr))
                    .then(function () { return true; });
            });
        }).catch(function () { return false; });
    }

    /* ছুটির পাবলিক অবস্থা শিক্ষকের পছন্দমতো রাখা (🟠): আগে edit/Sync
       হলেই "পাবলিক থেকে সরানো" ছুটি আবার পাবলিক হয়ে যেত। এখন
       publicPublished === false থাকলে পাবলিক কপি সরানোই থাকে;
       নতুন ছুটিতে (পছন্দ জানা নেই) আগের মতোই প্রকাশ হয়।
       ফিরতি: true = পাবলিকে আছে, false = নেই/ব্যর্থ। */
    function applyHolidayPublicPreference(rec) {
        if (rec.publicPublished === false) {
            return unmirrorHoliday(rec.date).then(function (done) {
                return done ? 'kept-off' : 'failed';
            });
        }
        return mirrorHolidayFor(rec).then(function (done) {
            return done ? 'published' : 'failed';
        });
    }

    /* নির্দিষ্ট শ্রেণির ছুটিও পাবলিক সাইটে প্রকাশ হয় — কোন কোন শ্রেণি বন্ধ তা
       classes তালিকাসহ কপি যায়, যাতে পাবলিক প্যানেল শ্রেণি অনুযায়ী দেখাতে পারে। */
    function mirrorHolidayFor(rec) {
        return mirrorHoliday(rec);
    }

    /* attendanceHolidays-এ লেখা। পুরনো Firebase Rules-এ classes ঘর অনুমোদিত না থাকলে
       (validate false) লেখা ব্যর্থ হয় — তখন classes ছাড়া আবার চেষ্টা করা হয়, যাতে ছুটি
       pending-এ আটকে না থাকে। classes তখন এই ডিভাইসে ও পাবলিক কপিতে থাকে;
       Rules হালনাগাদ হলে পরের সংরক্ষণে সার্ভারেও যাবে। */
    function setHolidayRemote(db, F, rec) {
        return F.set(fbRef(db, 'attendanceHolidays/' + rec.date), holidayPayload(rec))
            .then(function () { return { classesOnServer: !!(rec.classes && rec.classes.length) }; })
            .catch(function (e) {
                if (!rec.classes || !rec.classes.length) throw e;
                var bare = holidayPayload(rec); delete bare.classes;
                return F.set(fbRef(db, 'attendanceHolidays/' + rec.date), bare)
                    .then(function () { return { classesOnServer: false }; });
            });
    }

    /* বাটন দিয়ে পাবলিক নিয়ন্ত্রণ: ছুটি পাবলিকে প্রকাশ / পাবলিক থেকে সরানো। */
    function publishHoliday(dateStr) {
        if (!isOnline()) return Promise.resolve({ ok: false, reason: 'offline' });
        return getHoliday(dateStr).then(function (rec) {
            if (!rec) return { ok: false, reason: 'not-found' };
            if (rec.deletePending) {
                return { ok: false, reason: 'delete-pending',
                         error: 'এই ছুটি মোছা বাকি আছে — আগে মুছুন, পাবলিক করা যাবে না।' };
            }
            return mirrorHoliday(rec).then(function (done) {
                if (!done) return { ok: false, reason: 'error', error: 'পাবলিকে প্রকাশ করা যায়নি (অনুমতি/নেট যাচাই করুন)।' };
                rec.publicPublished = true;
                return idbPut('holidays', rec).then(function () { return { ok: true }; });
            });
        });
    }
    function unpublishHoliday(dateStr) {
        if (!isOnline()) return Promise.resolve({ ok: false, reason: 'offline' });
        return getHoliday(dateStr).then(function (rec) {
            return unmirrorHoliday(dateStr).then(function (done) {
                if (!done) return { ok: false, reason: 'error', error: 'পাবলিক থেকে সরানো যায়নি (অনুমতি/নেট যাচাই করুন)।' };
                if (!rec) return { ok: true };
                /* মোছা-বাকি orphan-এর পাবলিক কপি সরলেই কাজ শেষ। */
                if (rec.deletePending) {
                    return idbDelete('holidays', dateStr).then(function () { return { ok: true }; });
                }
                rec.publicPublished = false;
                return idbPut('holidays', rec).then(function () { return { ok: true }; });
            });
        });
    }

    function saveHoliday(h) {
        return getHoliday(h.date).then(function (existing) {
            var rec = {
                date: h.date,
                type: h.type || 'বিশেষ ছুটি',
                note: h.note || '',
                createdBy: (existing && existing.createdBy) || adminIdentity(),
                createdAt: h.createdAt || (existing && existing.createdAt) || Date.now(),
                syncStatus: 'pending'
            };
            var partial = normalizeHolidayClasses(h.classes);
            if (partial) rec.classes = partial;
            /* শিক্ষকের পাবলিক পছন্দ edit-এ বদলাবে না। */
            if (existing && typeof existing.publicPublished === 'boolean') {
                rec.publicPublished = existing.publicPublished;
            }
            if (!isOnline()) {
                return idbPut('holidays', rec).then(function () {
                    return { ok: true, offline: true, publicPublished: rec.publicPublished };
                });
            }
            return getDb().then(function (db) {
                var F = fbFns();
                if (!db || !F) {
                    return idbPut('holidays', rec).then(function () {
                        return { ok: false, reason: 'no-firebase' };
                    });
                }
                var remoteInfo = null;
                return setHolidayRemote(db, F, rec).then(function (info) {
                    remoteInfo = info;
                    return applyHolidayPublicPreference(rec);
                }).then(function (pubState) {
                    if (pubState === 'failed' && rec.publicPublished === false) {
                        /* পাবলিক কপি সরানো যায়নি — Pending রেখে আবার
                           চেষ্টা হবে, সফল বলে চালানো হবে না। */
                        rec.syncStatus = 'pending';
                        return idbPut('holidays', rec).then(function () {
                            return { ok: false, reason: 'unpublish-failed',
                                     error: 'ছুটি সংরক্ষিত হয়েছে, কিন্তু পাবলিক থেকে সরানো যায়নি — পরে আবার চেষ্টা হবে।',
                                     publicPublished: true };
                        });
                    }
                    rec.syncStatus = 'synced';
                    rec.publicPublished = pubState === 'published';
                    return idbPut('holidays', rec).then(function () {
                        return { ok: true, publicPublished: rec.publicPublished,
                                 publicKeptOff: pubState === 'kept-off',
                                 classesOnServer: remoteInfo.classesOnServer };
                    });
                });
            }).catch(function (e) {
                return idbPut('holidays', rec).then(function () {
                    return { ok: false, reason: 'error', error: String(e && e.message || e) };
                });
            });
        });
    }

    function syncHolidays() {
        if (!isOnline()) return Promise.resolve({ ok: false, reason: 'offline', total: 0, synced: 0 });
        return listHolidays().then(function (all) {
            var pending = all.filter(function (h) { return h.syncStatus === 'pending'; });
            if (!pending.length) return { ok: true, total: 0, synced: 0 };
            return getDb().then(function (db) {
                var F = fbFns();
                if (!db || !F) return { ok: false, reason: 'no-firebase', total: pending.length, synced: 0 };
                var chain = Promise.resolve();
                var done = 0;
                pending.forEach(function (h) {
                    chain = chain.then(function () {
                        return setHolidayRemote(db, F, h).then(function () {
                            return applyHolidayPublicPreference(h);
                        }).then(function (pubState) {
                            if (pubState === 'failed' && h.publicPublished === false) {
                                return idbPut('holidays', h); /* Pending-ই থাকবে */
                            }
                            h.syncStatus = 'synced';
                            h.publicPublished = pubState === 'published';
                            return idbPut('holidays', h).then(function () { done++; });
                        }).catch(function () { /* পরের বার আবার চেষ্টা হবে */ });
                    });
                });
                return chain.then(function () {
                    return { ok: true, total: pending.length, synced: done };
                });
            });
        });
    }


    /* ---------------- হাজিরা মোছা (Firebase + ডিভাইস) ----------------
       items = [{date:'2026-12-01', classCode:'c1'}, ...]
       Firebase থেকে attendance ও publicAttendance — দুটোই মোছা হয়, তারপর লোকাল থেকে। */
    function deleteAttendanceItems(items) {
        items = items || [];
        if (!items.length) return Promise.resolve({ ok: true, count: 0 });
        if (!isOnline()) return Promise.resolve({ ok: false, reason: 'offline' });
        return getDb().then(function (db) {
            var F = fbFns();
            if (!db || !F) return { ok: false, reason: 'no-firebase' };
            var done = 0;
            var chain = fbFn('remove').then(function (removeFn) {
                if (!removeFn) throw new Error('Firebase remove পাওয়া যায়নি।');
                return removeFn;
            });
            items.forEach(function (it) {
                chain = chain.then(function (removeFn) {
                    var p1 = 'attendance/' + it.date + '/' + it.classCode;
                    var p2 = 'publicAttendance/' + it.date + '/' + it.classCode;
                    return removeFn(fbRef(db, p1))
                        .then(function () { return removeFn(fbRef(db, p2)); })
                        .then(function () { return idbDelete('attendance', attendanceKey(it.date, it.classCode)); })
                        .then(function () { done++; return removeFn; });
                });
            });
            return chain.then(function () { return { ok: true, count: done }; });
        }).catch(function (e) {
            return { ok: false, reason: 'error', error: String(e && e.message || e) };
        });
    }

    /* নির্দিষ্ট মাসের (১ম–শেষ তারিখ) সব হাজিরা মোছা। classCode খালি হলে সব শ্রেণি। */
    function deleteAttendanceMonth(year, month, classCode) {
        var days = new Date(year, month, 0).getDate();
        var classes = classCode ? [classCode] : ['c0', 'c1', 'c2', 'c3'];
        var items = [];
        for (var d = 1; d <= days; d++) {
            var ds = year + '-' + (month < 10 ? '0' : '') + month + '-' + (d < 10 ? '0' : '') + d;
            classes.forEach(function (c) { items.push({ date: ds, classCode: c }); });
        }
        return deleteAttendanceItems(items);
    }

    /* ছুটি মোছা শুধু অনলাইনে। পাবলিক কপি সরানো ব্যর্থ হলে লোকাল
       রেকর্ড deletePending চিহ্নসহ থেকে যায় (🟠 orphan guard) — আগে
       লোকাল মুছে যেত আর পাবলিক ছুটি চিরকাল থেকে যেত, সরানোর উপায়
       থাকত না। আবার "মুছুন" চাপলেই পুনরায় চেষ্টা হয়। */
    function deleteHoliday(dateStr) {
        if (!isOnline()) return Promise.resolve({ ok: false, reason: 'offline' });
        return getDb().then(function (db) {
            var F = fbFns();
            if (!db || !F) return { ok: false, reason: 'no-firebase' };
            return fbFn('remove').then(function (removeFn) {
                if (!removeFn) throw new Error('Firebase remove পাওয়া যায়নি।');
                return removeFn(fbRef(db, 'attendanceHolidays/' + dateStr));
            }).then(function () {
                return unmirrorHoliday(dateStr);
            }).then(function (done) {
                if (!done) {
                    return getHoliday(dateStr).then(function (rec) {
                        rec = rec || { date: dateStr, type: 'বিশেষ ছুটি', note: '',
                                       createdBy: '', createdAt: 0 };
                        rec.deletePending = true;
                        rec.publicPublished = true;
                        rec.syncStatus = 'synced'; /* pending হলে Sync আবার তৈরি করত */
                        return idbPut('holidays', rec).then(function () {
                            return { ok: false, reason: 'unpublish-failed',
                                     error: 'ছুটি মোছা হয়েছে, কিন্তু পাবলিক থেকে সরানো যায়নি — তালিকায় চিহ্ন আছে, আবার মুছুন চাপুন।' };
                        });
                    });
                }
                return idbDelete('holidays', dateStr).then(function () { return { ok: true }; });
            });
        }).catch(function (e) {
            return { ok: false, reason: 'error', error: String(e && e.message || e) };
        });
    }

    function refreshHolidaysFromServer() {
        if (!isOnline()) return Promise.resolve({ ok: false, reason: 'offline' });
        return getDb().then(function (db) {
            var F = fbFns();
            if (!db || !F) return { ok: false, reason: 'no-firebase' };
            /* পাবলিক অবস্থার আসল উৎস Firebase-এর পাবলিক কপি (publicSite/holidays) —
               ডিভাইসের নিজের চিহ্ন নয়। তাই মোবাইলে পাবলিক/সরানো হলে PC-তেও
               একই অবস্থা দেখাবে। পাবলিক কপি পড়া ব্যর্থ হলে আগের ডিভাইস-চিহ্নই থাকবে।
               রিফ্রেশে নিজে থেকে আবার পাবলিক করা হয় না (সরানো ছুটি ফিরে আসবে না)।
               🟠 Pending edit রিফ্রেশে মুছবে না: এই ডিভাইসের unsynced
               বদল সার্ভারের পুরোনো তথ্য দিয়ে ঢাকা হয় না। */
            return Promise.all([
                F.get(fbRef(db, 'attendanceHolidays')),
                F.get(fbRef(db, 'publicSite/holidays')).catch(function () { return null; }),
                listHolidays()
            ]).then(function (parts) {
                var snap = parts[0], pubSnap = parts[1], locals = parts[2];
                var all = snap.exists() ? snap.val() : {};
                var pub = pubSnap ? (pubSnap.exists() ? (pubSnap.val() || {}) : {}) : null;
                var localByDate = {};
                locals.forEach(function (h) { localByDate[h.date] = h; });
                var serverDates = {};
                Object.keys(all || {}).forEach(function (d) { serverDates[d] = true; });
                var jobs = [];
                var preservedPending = 0;
                var orphans = 0;
                /* সার্ভার থেকে মোছা ছুটি ক্যাশ থেকেও যাবে — তবে Pending
                   edit আর মোছা-বাকি (deletePending) রেকর্ড থাকবে। */
                locals.forEach(function (h) {
                    if (!serverDates[h.date] && h.syncStatus !== 'pending' && !h.deletePending &&
                        !(pub && Object.prototype.hasOwnProperty.call(pub, h.date))) {
                        jobs.push(idbDelete('holidays', h.date));
                    }
                });
                Object.keys(all || {}).forEach(function (d) {
                    var local = localByDate[d];
                    if (local && local.syncStatus === 'pending') {
                        preservedPending++;
                        return; /* নিজের unsynced edit-ই থাকবে */
                    }
                    var h = all[d] || {};
                    var rec = {
                        date: d, type: h.type || 'বিশেষ ছুটি', note: h.note || '',
                        createdBy: h.createdBy || '', createdAt: h.createdAt || 0,
                        syncStatus: 'synced'
                    };
                    var cl = normalizeHolidayClasses(h.classes ? Object.keys(h.classes).map(function (k) { return h.classes[k]; }) : null);
                    if (cl) rec.classes = cl;
                    if (local && !rec.classes && local.classes && local.classes.length) rec.classes = local.classes;
                    if (pub) {
                        rec.publicPublished = Object.prototype.hasOwnProperty.call(pub, d);
                    } else if (local && typeof local.publicPublished === 'boolean') {
                        rec.publicPublished = local.publicPublished;
                    }
                    jobs.push(idbPut('holidays', rec));
                });
                /* পাবলিকে আছে কিন্তু মূল ছুটি নেই = orphan। চুপচাপ না
                   রেখে deletePending চিহ্নসহ তালিকায় দেখানো হয়, যাতে
                   শিক্ষক মুছে/সরিয়ে ফেলতে পারেন। */
                if (pub) {
                    Object.keys(pub).forEach(function (d) {
                        if (serverDates[d]) return;
                        var local = localByDate[d];
                        if (local && local.syncStatus === 'pending') return;
                        var ph = pub[d] || {};
                        var rec = local || { date: d, createdBy: '', createdAt: 0 };
                        rec.date = d;
                        rec.type = rec.type || ph.type || 'বিশেষ ছুটি';
                        rec.note = rec.note || ph.note || '';
                        if (!rec.classes && ph.classes) {
                            var cl2 = normalizeHolidayClasses(
                                Object.keys(ph.classes).map(function (k) { return ph.classes[k]; }));
                            if (cl2) rec.classes = cl2;
                        }
                        rec.deletePending = true;
                        rec.publicPublished = true;
                        rec.syncStatus = 'synced';
                        orphans++;
                        jobs.push(idbPut('holidays', rec));
                    });
                }
                return Promise.all(jobs).then(function () {
                    return { ok: true, count: Object.keys(all || {}).length,
                             preservedPending: preservedPending, orphans: orphans };
                });
            });
        }).catch(function (e) {
            return { ok: false, reason: 'error', error: String(e && e.message || e) };
        });
    }

    /* ---------------- বাইরে ব্যবহারের জন্য ---------------- */

    window.AttDB = {
        supported: supported,
        open: openDB,
        classNames: CLASS_NAMES,
        todayStr: todayStr,
        dhakaDateStr: dhakaDateStr,
        fmtDate: fmtDate,
        isFuture: isFuture,
        isBackdated: isBackdated,
        isOnline: isOnline,
        adminIdentity: adminIdentity,
        newSyncId: newSyncId,
        syncStudents: syncStudents,
        getStudentsByClass: getStudentsByClass,
        getAllStudents: getAllStudents,
        studentRecordKey: studentRecordKey,
        newLocalRecord: newLocalRecord,
        attendanceKey: attendanceKey,
        getLocalAttendance: getLocalAttendance,
        saveLocalAttendance: saveLocalAttendance,
        updateLocalAttendance: updateLocalAttendance,
        listLocalAttendance: listLocalAttendance,
        countPending: countPending,
        computeCounts: computeCounts,
        allMarked: allMarked,
        syncOneAttendance: syncOneAttendance,
        syncAllPending: syncAllPending,
        resolveConflict: resolveConflict,
        loadFromServer: loadFromServer,
        peekServerAttendance: peekServerAttendance,
        watchAttendance: watchAttendance,
        unpublishStep: unpublishStep,
        getHoliday: getHoliday,
        holidayAppliesTo: holidayAppliesTo,
        listHolidays: listHolidays,
        saveHoliday: saveHoliday,
        syncHolidays: syncHolidays,
        deleteHoliday: deleteHoliday,
        publishHoliday: publishHoliday,
        unpublishHoliday: unpublishHoliday,
        deleteAttendanceItems: deleteAttendanceItems,
        deleteAttendanceMonth: deleteAttendanceMonth,
        refreshHolidaysFromServer: refreshHolidaysFromServer
    };
})();