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

    /* fb = { get(path)->Promise<val|null>, set(path,val), update(path,obj) }
       transaction থাকলে fb.transaction(path, fn) ব্যবহার হয়; না থাকলে
       window.firebaseFns.runTransaction, সেটাও না থাকলে (QR পেজে শুধু
       ref/get/set/update দেওয়া আছে) একই Firebase মডিউল এখান থেকে
       import করে নেওয়া হয় — অন্য ফাইল ছোঁয়া লাগে না। */

    /* টোকেনের কাজ একটার পর একটা — একসাথে ensure/reissue/refresh হলে
       ক্যাশ একটা আরেকটাকে ঢেকে দিত। */
    var tokenQueue = Promise.resolve();
    function queueToken(fn) {
        var run = tokenQueue.then(fn, fn);
        tokenQueue = run.then(function () {}, function () {});
        return run;
    }

    var fbModPromise = null;
    function fbTransaction(fb, path, updateFn) {
        if (fb && typeof fb.transaction === 'function') {
            return fb.transaction(path, updateFn);
        }
        var F = global.firebaseFns;
        var db = global.firebaseDb;
        if (F && typeof F.runTransaction === 'function' && db) {
            return F.runTransaction(F.ref(db, path), updateFn);
        }
        if (!db) return Promise.resolve(null);
        if (!fbModPromise) {
            try {
                fbModPromise = import('https://www.gstatic.com/firebasejs/12.17.1/firebase-database.js');
            } catch (e) { fbModPromise = Promise.reject(e); }
        }
        return fbModPromise.then(function (m) {
            if (!m || typeof m.runTransaction !== 'function') return null;
            var refFn = (F && F.ref) || m.ref;
            return m.runTransaction(refFn(db, path), updateFn);
        }).catch(function () { return null; });
    }

    function refreshTokensInner(fb) {
        return fb.get('madrasaData/qrTokens').then(function (val) {
            var cache = { tokens: val || {}, cachedAt: Date.now() };
            return saveTokenCache(cache);
        });
    }

    function refreshTokens(fb) {
        return queueToken(function () { return refreshTokensInner(fb); });
    }

    /* ছাত্রের পরিচয়: studentUid-ই স্থায়ী (শ্রেণি/রোল বদলালে studentKey
       বদলে যায়, uid বদলায় না — অডিট 🔴৫)। দুই পক্ষেই uid থাকলে শুধু
       uid মিললেই একই ছাত্র; পুরোনো টোকেনে uid না থাকলে studentKey। */
    function tokenBelongsTo(rec, student) {
        if (!rec || !student) return false;
        var uid = typeof student === 'string' ? '' : (student.studentUid || '');
        var key = typeof student === 'string' ? student : (student.id || '');
        if (rec.studentUid && uid) return rec.studentUid === uid;
        return !!key && rec.studentKey === key;
    }

    function activeTokensFor(cache, student) {
        var out = [];
        Object.keys((cache && cache.tokens) || {}).forEach(function (tok) {
            var r = cache.tokens[tok];
            if (r && r.active && tokenBelongsTo(r, student)) out.push(tok);
        });
        out.sort(function (a, b) {
            return ((cache.tokens[a].createdAt || 0) - (cache.tokens[b].createdAt || 0));
        });
        return out;
    }

    /* student হতে পারে studentKey (পুরোনো ডাক, qr-cards) বা ছাত্র অবজেক্ট। */
    function activeTokenFor(cache, student) {
        var all = activeTokensFor(cache, student);
        return all.length ? all[0] : null;
    }

    function newTokenRecord(student) {
        return {
            studentUid: student.studentUid || '',
            studentKey: student.id,
            classCode: student.code,
            active: true,
            createdAt: Date.now()
        };
    }

    /* ক্যাশের বাইরে সার্ভারের তাজা অবস্থা নেওয়ার চেষ্টা; ব্যর্থ হলে
       (অফলাইন) ক্যাশ দিয়েই চলবে। */
    function freshCache(fb) {
        return refreshTokensInner(fb).catch(function () { return loadTokenCache(); });
    }

    /* ছাত্রের সক্রিয় টোকেন থাকলে সেটাই, না থাকলে নতুন — একজনের
       দুটো সক্রিয় কার্ড হবে না। শ্রেণি/রোল বদলে থাকলে একই কার্ডের
       studentKey/classCode হালনাগাদ হয়, নতুন কার্ড তৈরি হয় না।
       student = AttDB ক্যাশের ছাত্র {id, studentUid, code, roll, name} */
    function ensureToken(fb, student) {
        return queueToken(function () {
            return freshCache(fb).then(function (cache) {
                var actives = activeTokensFor(cache, student);
                if (actives.length) {
                    var keep = actives[0];
                    var rec = cache.tokens[keep];
                    var jobs = [];
                    /* আগে থেকে দুটো সক্রিয় থাকলে বাড়তিগুলো বাতিল। */
                    actives.slice(1).forEach(function (tok) {
                        jobs.push(fb.update('madrasaData/qrTokens/' + tok, { active: false })
                            .then(function () { cache.tokens[tok].active = false; }));
                    });
                    if (rec.studentKey !== student.id || rec.classCode !== student.code ||
                        (!rec.studentUid && student.studentUid)) {
                        var patch = { studentKey: student.id, classCode: student.code };
                        if (student.studentUid) patch.studentUid = student.studentUid;
                        jobs.push(fb.update('madrasaData/qrTokens/' + keep, patch)
                            .then(function () {
                                Object.keys(patch).forEach(function (k) { rec[k] = patch[k]; });
                            }));
                    }
                    return Promise.all(jobs).then(function () {
                        return saveTokenCache(cache).then(function () {
                            return { token: keep, created: false };
                        });
                    });
                }
                var token = randomToken();
                var newRec = newTokenRecord(student);
                /* দুই ডিভাইস একসাথে কার্ড বানালে transaction-এর ভেতরে
                   দেখা হয় এরই মধ্যে সক্রিয় কার্ড হয়েছে কি না — হলে
                   নতুনটা বসে না, আগেরটাই ফেরত যায়। */
                return fbTransaction(fb, 'madrasaData/qrTokens', function (cur) {
                    var tokens = cur ? JSON.parse(JSON.stringify(cur)) : {};
                    var existing = activeTokensFor({ tokens: tokens }, student);
                    if (existing.length) return tokens; /* বদল নয় */
                    tokens[token] = newRec;
                    return tokens;
                }).then(function (txRes) {
                    if (txRes && txRes.committed) {
                        var finalTokens = (txRes.snapshot && txRes.snapshot.val &&
                            txRes.snapshot.val()) || null;
                        if (finalTokens) {
                            var act = activeTokensFor({ tokens: finalTokens }, student);
                            return saveTokenCache({ tokens: finalTokens, cachedAt: Date.now() })
                                .then(function () {
                                    return { token: act[0] || token, created: act[0] === token };
                                });
                        }
                        cache.tokens[token] = newRec;
                        return saveTokenCache(cache).then(function () {
                            return { token: token, created: true };
                        });
                    }
                    if (txRes) {
                        /* বাতিল হয়েছে — তাজা অবস্থা দেখে সিদ্ধান্ত। */
                        return freshCache(fb).then(function (c2) {
                            var act2 = activeTokensFor(c2, student);
                            if (act2.length) return { token: act2[0], created: false };
                            throw new Error('QR কার্ড তৈরি করা যায়নি — আবার চেষ্টা করুন।');
                        });
                    }
                    /* Transaction পাওয়া যায়নি (অফলাইন/পুরোনো fb):
                       আগের পদ্ধতিতে বসিয়ে, পরে বাড়তি থাকলে বাতিল। */
                    return fb.set('madrasaData/qrTokens/' + token, newRec).then(function () {
                        return freshCache(fb).then(function (c3) {
                            var act3 = activeTokensFor(c3, student);
                            var keep3 = act3[0] || token;
                            var extra = act3.filter(function (t) { return t !== keep3; });
                            return Promise.all(extra.map(function (tok) {
                                return fb.update('madrasaData/qrTokens/' + tok, { active: false })
                                    .then(function () { if (c3.tokens[tok]) c3.tokens[tok].active = false; });
                            })).then(function () {
                                return saveTokenCache(c3).then(function () {
                                    return { token: keep3, created: keep3 === token };
                                });
                            });
                        });
                    });
                });
            });
        });
    }

    /* কার্ড বাতিল (active:false) — পুরোনো কার্ড আর কাজ করবে না। */
    function revokeToken(fb, token) {
        return queueToken(function () {
            return fb.update('madrasaData/qrTokens/' + token, { active: false }).then(function () {
                return loadTokenCache().then(function (cache) {
                    if (cache.tokens[token]) cache.tokens[token].active = false;
                    return saveTokenCache(cache);
                });
            });
        });
    }

    /* বাতিল + নতুন টোকেন (কার্ড হারালে)। অডিট 🔴৫: আগে শুধু একটা
       পুরোনো টোকেন বাতিল হতো, আরেকটা সক্রিয় থাকলে হারানো কার্ডটাই
       ফেরত আসতে পারত। এখন ছাত্রের সব পুরোনো টোকেন (uid দিয়ে চেনা,
       শ্রেণি/রোল বদলানো পুরোনোগুলোসহ) এক transaction-এ বাতিল হয়ে
       ঠিক একটা নতুন সক্রিয় টোকেন থাকে। */
    function reissueToken(fb, student) {
        return queueToken(function () {
            var token = randomToken();
            var newRec = newTokenRecord(student);
            return fbTransaction(fb, 'madrasaData/qrTokens', function (cur) {
                var tokens = cur ? JSON.parse(JSON.stringify(cur)) : {};
                Object.keys(tokens).forEach(function (tok) {
                    if (tokens[tok] && tokens[tok].active && tokenBelongsTo(tokens[tok], student)) {
                        tokens[tok].active = false;
                    }
                });
                tokens[token] = newRec;
                return tokens;
            }).then(function (txRes) {
                if (txRes && txRes.committed) {
                    var finalTokens = (txRes.snapshot && txRes.snapshot.val &&
                        txRes.snapshot.val()) || null;
                    if (finalTokens) {
                        return saveTokenCache({ tokens: finalTokens, cachedAt: Date.now() })
                            .then(function () { return { token: token, created: true }; });
                    }
                    return freshCache(fb).then(function () {
                        return { token: token, created: true };
                    });
                }
                if (txRes) throw new Error('নতুন QR কার্ড তৈরি করা যায়নি — আবার চেষ্টা করুন।');
                /* Transaction নেই: তাজা তালিকা থেকে সব পুরোনো বাতিল,
                   তারপর নতুন বসানো, শেষে বাড়তি থাকলে আবার বাতিল। */
                return freshCache(fb).then(function (cache) {
                    var olds = activeTokensFor(cache, student);
                    return Promise.all(olds.map(function (tok) {
                        return fb.update('madrasaData/qrTokens/' + tok, { active: false });
                    })).then(function () {
                        return fb.set('madrasaData/qrTokens/' + token, newRec);
                    }).then(function () {
                        return freshCache(fb).then(function (c2) {
                            var act = activeTokensFor(c2, student);
                            var extra = act.filter(function (t) { return t !== token; });
                            return Promise.all(extra.map(function (tok) {
                                return fb.update('madrasaData/qrTokens/' + tok, { active: false })
                                    .then(function () { if (c2.tokens[tok]) c2.tokens[tok].active = false; });
                            })).then(function () {
                                return saveTokenCache(c2).then(function () {
                                    return { token: token, created: true };
                                });
                            });
                        });
                    });
                });
            });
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
    /* অডিট 🔴৩: আগে পুরো রেকর্ড পড়ে-বদলে-লেখা হতো — একসাথে দুই
       স্ক্যান/ট্যাবে একজনের হাজিরা হারাত। এখন (ক) একই পেজে স্ক্যান
       একটার পর একটা চলে (queue), (খ) AttDB.updateLocalAttendance
       থাকলে একটাই IndexedDB transaction-এ পড়া+লেখা হয়, তাই অন্য
       ট্যাবের স্ক্যানও মাঝখানে ঢুকে হারায় না। */
    var markQueues = {};
    function queueMark(key, fn) {
        var prev = markQueues[key] || Promise.resolve();
        var run = prev.then(fn, fn);
        markQueues[key] = run.then(function () {}, function () {});
        return run;
    }

    /* student = AttDB ক্যাশের ছাত্র। ফিরতি:
       {result:'present'|'duplicate'|'already-marked'|'locked'|'holiday', record, existingStatus} */
    function markPresent(AttDB, student) {
        var dateStr = AttDB.todayStr();
        var classCode = student.code;
        return queueMark(dateStr + '|' + classCode, function () {
            return markPresentInner(AttDB, student, dateStr, classCode);
        });
    }

    function markPresentInner(AttDB, student, dateStr, classCode) {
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
                            /* অন্য ডিভাইসে লক — লোকাল Pending চিহ্ন
                               এখানে মোছা হয় না, শুধু নতুন স্ক্যান বন্ধ। */
                            return { __locked: true };
                        }
                        var dirty = local && ['pending', 'failed', 'conflict', 'syncing', 'draft']
                            .indexOf(local.syncStatus) >= 0 &&
                            local.records && Object.keys(local.records).length > 0;
                        if (server && !dirty &&
                            (!local || (server.version || 0) !== (local.baseVersion || 0))) {
                            /* loadFromServer এখন Pending চিহ্ন মিলিয়ে রাখে। */
                            return AttDB.loadFromServer(dateStr, classCode).then(function (res) {
                                return res.ok ? res.record : local;
                            }).catch(function () { return local; });
                        }
                        return local;
                    }).catch(function () { return local; });
                }
                return prepare.then(function (prepared) {
                    if (prepared && prepared.__locked) return { result: 'locked' };
                    /* শেষ ধাপে সবসময় সর্বশেষ লোকাল রেকর্ডের ওপর চিহ্ন
                       বসে — প্রস্তুতির সময়ের পুরোনো কপির ওপর নয়। */
                    var mutate = function (rec) {
                        if (!rec) rec = AttDB.newLocalRecord(dateStr, classCode);
                        if (rec.isCompleted) {
                            return { record: null, result: 'locked', existing: rec };
                        }
                        var existing = rec.records[id];
                        if (existing && existing.status === 'present') {
                            return { record: null, result: 'duplicate', existing: rec, existingStatus: 'present' };
                        }
                        if (existing && existing.status) {
                            return { record: null, result: 'already-marked', existing: rec, existingStatus: existing.status };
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
                        return { record: rec, result: 'present' };
                    };
                    var finish = function (outcome) {
                        return { result: outcome.result,
                                 record: outcome.record || outcome.existing || prepared,
                                 existingStatus: outcome.existingStatus };
                    };
                    if (typeof AttDB.updateLocalAttendance === 'function') {
                        return AttDB.updateLocalAttendance(dateStr, classCode, mutate).then(finish);
                    }
                    return AttDB.getLocalAttendance(dateStr, classCode).then(function (latest) {
                        var outcome = mutate(latest);
                        if (!outcome.record) return finish(outcome);
                        return AttDB.saveLocalAttendance(outcome.record).then(function () {
                            return finish(outcome);
                        });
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
        activeTokensFor: activeTokensFor,
        ensureToken: ensureToken,
        revokeToken: revokeToken,
        reissueToken: reissueToken,
        resolveToken: resolveToken,
        markPresent: markPresent,
        _resetMemCache: function () { memCache = null; }
    };
})(typeof window !== 'undefined' ? window : globalThis);
