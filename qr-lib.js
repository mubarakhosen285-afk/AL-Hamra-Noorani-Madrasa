/* =====================================================================
   qr-lib.js — QR হাজিরা: টোকেন ও হাজিরা বসানোর যুক্তি (Admin only)
   • QR-এ শুধু গোপন টোকেন থাকে: AHNM-QR-<random> — ব্যক্তিগত তথ্য নয়।
   • টোকেন থাকে Firebase madrasaData/qrTokens/<token>-এ (Admin-only,
     Rules বদল লাগে না)। ডিভাইসে IndexedDB meta-তে ক্যাশ থাকে অফলাইনের জন্য।
   • হাজিরা বসে বিদ্যমান একই রেকর্ডে (attendance/<তারিখ>/<শ্রেণি>),
     AttDB-এর IndexedDB + Sync/Conflict ব্যবস্থা দিয়েই।
   ===================================================================== */
(function (global) {
    'use strict';

    var PREFIX = 'AHNM-QR-';
    var TOKEN_RE = /^AHNM-QR-[A-Za-z0-9]{16,40}$/;

    function randomToken() {
        var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
        var out = '';
        var buf = new Uint8Array(24);
        if (global.crypto && global.crypto.getRandomValues) {
            global.crypto.getRandomValues(buf);
        } else {
            for (var i = 0; i < buf.length; i++) buf[i] = Math.floor(Math.random() * 256);
        }
        for (var j = 0; j < buf.length; j++) out += chars[buf[j] % chars.length];
        return PREFIX + out;
    }

    /* স্ক্যান করা লেখা থেকে টোকেন বের করা। অন্য QR হলে null। */
    function parseToken(text) {
        if (!text) return null;
        var t = String(text).trim();
        return TOKEN_RE.test(t) ? t : null;
    }

    /* ---------- টোকেন ক্যাশ (IndexedDB meta, attendance DB-তেই) ---------- */
    var memCache = null; /* {tokens:{}, cachedAt} */

    function idbMeta(mode, op) {
        return new Promise(function (resolve, reject) {
            var req;
            try { req = indexedDB.open('alhamra-attendance-v1', 1); }
            catch (e) { reject(e); return; }
            req.onsuccess = function (ev) {
                var db = ev.target.result;
                try {
                    var t = db.transaction('meta', mode);
                    var r = op(t.objectStore('meta'));
                    r.onsuccess = function (e2) { resolve(e2.target.result); };
                    r.onerror = function (e2) { reject(e2.target.error); };
                } catch (e) { reject(e); }
            };
            req.onerror = function (ev) { reject(ev.target.error); };
        });
    }

    function loadTokenCache() {
        if (memCache) return Promise.resolve(memCache);
        if (typeof indexedDB === 'undefined') {
            memCache = { tokens: {}, cachedAt: 0 };
            return Promise.resolve(memCache);
        }
        return idbMeta('readonly', function (s) { return s.get('qrTokensCache'); })
            .then(function (row) {
                memCache = (row && row.v && row.v.tokens) ? row.v : { tokens: {}, cachedAt: 0 };
                return memCache;
            })
            .catch(function () {
                memCache = { tokens: {}, cachedAt: 0 };
                return memCache;
            });
    }

    function saveTokenCache(cache) {
        memCache = cache;
        if (typeof indexedDB === 'undefined') return Promise.resolve(cache);
        return idbMeta('readwrite', function (s) {
            return s.put({ k: 'qrTokensCache', v: cache });
        }).then(function () { return cache; }).catch(function () { return cache; });
    }

    /* fb = { get(path)->Promise<val|null>, set(path,val), update(path,obj) } */
    function refreshTokens(fb) {
        return fb.get('madrasaData/qrTokens').then(function (val) {
            var cache = { tokens: val || {}, cachedAt: Date.now() };
            return saveTokenCache(cache);
        });
    }

    function activeTokenFor(cache, studentKey) {
        var found = null;
        Object.keys(cache.tokens || {}).forEach(function (tok) {
            var r = cache.tokens[tok];
            if (r && r.active && r.studentKey === studentKey) found = tok;
        });
        return found;
    }

    /* ছাত্রের সক্রিয় টোকেন থাকলে সেটাই, না থাকলে নতুন তৈরি করে Firebase-এ সেভ।
       student = AttDB ক্যাশের ছাত্র {id, studentUid, code, roll, name} */
    function ensureToken(fb, student) {
        return loadTokenCache().then(function (cache) {
            var existing = activeTokenFor(cache, student.id);
            if (existing) return { token: existing, created: false };
            var token = randomToken();
            var rec = {
                studentUid: student.studentUid || '',
                studentKey: student.id,
                classCode: student.code,
                active: true,
                createdAt: Date.now()
            };
            return fb.set('madrasaData/qrTokens/' + token, rec).then(function () {
                cache.tokens[token] = rec;
                cache.cachedAt = Date.now();
                return saveTokenCache(cache).then(function () {
                    return { token: token, created: true };
                });
            });
        });
    }

    /* কার্ড বাতিল (active:false) — পুরোনো কার্ড আর কাজ করবে না। */
    function revokeToken(fb, token) {
        return fb.update('madrasaData/qrTokens/' + token, { active: false }).then(function () {
            return loadTokenCache().then(function (cache) {
                if (cache.tokens[token]) cache.tokens[token].active = false;
                return saveTokenCache(cache);
            });
        });
    }

    /* বাতিল + নতুন টোকেন (কার্ড হারালে)। */
    function reissueToken(fb, student) {
        return loadTokenCache().then(function (cache) {
            var old = activeTokenFor(cache, student.id);
            var chain = old ? revokeToken(fb, old) : Promise.resolve();
            return chain.then(function () { return ensureToken(fb, student); });
        });
    }

    /* টোকেন -> {state:'ok'|'revoked'|'unknown', record} */
    function resolveToken(token) {
        return loadTokenCache().then(function (cache) {
            var rec = cache.tokens[token];
            if (!rec) return { state: 'unknown', record: null };
            if (!rec.active) return { state: 'revoked', record: rec };
            return { state: 'ok', record: rec };
        });
    }

    /* ---------- হাজিরা বসানো (বিদ্যমান রেকর্ডেই) ---------- */
    /* student = AttDB ক্যাশের ছাত্র। ফিরতি:
       {result:'present'|'duplicate'|'already-marked'|'locked'|'holiday', record, existingStatus} */
    function markPresent(AttDB, student) {
        var dateStr = AttDB.todayStr();
        var classCode = student.code;
        var id = student.studentUid || student.id;
        return AttDB.getHoliday(dateStr).then(function (holiday) {
            if (holiday && AttDB.holidayAppliesTo(holiday, classCode)) {
                return { result: 'holiday', holiday: holiday };
            }
            return AttDB.getLocalAttendance(dateStr, classCode).then(function (local) {
                var prepare = Promise.resolve(local);
                if (AttDB.isOnline() && AttDB.peekServerAttendance) {
                    prepare = AttDB.peekServerAttendance(dateStr, classCode).then(function (server) {
                        if (server && server.isCompleted && !(local && local.isCompleted)) {
                            return { __locked: true };
                        }
                        var dirty = local && ['pending', 'failed', 'conflict', 'syncing', 'draft']
                            .indexOf(local.syncStatus) >= 0 &&
                            local.records && Object.keys(local.records).length > 0;
                        if (server && !dirty &&
                            (!local || (server.version || 0) !== (local.baseVersion || 0))) {
                            return AttDB.loadFromServer(dateStr, classCode).then(function (res) {
                                return res.ok ? res.record : local;
                            }).catch(function () { return local; });
                        }
                        return local;
                    }).catch(function () { return local; });
                }
                return prepare.then(function (rec) {
                    if (rec && rec.__locked) return { result: 'locked' };
                    if (!rec) rec = AttDB.newLocalRecord(dateStr, classCode);
                    if (rec.isCompleted) return { result: 'locked', record: rec };
                    var existing = rec.records[id];
                    if (existing && existing.status === 'present') {
                        return { result: 'duplicate', record: rec, existingStatus: 'present' };
                    }
                    if (existing && existing.status) {
                        return { result: 'already-marked', record: rec, existingStatus: existing.status };
                    }
                    rec.records[id] = {
                        id: id,
                        studentUid: student.studentUid || '',
                        roll: student.roll,
                        name: student.name,
                        status: 'present'
                    };
                    rec.counts = AttDB.computeCounts(rec.records);
                    rec.updatedAt = Date.now();
                    rec.updatedBy = AttDB.adminIdentity();
                    /* pending: বিদ্যমান Sync ব্যবস্থা নেট পেলেই Firebase-এ পাঠাবে।
                       শিক্ষক হাজিরা খাতা খুললে এই লোকাল রেকর্ডই দেখবেন (dirty)। */
                    rec.syncStatus = 'pending';
                    return AttDB.saveLocalAttendance(rec).then(function () {
                        return { result: 'present', record: rec };
                    });
                });
            });
        });
    }

    global.QRAtt = {
        PREFIX: PREFIX,
        randomToken: randomToken,
        parseToken: parseToken,
        loadTokenCache: loadTokenCache,
        saveTokenCache: saveTokenCache,
        refreshTokens: refreshTokens,
        activeTokenFor: activeTokenFor,
        ensureToken: ensureToken,
        revokeToken: revokeToken,
        reissueToken: reissueToken,
        resolveToken: resolveToken,
        markPresent: markPresent,
        _resetMemCache: function () { memCache = null; }
    };
})(typeof window !== 'undefined' ? window : globalThis);
