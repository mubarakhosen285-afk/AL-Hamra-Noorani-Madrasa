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
                    r.syncStatus === 'conflict' || r.publishStatus === 'publish-failed') n++;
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

    /* শুধু প্রকাশের ধাপ (attendance Sync সফল হওয়ার পর)। */
    function publishStep(local, db) {
        var F = fbFns();
        if (!local.isCompleted) {
            /* আগে প্রকাশিত হয়ে থাকলে আনলক/বাতিলের পর পাবলিক কপিও সরাতে হবে। */
            if (local.publishStatus === 'published' || local.publishStatus === 'publish-failed') {
                if (!F) {
                    local.publishStatus = 'publish-failed';
                    return saveLocalAttendance(local).then(function () {
                        return { ok: true, published: false, reason: 'publish-failed' };
                    });
                }
                return F.remove(fbRef(db, 'publicAttendance/' + local.date + '/' + local.classCode))
                    .then(function () {
                        local.publishStatus = 'not-published';
                        local.lastPublishError = '';
                        return saveLocalAttendance(local).then(function () {
                            return { ok: true, published: false, reason: 'unpublished' };
                        });
                    })
                    .catch(function (e) {
                        local.publishStatus = 'publish-failed';
                        local.lastPublishError = String(e && e.message || e);
                        return saveLocalAttendance(local).then(function () {
                            return { ok: true, published: false, reason: 'publish-failed', error: local.lastPublishError };
                        });
                    });
            }
            local.publishStatus = 'not-published';
            return saveLocalAttendance(local).then(function () {
                return { ok: true, published: false, reason: 'not-completed' };
            });
        }
        local.publishStatus = 'publishing';
        return saveLocalAttendance(local).then(function () {
            var now = Date.now();
            return F.set(
                fbRef(db, 'publicAttendance/' + local.date + '/' + local.classCode),
                publicSnapshot(local, now)
            ).then(function () {
                local.publishStatus = 'published';
                local.lastPublishError = '';
                return saveLocalAttendance(local).then(function () {
                    return { ok: true, published: true };
                });
            }).catch(function (e) {
                local.publishStatus = 'publish-failed';
                local.lastPublishError = String(e && e.message || e);
                return saveLocalAttendance(local).then(function () {
                    return { ok: true, published: false, reason: 'publish-failed', error: local.lastPublishError };
                });
            });
        });
    }

    /* প্রকাশিত রেকর্ড আনলক করলে পাবলিক কপিও সরিয়ে দেওয়া হয়। */
    function unpublishStep(local, db) {
        var F = fbFns();
        if (local.publishStatus !== 'published' && local.publishStatus !== 'publish-failed') {
            local.publishStatus = 'not-published';
            return saveLocalAttendance(local).then(function () { return { ok: true }; });
        }
        return F.remove(fbRef(db, 'publicAttendance/' + local.date + '/' + local.classCode))
            .then(function () {
                local.publishStatus = 'not-published';
                local.lastPublishError = '';
                return saveLocalAttendance(local).then(function () { return { ok: true }; });
            })
            .catch(function (e) {
                local.publishStatus = 'publish-failed';
                local.lastPublishError = String(e && e.message || e);
                return saveLocalAttendance(local).then(function () {
                    return { ok: false, reason: 'unpublish-failed', error: local.lastPublishError };
                });
            });
    }

    function syncOneAttendance(key, opts) {
        opts = opts || {};
        return idbGet('attendance', key).then(function (local) {
            if (!local) return { ok: false, reason: 'not-found' };
            if (local.syncStatus === 'draft') return { ok: false, reason: 'draft' };
            if (local.syncStatus === 'synced' && local.publishStatus !== 'publish-failed') {
                return { ok: true, already: true };
            }
            if (!isOnline()) return { ok: false, reason: 'offline' };
            return getDb().then(function (db) {
                var F = fbFns();
                if (!db || !F) return { ok: false, reason: 'no-firebase' };
                /* শুধু প্রকাশ আবার চেষ্টা: attendance আগেই Sync হয়েছে। */
                if (local.syncStatus === 'synced' && local.publishStatus === 'publish-failed') {
                    return publishStep(local, db);
                }
                local.syncStatus = 'syncing';
                return saveLocalAttendance(local).then(function () {
                    return F.get(fbRef(db, 'attendance/' + local.date + '/' + local.classCode));
                }).then(function (snap) {
                    var server = snap.exists() ? snap.val() : null;
                    if (server) {
                        /* আগের Sync-এর লেখা সার্ভারে পৌঁছে গেছে, শুধু লোকাল
                           চিহ্ন হারিয়েছে (নেট ছিঁড়ে গিয়েছিল) — একই syncId ও
                           একই বিষয়বস্তু হলে সেটাই আমার লেখা, Conflict নয়। */
                        if (server.syncId === local.syncId && local.version > 0) {
                            var sameContent = JSON.stringify(server.records || {}) === JSON.stringify(local.records || {}) &&
                                JSON.stringify(server.counts || {}) === JSON.stringify(local.counts || {}) &&
                                !!server.isCompleted === !!local.isCompleted;
                            if (sameContent && server.version >= local.version) {
                                local.version = server.version;
                                local.syncStatus = 'synced';
                                local.baseVersion = server.version;
                                local.baseUpdatedAt = server.updatedAt || 0;
                                local.serverSummary = null;
                                return saveLocalAttendance(local).then(function () {
                                    return publishStep(local, db);
                                });
                            }
                        }
                        /* অন্য ডিভাইসে বদলে গেছে — নীরবে লেখা যাবে না। */
                        if (server.version !== local.baseVersion || server.updatedAt !== local.baseUpdatedAt) {
                            local.syncStatus = 'conflict';
                            local.serverSummary = {
                                version: server.version,
                                updatedBy: server.updatedBy || '',
                                updatedAt: server.updatedAt || 0,
                                counts: server.counts || null,
                                isCompleted: !!server.isCompleted
                            };
                            return saveLocalAttendance(local).then(function () {
                                return { ok: false, reason: 'conflict', server: local.serverSummary };
                            });
                        }
                    }
                    var now = Date.now();
                    var version = (server ? (server.version || 0) : 0) + 1;
                    return F.set(
                        fbRef(db, 'attendance/' + local.date + '/' + local.classCode),
                        toFirebaseRecord(local, version, now)
                    ).then(function () {
                        local.version = version;
                        local.baseVersion = version;
                        local.baseUpdatedAt = now;
                        local.updatedAt = now;
                        local.syncStatus = 'synced';
                        local.serverSummary = null;
                        local.lastSyncError = '';
                        return saveLocalAttendance(local).then(function () {
                            return publishStep(local, db);
                        });
                    });
                }).catch(function (e) {
                    if (local.syncStatus === 'syncing') {
                        local.syncStatus = 'failed';
                        local.lastSyncError = String(e && e.message || e);
                        return saveLocalAttendance(local).then(function () {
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
                    (r.syncStatus === 'synced' && r.publishStatus === 'publish-failed')) {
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
                    var synced = results.filter(function (x) { return x.res.ok; }).length;
                    var conflicts = results.filter(function (x) { return x.res.reason === 'conflict'; }).length;
                    return { ok: true, total: results.length, synced: synced, conflicts: conflicts, holidays: hres, results: results };
                });
            });
        }).catch(function (e) {
            syncingAll = false;
            return { ok: false, reason: 'error', error: String(e && e.message || e) };
        });
    }

    /* Conflict সমাধান: 'theirs' = সার্ভারেরটা রাখা, 'mine' = নিজেরটা দিয়ে বদলানো। */
    function resolveConflict(key, choice) {
        return idbGet('attendance', key).then(function (local) {
            if (!local) return { ok: false, reason: 'not-found' };
            if (local.syncStatus !== 'conflict') return { ok: false, reason: 'not-conflict' };
            if (!isOnline()) return { ok: false, reason: 'offline' };
            return getDb().then(function (db) {
                var F = fbFns();
                if (!db || !F) return { ok: false, reason: 'no-firebase' };
                return F.get(fbRef(db, 'attendance/' + local.date + '/' + local.classCode))
                    .then(function (snap) {
                        var server = snap.exists() ? snap.val() : null;
                        if (!server) return { ok: false, reason: 'server-gone' };
                        if (choice === 'theirs') {
                            var merged = localFromServer(server, local);
                            return saveLocalAttendance(merged).then(function () {
                                return publishStep(merged, db).then(function (pres) {
                                    return { ok: true, choice: 'theirs', published: pres.published };
                                });
                            });
                        }
                        /* 'mine': জোর করে লেখা — ইতিহাসে লেখা থাকে। */
                        var now = Date.now();
                        var version = (server.version || 0) + 1;
                        local.history = mergeHistory(historyFromServer(server), local.history).concat([{
                            at: now, by: adminIdentity(),
                            note: 'Conflict সমাধান: অন্য ডিভাইসের সংস্করণের ওপর নিজের হাজিরা লেখা হয়েছে।'
                        }]);
                        local.lastChangeNote = 'Conflict সমাধান করে নিজের হাজিরা লেখা হয়েছে।';
                        return F.set(
                            fbRef(db, 'attendance/' + local.date + '/' + local.classCode),
                            toFirebaseRecord(local, version, now)
                        ).then(function () {
                            local.version = version;
                            local.baseVersion = version;
                            local.baseUpdatedAt = now;
                            local.updatedAt = now;
                            local.syncStatus = 'synced';
                            local.serverSummary = null;
                            local.lastSyncError = '';
                            return saveLocalAttendance(local).then(function () {
                                return publishStep(local, db).then(function (pres) {
                                    return { ok: true, choice: 'mine', published: pres.published };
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
            syncId: server.syncId || (oldLocal && oldLocal.syncId) || newSyncId(),
            counts: server.counts || { total: 0, present: 0, absent: 0, leave: 0 },
            records: server.records || {},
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
            lastPublishError: '',
            localUpdatedAt: now
        };
    }

    /* সার্ভার থেকে একটি দিনের হাজিরা এনে লোকালে রাখা (সম্পাদনার সময়)। */
    function loadFromServer(dateStr, classCode) {
        if (!isOnline()) return Promise.resolve({ ok: false, reason: 'offline' });
        return getDb().then(function (db) {
            var F = fbFns();
            if (!db || !F) return { ok: false, reason: 'no-firebase' };
            return F.get(fbRef(db, 'attendance/' + dateStr + '/' + classCode)).then(function (snap) {
                if (!snap.exists()) return { ok: false, reason: 'not-found' };
                var server = snap.val();
                return getLocalAttendance(dateStr, classCode).then(function (oldLocal) {
                    var merged = localFromServer(server, oldLocal);
                    return saveLocalAttendance(merged).then(function () {
                        return { ok: true, record: merged };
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
            if (!db || !F || !F.onValue) return null;
            try {
                return F.onValue(fbRef(db, 'attendance/' + dateStr + '/' + classCode), function (snap) {
                    try { cb(snap.exists() ? snap.val() : null); } catch (e) {}
                });
            } catch (e) { return null; }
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
            if (!db || !F) return;
            return F.remove(fbRef(db, 'publicSite/holidays/' + dateStr)).then(function () { return true; });
        }).catch(function () { return false; });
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
                rec.publicPublished = false;
                return idbPut('holidays', rec).then(function () { return { ok: true }; });
            });
        });
    }

    function saveHoliday(h) {
        var rec = {
            date: h.date,
            type: h.type || 'বিশেষ ছুটি',
            note: h.note || '',
            createdBy: adminIdentity(),
            createdAt: h.createdAt || Date.now(),
            syncStatus: 'pending'
        };
        var partial = normalizeHolidayClasses(h.classes);
        if (partial) rec.classes = partial;
        if (!isOnline()) {
            return idbPut('holidays', rec).then(function () {
                return { ok: true, offline: true };
            });
        }
        return getDb().then(function (db) {
            var F = fbFns();
            if (!db || !F) return idbPut('holidays', rec).then(function () { return { ok: false, reason: 'no-firebase' }; });
            var remoteInfo = null;
            return setHolidayRemote(db, F, rec).then(function (info) {
                remoteInfo = info;
                return mirrorHolidayFor(rec);
            }).then(function (published) {
                rec.syncStatus = 'synced';
                rec.publicPublished = !!published;
                return idbPut('holidays', rec).then(function () {
                    return { ok: true, publicPublished: rec.publicPublished, classesOnServer: remoteInfo.classesOnServer };
                });
            });
        }).catch(function (e) {
            return idbPut('holidays', rec).then(function () {
                return { ok: false, reason: 'error', error: String(e && e.message || e) };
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
                            return mirrorHolidayFor(h);
                        }).then(function (published) {
                            h.syncStatus = 'synced';
                            h.publicPublished = !!published;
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
            var chain = Promise.resolve();
            items.forEach(function (it) {
                chain = chain.then(function () {
                    var p1 = 'attendance/' + it.date + '/' + it.classCode;
                    var p2 = 'publicAttendance/' + it.date + '/' + it.classCode;
                    return F.remove(fbRef(db, p1))
                        .then(function () { return F.remove(fbRef(db, p2)); })
                        .then(function () { return idbDelete('attendance', attendanceKey(it.date, it.classCode)); })
                        .then(function () { done++; });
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

    /* ছুটি মোছা শুধু অনলাইনে (Firebase থেকে মোছা নিশ্চিত হওয়ার পর লোকাল থেকে মোছা হয়)। */
    function deleteHoliday(dateStr) {
        if (!isOnline()) return Promise.resolve({ ok: false, reason: 'offline' });
        return getDb().then(function (db) {
            var F = fbFns();
            if (!db || !F) return { ok: false, reason: 'no-firebase' };
            return F.remove(fbRef(db, 'attendanceHolidays/' + dateStr)).then(function () {
                return unmirrorHoliday(dateStr);
            }).then(function () {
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
               রিফ্রেশে নিজে থেকে আবার পাবলিক করা হয় না (সরানো ছুটি ফিরে আসবে না)। */
            return Promise.all([
                F.get(fbRef(db, 'attendanceHolidays')),
                F.get(fbRef(db, 'publicSite/holidays')).catch(function () { return null; })
            ]).then(function (snaps) {
                var snap = snaps[0], pubSnap = snaps[1];
                var all = snap.exists() ? snap.val() : {};
                var pub = pubSnap ? (pubSnap.exists() ? (pubSnap.val() || {}) : {}) : null;
                /* সার্ভারই আসল উৎস: সার্ভার থেকে মোছা ছুটি এই ডিভাইসের পুরোনো
                   ক্যাশ থেকেও মুছতে হবে, নইলে এক ডিভাইসে ছুটি আর অন্য
                   ডিভাইসে খোলা দেখায়। তবে অফলাইনে দেওয়া Pending ছুটি
                   (এখনো Sync হয়নি) মোছা হবে না। */
                var serverDates = {};
                Object.keys(all || {}).forEach(function (d) { serverDates[d] = true; });
                var staleP = listHolidays().then(function (locals) {
                    var dels = locals.filter(function (h) {
                        return !serverDates[h.date] && h.syncStatus !== 'pending';
                    }).map(function (h) { return idbDelete('holidays', h.date); });
                    return Promise.all(dels).then(function () { return dels.length; });
                }).catch(function () { return 0; });
                var jobs = Object.keys(all || {}).map(function (d) {
                    var h = all[d] || {};
                    var rec = {
                        date: d, type: h.type || 'বিশেষ ছুটি', note: h.note || '',
                        createdBy: h.createdBy || '', createdAt: h.createdAt || 0,
                        syncStatus: 'synced'
                    };
                    var cl = normalizeHolidayClasses(h.classes ? Object.keys(h.classes).map(function (k) { return h.classes[k]; }) : null);
                    if (cl) rec.classes = cl;
                    return getHoliday(d).then(function (local) {
                        if (local && !rec.classes && local.classes && local.classes.length) rec.classes = local.classes;
                        if (pub) {
                            rec.publicPublished = Object.prototype.hasOwnProperty.call(pub, d);
                        } else if (local && typeof local.publicPublished === 'boolean') {
                            rec.publicPublished = local.publicPublished;
                        }
                        return idbPut('holidays', rec);
                    });
                });
                return Promise.all([Promise.all(jobs), staleP]).then(function (r) { return { ok: true, count: jobs.length, removedStale: r[1] }; });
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