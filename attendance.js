/* =====================================================================
   attendance.js — আল হামরা নূরানী মাদ্রাসা: হাজিরা ট্যাব + Bottom Nav
   ---------------------------------------------------------------------
   • হাজিরা নেওয়া, সংরক্ষণ, সম্পূর্ণ/লক, Pending/Sync, ছুটি, রিপোর্ট।
   • মোবাইল Bottom Navigation: হোম, হাজিরা খাতা, SMS, পেমেন্ট খাতা।
     নিচের বোতামগুলো পুরোনো .tab-btn-কেই click করে — ট্যাব বদলের
     কোনো নতুন কোড নেই, পুরোনো Function/ID/Event অক্ষত।
   • Firebase-এর জন্য অ্যাডমিনের বিদ্যমান window.firebaseFns /
     waitForFirebase() ব্যবহার করা হয়।
   • না নেওয়া দিন অনুপস্থিত হিসেবে ধরা হয় না — শুধু সম্পূর্ণ
     (isCompleted) দিনই কার্যদিবস।
   ===================================================================== */
(function () {
    'use strict';

    var CLASS_NAMES = { c0: 'শিশু শ্রেণি', c1: 'প্রথম শ্রেণি', c2: 'দ্বিতীয় শ্রেণি', c3: 'তৃতীয় শ্রেণি' };
    var CLASS_ORDER = ['c0', 'c1', 'c2', 'c3'];
    var STATUS_LABEL = { present: 'উপস্থিত', absent: 'অনুপস্থিত', leave: 'ছুটি' };

    /* ---------------- ছোট সহায়ক ---------------- */

    function $(id) { return document.getElementById(id); }
    function bn(n) {
        n = Number(n) || 0;
        try { return n.toLocaleString('bn-BD'); } catch (e) { return String(n); }
    }
    function bnPct(n) {
        try { return Number(n).toLocaleString('bn-BD', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
        catch (e) { return String(n); }
    }
    function attEsc(s) {
        return String(s === undefined || s === null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    function fmtDateBn(dateStr) {
        if (!dateStr) return '';
        var p = String(dateStr).split('-');
        if (p.length !== 3) return dateStr;
        var months = ['জানুয়ারি', 'ফেব্রুয়ারি', 'মার্চ', 'এপ্রিল', 'মে', 'জুন', 'জুলাই', 'আগস্ট', 'সেপ্টেম্বর', 'অক্টোবর', 'নভেম্বর', 'ডিসেম্বর'];
        var m = parseInt(p[1], 10);
        return bn(parseInt(p[2], 10)) + ' ' + (months[m - 1] || '') + ' ' + bn(parseInt(p[0], 10));
    }
    function fmtTime(ts) {
        if (!ts) return '';
        try {
            var d = new Date(ts);
            return bn(d.getDate()) + '/' + bn(d.getMonth() + 1) + '/' + bn(d.getFullYear()) +
                ' ' + bn(d.getHours()) + ':' + (d.getMinutes() < 10 ? '০' : '') + bn(d.getMinutes());
        } catch (e) { return ''; }
    }

    function fbGet(path) {
        var F = window.firebaseFns;
        if (!F) return Promise.reject(new Error('Firebase চালু হয়নি।'));
        var getDb = (typeof window.waitForFirebase === 'function')
            ? window.waitForFirebase() : Promise.resolve(window.firebaseDb || null);
        return getDb.then(function (db) {
            if (!db) throw new Error('Firebase সংযোগ পাওয়া যায়নি।');
            /* আটকে থাকা সংযোগে অনির্দিষ্টকাল ঝুলে না থেকে ১৫ সেকেন্ডে ব্যর্থ ধরা হয়,
               যাতে রিপোর্ট নীরবে ফাঁকা না দেখিয়ে আবার চেষ্টা/বার্তা দিতে পারে। */
            return Promise.race([
                F.get(F.ref(db, path)),
                new Promise(function (_, reject) {
                    setTimeout(function () { reject(new Error('সময় শেষ — সংযোগ ধীর।')); }, 15000);
                })
            ]);
        });
    }

    function attReasonBn(reason) {
        var map = {
            offline: 'ইন্টারনেট নেই',
            conflict: 'অন্য ডিভাইসে বদল হয়েছে (Conflict)',
            draft: 'খসড়া — সম্পূর্ণ করে সংরক্ষণ করুন',
            'no-firebase': 'Firebase সংযোগ পাওয়া যায়নি',
            'not-found': 'রেকর্ড পাওয়া যায়নি',
            'publish-failed': 'প্রকাশ ব্যর্থ হয়েছে',
            'unpublish-failed': 'পাবলিক থেকে সরানো যায়নি',
            'no-transaction': 'নিরাপদ Sync (transaction) পাওয়া যায়নি',
            'delete-pending': 'মোছা বাকি আছে',
            'server-gone': 'সার্ভারে রেকর্ডটি আর নেই',
            'not-conflict': 'এটি Conflict নয়',
            error: 'ত্রুটি হয়েছে'
        };
        return map[reason] || reason || 'ত্রুটি';
    }

    function syncBadge(rec) {
        var map = {
            draft: '<span class="att-pill att-pill-grey">খসড়া</span>',
            pending: '<span class="att-pill att-pill-orange">🟠 Pending</span>',
            syncing: '<span class="att-pill att-pill-blue">🔵 Sync হচ্ছে</span>',
            synced: '<span class="att-pill att-pill-green">🟢 সংরক্ষিত</span>',
            failed: '<span class="att-pill att-pill-red">🔴 Sync ব্যর্থ</span>',
            conflict: '<span class="att-pill att-pill-red">⚠️ Conflict</span>'
        };
        return map[rec.syncStatus] || attEsc(rec.syncStatus || '');
    }
    function pubBadge(rec) {
        /* আনলক/খসড়ার পর পাবলিকে পুরোনো হাজিরা থাকলে সেটা স্পষ্ট
           সতর্ক ব্যাজে দেখাবে (অডিট 🔴৮) — "প্রকাশিত" নয়। */
        if (rec.publishStatus === 'published' && !rec.isCompleted) {
            return '<span class="att-pill att-pill-red">⚠️ পাবলিকে পুরোনো হাজিরা আছে</span>';
        }
        var map = {
            'not-published': '<span class="att-pill att-pill-grey">প্রকাশ হয়নি</span>',
            publishing: '<span class="att-pill att-pill-blue">🔵 প্রকাশ হচ্ছে</span>',
            published: '<span class="att-pill att-pill-green">🟢 প্রকাশিত</span>',
            'publish-failed': '<span class="att-pill att-pill-red">🔴 প্রকাশ ব্যর্থ</span>'
        };
        return map[rec.publishStatus] || attEsc(rec.publishStatus || '');
    }

    /* ---------------- অবস্থা (state) ---------------- */

    var attBuilt = false;
    var attDate = '';
    var attClass = '';
    var attStudents = [];
    var attRecord = null;
    var attDirty = false;
    var attView = 'take';

    /* ---------------- ট্যাব চালু ---------------- */

    function initAttendanceTab() {
        if (!window.AttDB) return;
        buildOnce();
        refreshStatusBar();
        /* পেজ খোলার সময়ই Pending থাকলে নিজে থেকে Sync — আগে শুধু নেট
           ফিরলে বা অ্যাপ আবার সামনে আনলে Sync হতো, তাই মোবাইলে নেওয়া
           হাজিরা PC-তে দেখাত না। */
        if (window.AttDB.isOnline()) {
            window.AttDB.countPending().then(function (n) {
                if (n > 0) syncNow(false);
            }).catch(function () {});
        }
        showView(attView);
        if (attView === 'take') renderTakeArea();
        if (attView === 'pending') renderPendingList();
        if (attView === 'holidays') renderHolidayList();
    }
    window.initAttendanceTab = initAttendanceTab;

    function buildOnce() {
        if (attBuilt) return;
        attBuilt = true;
        var dateInput = $('attDate');
        if (dateInput) {
            attDate = window.AttDB.todayStr();
            dateInput.value = attDate;
            dateInput.max = attDate;
            dateInput.addEventListener('change', function () {
                var v = dateInput.value;
                if (!v) return;
                if (window.AttDB.isFuture(v)) {
                    alert('ভবিষ্যতের তারিখে হাজিরা নেওয়া যাবে না।');
                    dateInput.value = attDate;
                    return;
                }
                attDate = v;
                attRecord = null;
                attDirty = false;
                renderTakeArea();
            });
        }
        var cards = $('attClassCards');
        if (cards) {
            cards.innerHTML = CLASS_ORDER.map(function (c) {
                return '<button type="button" class="att-class-card" data-class="' + c + '">' +
                    '<span class="att-class-ic">📚</span><span>' + CLASS_NAMES[c] + '</span></button>';
            }).join('');
            cards.addEventListener('click', function (e) {
                var b = e.target.closest('[data-class]');
                if (!b) return;
                attClass = b.getAttribute('data-class');
                attRecord = null;
                attDirty = false;
                renderTakeArea();
            });
        }
        var subs = document.querySelectorAll('[data-att-view]');
        subs.forEach(function (b) {
            b.addEventListener('click', function () { showView(b.getAttribute('data-att-view')); });
        });
        var syncBtn = $('attSyncNowBtn');
        if (syncBtn) syncBtn.addEventListener('click', function () { syncNow(true); });
        var holBtn = $('attHolSaveBtn');
        if (holBtn) holBtn.addEventListener('click', saveHolidayForm);
        var repBtn = $('attRepBtn');
        if (repBtn) repBtn.addEventListener('click', renderReport);
        var repMonth = $('attRepMonth');
        if (repMonth && !repMonth.value) {
            var _now = new Date();
            repMonth.value = _now.getFullYear() + '-' + (_now.getMonth() + 1 < 10 ? '0' : '') + (_now.getMonth() + 1);
        }
        var repYear = $('attRepYear');
        if (repYear && !repYear.value) repYear.value = String(new Date().getFullYear());
        var printBtn = $('attPrintBtn');
        if (printBtn) printBtn.addEventListener('click', function () { window.print(); });
    }

    function showView(v) {
        attView = v;
        document.querySelectorAll('[data-att-view]').forEach(function (b) {
            b.classList.toggle('active', b.getAttribute('data-att-view') === v);
        });
        ['take', 'pending', 'holidays', 'report', 'clean'].forEach(function (name) {
            var el = $('attView' + name.charAt(0).toUpperCase() + name.slice(1));
            if (el) el.style.display = (name === v) ? '' : 'none';
        });
        if (v === 'pending') renderPendingList();
        if (v === 'holidays') renderHolidayList();
        if (v === 'take') renderTakeArea();
        if (v === 'clean') initCleanView();
    }

    /* ---------------- Status bar / Sync ---------------- */

    function refreshStatusBar() {
        if (!window.AttDB) return;
        var net = $('attNetBadge');
        if (net) {
            net.innerHTML = window.AttDB.isOnline()
                ? '<span class="att-pill att-pill-green">🟢 অনলাইন</span>'
                : '<span class="att-pill att-pill-orange">🟠 অফলাইন — হাজিরা ডিভাইসে থাকবে</span>';
        }
        window.AttDB.countPending().then(function (n) {
            var b = $('attPendingBadge');
            if (b) b.innerHTML = n > 0
                ? '<span class="att-pill att-pill-orange">⚠️ এই ডিভাইসে ' + bn(n) + 'টি হাজিরা এখনো Sync হয়নি — Sync না হলে অন্য ডিভাইসে দেখাবে না</span>'
                : '<span class="att-pill att-pill-green">সব Sync করা আছে</span>';
            var navBadge = $('attBnavPending');
            if (navBadge) {
                navBadge.textContent = n > 0 ? bn(n) : '';
                navBadge.style.display = n > 0 ? '' : 'none';
            }
            if (n > 0) registerBgSync();
        }).catch(function () {});
    }

    var bgSyncRegisteredAt = 0;
    function registerBgSync() {
        try {
            if (!('serviceWorker' in navigator) || !navigator.serviceWorker.ready) return;
            if (Date.now() - bgSyncRegisteredAt < 60000) return;
            bgSyncRegisteredAt = Date.now();
            navigator.serviceWorker.ready.then(function (reg) {
                if (reg.sync) return reg.sync.register('attendance-sync');
            }).catch(function () {});
        } catch (e) {}
    }

    function syncNow(manual) {
        if (!window.AttDB) return;
        if (!window.AttDB.isOnline()) {
            if (manual) alert('ইন্টারনেট নেই। নেট ফিরলে Sync হবে — Pending হাজিরা ডিভাইসেই আছে।');
            refreshStatusBar();
            return;
        }
        var btn = $('attSyncNowBtn');
        if (btn) { btn.disabled = true; btn.textContent = 'Sync হচ্ছে…'; }
        window.AttDB.syncAllPending().then(function (res) {
            refreshStatusBar();
            if (attView === 'pending') renderPendingList();
            if (attView === 'take') renderTakeArea();
            if (manual) {
                if (res.conflicts > 0) alert('Sync শেষ। ' + bn(res.conflicts) + 'টি Conflict আছে — Pending তালিকায় দেখুন।');
                else if (res.publishFailed > 0) alert('হাজিরা Firebase-এ গেছে, কিন্তু ' + bn(res.publishFailed) + 'টির প্রকাশ/পাবলিক থেকে সরানো ব্যর্থ হয়েছে — Pending তালিকা থেকে আবার চেষ্টা করুন।');
                else if (res.total === 0) alert('Sync করার মতো কিছু নেই।');
                else alert('Sync শেষ — ' + bn(res.synced) + 'টি হাজিরা Firebase-এ গেছে।');
            }
        }).catch(function (e) {
            if (manual) alert('Sync করা যায়নি: ' + (e && e.message ? e.message : e));
        }).finally(function () {
            if (btn) { btn.disabled = false; btn.textContent = '↻ এখনই Sync করুন'; }
        });
    }

    /* ---------------- হাজিরা নেওয়া ---------------- */

    function studentId(st) { return st.studentUid || st.id; }

    /* লাইভ ওয়াচ: এই পেজ খোলা থাকা অবস্থায় অন্য ডিভাইস (কম্পিউটার/মোবাইল)
       হাজিরা বদলালে/সম্পূর্ণ করলে সাথে সাথে এই পেজও আপডেট হবে। */
    var attWatchUnsub = null;
    var attWatchToken = 0;
    function stopAttWatch() {
        attWatchToken++;
        if (attWatchUnsub) { try { attWatchUnsub(); } catch (e) {} attWatchUnsub = null; }
    }
    function startAttWatch() {
        stopAttWatch();
        if (!attDate || !attClass || !window.AttDB.isOnline() || !window.AttDB.watchAttendance) return;
        var token = ++attWatchToken;
        var d = attDate, c = attClass;
        window.AttDB.watchAttendance(d, c, function (server) {
            if (token !== attWatchToken || d !== attDate || c !== attClass || !server) return;
            if (attDirty || !attRecord) return;
            if ((server.updatedAt || 0) === (attRecord.baseUpdatedAt || 0) &&
                (server.version || 0) === (attRecord.baseVersion || 0)) return;
            window.AttDB.loadFromServer(d, c).then(function (res) {
                if (res.ok && token === attWatchToken) {
                    attRecord = res.record;
                    attDirty = false;
                    if (attView === 'take') renderTakeArea();
                    refreshStatusBar();
                }
            }).catch(function () {});
        }).then(function (unsub) {
            if (token === attWatchToken) attWatchUnsub = unsub;
            else if (unsub) { try { unsub(); } catch (e) {} }
        }).catch(function () {});
    }

    function loadTakeRecord() {
        if (!attDate || !attClass) return Promise.resolve(null);
        return window.AttDB.getLocalAttendance(attDate, attClass).then(function (local) {
            var fresh = function () { return window.AttDB.newLocalRecord(attDate, attClass); };
            if (!window.AttDB.isOnline()) return local || fresh();
            var fromServer = function () {
                return window.AttDB.loadFromServer(attDate, attClass).then(function (res) {
                    return res.ok ? res.record : (local || fresh());
                }).catch(function () { return local || fresh(); });
            };
            if (!window.AttDB.peekServerAttendance) return local || fromServer();
            /* অনলাইনে থাকলে আগে সার্ভার দেখা হয় — যাতে অন্য ডিভাইসে সম্পূর্ণ করা
               দিন এই ডিভাইসে লক অবস্থায়ই দেখায় (আগের মতো লোকাল রেকর্ড থাকলেই
               সার্ভার না দেখলে মোবাইল/কম্পিউটারে আলাদা হাজিরা নেওয়া যেত)। */
            return window.AttDB.peekServerAttendance(attDate, attClass).then(function (server) {
                if (!server) return local || fresh();
                if (server.isCompleted && !(local && local.isCompleted)) return fromServer();
                var dirty = local && ['pending', 'failed', 'conflict', 'syncing', 'draft'].indexOf(local.syncStatus) >= 0;
                if (dirty) return local;
                if (!local || (server.version || 0) !== (local.baseVersion || 0) ||
                    (server.updatedAt || 0) !== (local.baseUpdatedAt || 0)) return fromServer();
                return local;
            }).catch(function () { return local || fresh(); });
        });
    }

    /* অনলাইনে থাকলে (৬০ সেকেন্ডে একবার) Firebase থেকে তালিকা নতুন করে আনা হয়,
       যাতে নতুন ভর্তি/নাম বদল/প্রমোশন সঙ্গে সঙ্গে প্রতিফলিত হয়। অফলাইনে ক্যাশ। */
    var studentsSyncedAt = 0;

    function ensureStudents() {
        var readList = function () { return window.AttDB.getStudentsByClass(attClass); };
        if (!window.AttDB.isOnline()) return readList();
        return readList().then(function (list) {
            var fresh = (Date.now() - studentsSyncedAt) < 60000;
            if (list.length && fresh) return list;
            return window.AttDB.syncStudents().then(function (res) {
                if (res && res.ok) studentsSyncedAt = Date.now();
                return readList();
            });
        });
    }

    function markSelectedClassCard() {
        /* কোন শ্রেণি সিলেক্ট হয়েছে তা কার্ডে স্পষ্ট দেখানো */
        var cards = $('attClassCards');
        if (!cards) return;
        cards.querySelectorAll('[data-class]').forEach(function (b) {
            var sel = b.getAttribute('data-class') === attClass;
            b.classList.toggle('on', sel);
            b.setAttribute('aria-pressed', sel ? 'true' : 'false');
        });
    }

    function renderTakeArea() {
        var area = $('attTakeArea');
        if (!area) return;
        markSelectedClassCard();
        if (!attClass) {
            area.innerHTML = '<div class="att-note">👆 প্রথমে উপরে শ্রেণি নির্বাচন করুন।</div>';
            return;
        }
        area.innerHTML = '<div class="att-note">তালিকা লোড হচ্ছে…</div>';
        startAttWatch();
        /* ছুটির অবস্থা প্রতিবার Firebase থেকে মিলিয়ে নেওয়া হয় (অনলাইনে),
           যাতে মোবাইল/PC একই দেখায়। আগে ৬০ সেকেন্ডের ক্যাশ আর ব্যর্থ হলে
           চুপচাপ পুরোনো ক্যাশ দেখানোয় দুই ডিভাইসে অমিল হতো। ব্যর্থ হলে
           এখন সতর্কবার্তা দেখাবে, তবে হাজিরা আটকাবে না। */
        var holRefreshFailed = false;
        var holidayP;
        if (window.AttDB.isOnline() && window.AttDB.refreshHolidaysFromServer) {
            holidayP = window.AttDB.refreshHolidaysFromServer()
                .then(function (res) { if (!res || !res.ok) holRefreshFailed = true; })
                .catch(function () { holRefreshFailed = true; })
                .then(function () { return window.AttDB.getHoliday(attDate); });
        } else {
            holidayP = window.AttDB.getHoliday(attDate);
        }
        Promise.all([ensureStudents(), loadTakeRecord(), holidayP])
            .then(function (parts) {
                attStudents = parts[0];
                attRecord = parts[1];
                var holiday = parts[2];
                if (holiday && window.AttDB.holidayAppliesTo(holiday, attClass)) {
                    var partialNote = (holiday.classes && holiday.classes.length)
                        ? ' · <b>' + attEsc(CLASS_NAMES[attClass] || '') + '</b> বন্ধ (অন্য শ্রেণির হাজিরা নেওয়া যাবে)' : '';
                    area.innerHTML = '<div class="att-warn">🏖️ <b>' + attEsc(fmtDateBn(attDate)) + ' — ছুটির দিন</b> (' +
                        attEsc(holiday.type) + (holiday.note ? ' — ' + attEsc(holiday.note) : '') + ')' + partialNote + '<br>' +
                        'এই দিনে এই শ্রেণির হাজিরা নেওয়া যাবে না। ছুটি বদলাতে "ছুটির দিন" ট্যাব দেখুন।</div>';
                    return;
                }
                var holWarn = holRefreshFailed
                    ? '<div class="att-warn">⚠️ ছুটির তথ্য Firebase থেকে মেলানো যায়নি — এই ডিভাইসের পুরোনো তথ্য দেখানো হচ্ছে। অন্য ডিভাইসের সাথে অমিল হলে ইন্টারনেট চালু করে <button type="button" class="att-btn att-btn-ghost" onclick="window.__attRetryHoliday && window.__attRetryHoliday()">🔄 আবার মেলান</button></div>'
                    : '';
                window.__attRetryHoliday = function () { renderTakeArea(); };
                window.__attHolWarn = holWarn;
                if (!attStudents.length) {
                    area.innerHTML = holWarn + '<div class="att-warn">এই শ্রেণির শিক্ষার্থীর তালিকা পাওয়া যায়নি। ' +
                        (window.AttDB.isOnline()
                            ? 'Firebase থেকে তালিকা আনা যায়নি — পেজ রিফ্রেশ করে আবার চেষ্টা করুন।'
                            : 'অফলাইনে আছেন এবং এই শ্রেণির তালিকা ডিভাইসে ক্যাশ হয়নি। ইন্টারনেট চালু করে এই ট্যাবটি একবার খুলুন।') + '</div>';
                    return;
                }
                drawTakeList(area);
            })
            .catch(function (e) {
                area.innerHTML = '<div class="att-warn">তালিকা লোড করা যায়নি: ' + attEsc(e && e.message ? e.message : e) + '</div>';
            });
    }

    function drawTakeList(area) {
        var rec = attRecord;
        var locked = !!rec.isCompleted;
        var counts = window.AttDB.computeCounts(rec.records);
        rec.counts = counts;
        var unmarked = 0;
        var allPresent = attStudents.length > 0;
        attStudents.forEach(function (st) {
            var r = rec.records[studentId(st)];
            if (!r || !r.status) unmarked++;
            if (!r || r.status !== 'present') allPresent = false;
        });
        var scrollY = window.scrollY || 0;

        var head = (window.__attHolWarn || '') + '<div class="att-take-head2">' +
            '<div class="att-th-title"><b>' + attEsc(fmtDateBn(attDate)) + '</b> · ' + attEsc(rec.className) + '</div>' +
            '<div class="att-th-pills">' +
            (rec.isBackdated ? '<span class="att-pill att-pill-orange">পূর্বের তারিখ</span>' : '') +
            (locked ? '<span class="att-pill att-pill-green">🔒 সম্পূর্ণ</span>' : '') +
            syncBadge(rec) + ' ' + pubBadge(rec) + '</div>' +
            (locked ? '<div class="att-note">সম্পূর্ণ করেছেন: ' + attEsc(rec.completedBy || '') + ' · ' + fmtTime(rec.completedAt) + '</div>' : '') +
            '</div>';

        var stats = '<div class="att-stats">' +
            '<div class="att-stat att-stat-p"><b>' + bn(counts.present) + '</b><span>উপস্থিত (P)</span></div>' +
            '<div class="att-stat att-stat-a"><b>' + bn(counts.absent) + '</b><span>অনুপস্থিত (A)</span></div>' +
            '<div class="att-stat att-stat-l"><b>' + bn(counts.leave) + '</b><span>ছুটি (L)</span></div>' +
            '<div class="att-stat att-stat-t"><b>' + bn(attStudents.length) + '</b><span>মোট</span></div>' +
            '</div>';

        var markAll = locked ? '' :
            '<label class="att-allpresent' + (allPresent ? ' on' : '') + '">' +
            '<input type="checkbox" id="attAllPresentChk"' + (allPresent ? ' checked' : '') + '>' +
            '<span class="att-allpresent-box"></span>' +
            '<span class="att-allpresent-txt">সবাই উপস্থিত<small>টিক দিলে সবাই P হবে — পরে যে অনুপস্থিত তার A চাপুন</small></span>' +
            '</label>';

        var rows = attStudents.map(function (st) {
            var id = studentId(st);
            var r = rec.records[id];
            var cur = (r && (r.status === 'present' || r.status === 'absent' || r.status === 'leave')) ? r.status : '';
            var photoUrl = /^(data:image\/|https?:\/\/|blob:)/i.test(String(st.photo || '')) ? st.photo : '';
            var photo = photoUrl
                ? '<img class="att-photo" src="' + attEsc(photoUrl) + '" alt="" loading="lazy" onerror="this.style.display=\'none\'">'
                : '<span class="att-photo att-photo-fallback">' + attEsc((st.name || '?').charAt(0)) + '</span>';
            var btns = [['present', 'P'], ['absent', 'A'], ['leave', 'L']].map(function (x) {
                return '<button type="button" class="att-st-btn att-st-' + x[0] + (cur === x[0] ? ' on' : '') + '"' +
                    (locked ? ' disabled' : '') + ' data-status="' + x[0] + '" aria-label="' + STATUS_LABEL[x[0]] + '">' + x[1] + '</button>';
            }).join('');
            return '<div class="att-row' + (cur ? ' is-' + cur : '') + '" data-sid="' + attEsc(id) + '">' +
                photo +
                '<div class="att-student"><div class="att-roll">রোল ' + bn(st.roll) + '</div>' +
                '<div class="att-name">' + attEsc(st.name) + '</div></div>' +
                '<div class="att-status-btns">' + btns + '</div></div>';
        }).join('');

        var bar = '';
        if (locked) {
            bar = '<div class="att-actionbar"><button type="button" class="btn btn-ghost" id="attUnlockBtn">🔓 আনলক করুন (সংশোধন করতে)</button></div>';
        } else {
            bar = '<div class="att-actionbar">' +
                (unmarked > 0 ? '<div class="att-unmarked">বাকি: ' + bn(unmarked) + ' জন</div>' : '') +
                '<div class="att-actionbar-btns">' +
                '<button type="button" class="btn btn-ghost" id="attDraftBtn">খসড়া</button>' +
                '<button type="button" class="btn btn-primary" id="attSaveBtn">💾 সংরক্ষণ</button>' +
                '<button type="button" class="btn btn-gold" id="attCompleteBtn">✅ সম্পূর্ণ ও প্রকাশ</button>' +
                '</div></div>';
        }

        area.innerHTML = head + stats + markAll + '<div class="att-list">' + rows + '</div>' + bar;
        window.scrollTo(0, scrollY);

        if (!locked) {
            var chk = $('attAllPresentChk');
            if (chk) chk.addEventListener('change', function () {
                attStudents.forEach(function (st) {
                    var id = studentId(st);
                    attRecord.records[id] = attRecord.records[id] || { id: id, studentUid: st.studentUid || '', roll: st.roll, name: st.name };
                    attRecord.records[id].status = chk.checked ? 'present' : '';
                });
                attDirty = true;
                drawTakeList(area);
            });
            area.querySelectorAll('.att-st-btn').forEach(function (b) {
                b.addEventListener('click', function () {
                    var row = b.closest('.att-row');
                    var id = row.getAttribute('data-sid');
                    var st = attStudents.find(function (x) { return studentId(x) === id; });
                    if (!st) return;
                    attRecord.records[id] = attRecord.records[id] || { id: id, studentUid: st.studentUid || '', roll: st.roll, name: st.name };
                    var s = b.getAttribute('data-status');
                    attRecord.records[id].status = (attRecord.records[id].status === s) ? '' : s;
                    attDirty = true;
                    drawTakeList(area);
                });
            });
            var draftBtn = $('attDraftBtn');
            if (draftBtn) draftBtn.addEventListener('click', function () { saveTake(false, false); });
            var saveBtn = $('attSaveBtn');
            if (saveBtn) saveBtn.addEventListener('click', function () { saveTake(true, false); });
            var completeBtn = $('attCompleteBtn');
            if (completeBtn) completeBtn.addEventListener('click', function () { saveTake(true, true); });
        } else {
            var unlockBtn = $('attUnlockBtn');
            if (unlockBtn) unlockBtn.addEventListener('click', unlockRecord);
        }
    }

    function saveTake(toFirebase, complete) {
        if (!attRecord || !attStudents.length) return;
        if ((!toFirebase && !complete) || !window.AttDB.isOnline() || !window.AttDB.peekServerAttendance) {
            doSaveTake(toFirebase, complete);
            return;
        }
        /* সংরক্ষণ/সম্পূর্ণ করার ঠিক আগে সার্ভার আবার দেখা — অন্য ডিভাইস ইতিমধ্যে
           দিনটি সম্পূর্ণ (লক) করে থাকলে এখান থেকে নতুন হাজিরা নেওয়া বন্ধ। */
        window.AttDB.peekServerAttendance(attDate, attClass).then(function (server) {
            if (server && server.isCompleted && !attRecord.isCompleted &&
                server.syncId !== attRecord.syncId) {
                /* লোকাল unsynced চিহ্ন loadFromServer মিলিয়ে রাখে —
                   মুছে যায় না; Pending থাকলে Sync করে মিলিয়ে দেওয়া হয়। */
                attDirty = false;
                return window.AttDB.loadFromServer(attDate, attClass).then(function (res) {
                    if (res.ok) attRecord = res.record;
                    if (res.ok && attRecord.syncStatus === 'pending') {
                        return window.AttDB.syncOneAttendance(attRecord.key).then(function (sres) {
                            alert(sres.ok
                                ? '🔒 এই দিনের হাজিরা অন্য ডিভাইসে সম্পূর্ণ (লক) করা হয়েছে। এই ডিভাইসের বাকি চিহ্ন মিলিয়ে Sync করা হয়েছে।'
                                : '🔒 এই দিনের হাজিরা অন্য ডিভাইসে সম্পূর্ণ (লক) করা হয়েছে। এই ডিভাইসের বাকি চিহ্ন Pending আছে — Pending তালিকা দেখুন।');
                            refreshStatusBar();
                            renderTakeArea();
                        });
                    }
                    alert(res.conflict
                        ? '🔒 এই দিনের হাজিরা অন্য ডিভাইসে সম্পূর্ণ (লক) করা হয়েছে, আর এই ডিভাইসের চিহ্নের সাথে অমিল আছে — Pending তালিকায় Conflict সমাধান করুন।'
                        : '🔒 এই দিনের হাজিরা অন্য ডিভাইসে সম্পূর্ণ (লক) করা হয়েছে। এখন আর নতুন করে হাজিরা নেওয়া যাবে না — লক করা হাজিরাই দেখানো হচ্ছে।');
                    renderTakeArea();
                });
            }
            doSaveTake(toFirebase, complete);
        }).catch(function () { doSaveTake(toFirebase, complete); });
    }

    function doSaveTake(toFirebase, complete) {
        if (!attRecord || !attStudents.length) return;
        var unmarked = 0;
        attStudents.forEach(function (st) {
            var r = attRecord.records[studentId(st)];
            if (!r || !r.status) unmarked++;
        });
        if (complete && unmarked > 0) {
            alert(bn(unmarked) + ' জন শিক্ষার্থীর অবস্থা এখনো বাকি আছে। সম্পূর্ণ করতে সবাইকে চিহ্নিত করুন।');
            return;
        }
        if (toFirebase && unmarked > 0) {
            alert(bn(unmarked) + ' জন শিক্ষার্থীর অবস্থা বাকি আছে। সংরক্ষণ করতে সবাইকে চিহ্নিত করুন, অথবা খসড়া হিসেবে রাখুন।');
            return;
        }
        attRecord.counts = window.AttDB.computeCounts(attRecord.records);
        attRecord.updatedAt = Date.now();
        attRecord.updatedBy = window.AttDB.adminIdentity();
        if (complete) {
            attRecord.isCompleted = true;
            attRecord.completedAt = Date.now();
            attRecord.completedBy = window.AttDB.adminIdentity();
            attRecord.history = (attRecord.history || []).concat([{
                at: Date.now(), by: attRecord.completedBy, note: 'হাজিরা সম্পূর্ণ করা হয়েছে।'
            }]);
            attRecord.syncStatus = 'pending';
        } else if (toFirebase) {
            attRecord.syncStatus = 'pending';
        } else {
            attRecord.syncStatus = 'draft';
        }
        window.AttDB.saveLocalAttendance(attRecord).then(function () {
            attDirty = false;
            if (!toFirebase) {
                alert('খসড়া ডিভাইসে সংরক্ষিত হয়েছে।');
                refreshStatusBar();
                renderTakeArea();
                return;
            }
            if (!window.AttDB.isOnline()) {
                alert('অফলাইনে সংরক্ষিত হয়েছে (Pending)। ইন্টারনেট ফিরলে নিজে থেকে Sync হবে।');
                refreshStatusBar();
                renderTakeArea();
                return;
            }
            return window.AttDB.syncOneAttendance(attRecord.key).then(function (res) {
                refreshStatusBar();
                renderTakeArea();
                if (res.reason === 'conflict') {
                    alert('⚠️ অন্য ডিভাইসে এই দিনের হাজিরা বদলে গেছে। Pending তালিকায় গিয়ে সমাধান করুন।');
                    showView('pending');
                } else if (res.reason === 'publish-failed' || res.reason === 'unpublish-failed') {
                    /* হাজিরা গেছে, প্রকাশ হয়নি — সফল বলে চালানো নয়। */
                    alert('হাজিরা Firebase-এ সংরক্ষিত হয়েছে, কিন্তু ' +
                        (res.reason === 'publish-failed' ? 'পাবলিক পেজে প্রকাশ ব্যর্থ হয়েছে' : 'পাবলিক পেজ থেকে পুরোনো হাজিরা সরানো যায়নি') +
                        ' — Pending তালিকা থেকে আবার চেষ্টা করুন।');
                    showView('pending');
                } else if (res.ok) {
                    alert(complete
                        ? (res.published ? 'হাজিরা সম্পূর্ণ হয়েছে ও পাবলিক পেজে প্রকাশিত হয়েছে।' : 'হাজিরা সম্পূর্ণ ও সংরক্ষিত হয়েছে।')
                        : 'হাজিরা Firebase-এ সংরক্ষিত হয়েছে।');
                } else {
                    alert('Sync করা যায়নি (' + attReasonBn(res.reason) + ') — Pending হিসেবে আছে, পরে আবার চেষ্টা হবে।');
                }
            });
        }).catch(function (e) {
            alert('সংরক্ষণ করা যায়নি: ' + (e && e.message ? e.message : e));
        });
    }

    function unlockRecord() {
        if (!attRecord) return;
        if (!confirm('এই হাজিরা আনলক করলে পাবলিক পেজ থেকে প্রকাশিত হাজিরা সরিয়ে দেওয়া হবে। সংশোধন করতে চান?')) return;
        attRecord.isCompleted = false;
        attRecord.completedAt = 0;
        attRecord.completedBy = '';
        attRecord.syncStatus = 'pending';
        attRecord.updatedAt = Date.now();
        attRecord.updatedBy = window.AttDB.adminIdentity();
        attRecord.history = (attRecord.history || []).concat([{
            at: Date.now(), by: attRecord.updatedBy, note: 'সম্পূর্ণ হাজিরা আনলক করে সংশোধনের জন্য খোলা হয়েছে।'
        }]);
        window.AttDB.saveLocalAttendance(attRecord).then(function () {
            attDirty = false;
            refreshStatusBar();
            renderTakeArea();
            if (window.AttDB.isOnline()) {
                window.AttDB.syncOneAttendance(attRecord.key).then(function (res) {
                    refreshStatusBar();
                    renderTakeArea();
                    if (res && !res.ok) {
                        alert('আনলক সংরক্ষিত হয়েছে, কিন্তু ' + attReasonBn(res.reason) +
                            ' — পাবলিকে পুরোনো হাজিরা থাকতে পারে। Pending তালিকা থেকে আবার চেষ্টা করুন।');
                    }
                });
            } else {
                alert('আনলক করা হয়েছে (অফলাইন)। নেট ফিরলে Sync হবে।');
            }
        });
    }

    /* ---------------- Pending ও Sync ---------------- */

    function renderPendingList() {
        var box = $('attPendingList');
        if (!box || !window.AttDB) return;
        box.innerHTML = '<div class="att-note">লোড হচ্ছে…</div>';
        window.AttDB.listLocalAttendance().then(function (all) {
            if (!all.length) {
                box.innerHTML = '<div class="att-note">এখনো কোনো হাজিরা নেওয়া হয়নি।</div>';
                return;
            }
            box.innerHTML = all.map(function (r) {
                var conflict = '';
                if (r.syncStatus === 'conflict' && r.serverSummary) {
                    var s = r.serverSummary;
                    conflict = '<div class="att-conflict">⚠️ <b>Conflict:</b> অন্য ডিভাইসে বদল হয়েছে — ' +
                        attEsc(s.updatedBy || '') + ' · ' + fmtTime(s.updatedAt) +
                        (s.counts ? ' · উপস্থিত ' + bn(s.counts.present) + ', অনুপস্থিত ' + bn(s.counts.absent) + ', ছুটি ' + bn(s.counts.leave) : '') +
                        '<div class="att-actions">' +
                        '<button type="button" class="btn btn-primary btn-sm" data-resolve="theirs" data-key="' + attEsc(r.key) + '">সার্ভারেরটা রাখুন</button> ' +
                        '<button type="button" class="btn btn-gold btn-sm" data-resolve="mine" data-key="' + attEsc(r.key) + '">আমারটা দিয়ে বদলান</button>' +
                        '</div></div>';
                }
                var stalePub = r.publishStatus === 'publish-failed' ||
                    (r.publishStatus === 'published' && !r.isCompleted);
                var retryPub = stalePub
                    ? '<button type="button" class="btn btn-gold btn-sm" data-retry-pub="' + attEsc(r.key) + '">' +
                      (r.isCompleted ? 'আবার প্রকাশ করুন' : 'পাবলিক থেকে সরান') + '</button> ' : '';
                var syncBtn = (r.syncStatus === 'pending' || r.syncStatus === 'failed')
                    ? '<button type="button" class="btn btn-primary btn-sm" data-sync-one="' + attEsc(r.key) + '">Sync করুন</button> ' : '';
                var openBtn = '<button type="button" class="btn btn-ghost btn-sm" data-open-rec="' + attEsc(r.date) + '|' + attEsc(r.classCode) + '">খুলুন</button>';
                return '<div class="att-pending-card">' +
                    '<div><b>' + attEsc(fmtDateBn(r.date)) + '</b> · ' + attEsc(r.className) +
                    (r.isCompleted ? ' <span class="att-pill att-pill-green">🔒 সম্পূর্ণ</span>' : ' <span class="att-pill att-pill-grey">খসড়া/অসম্পূর্ণ</span>') +
                    (r.isBackdated ? ' <span class="att-pill att-pill-orange">পূর্বের তারিখ</span>' : '') + '</div>' +
                    '<div class="att-counts">উপস্থিত ' + bn(r.counts.present) + ' · অনুপস্থিত ' + bn(r.counts.absent) + ' · ছুটি ' + bn(r.counts.leave) + ' · মোট ' + bn(r.counts.total) + '</div>' +
                    '<div>' + syncBadge(r) + ' ' + pubBadge(r) + '</div>' +
                    (r.lastSyncError ? '<div class="att-note att-c-red">' + attEsc(r.lastSyncError) + '</div>' : '') +
                    (r.lastPublishError ? '<div class="att-note att-c-red">প্রকাশের ত্রুটি: ' + attEsc(r.lastPublishError) + '</div>' : '') +
                    conflict +
                    '<div class="att-actions">' + syncBtn + retryPub + openBtn + ' <button type="button" class="btn btn-ghost btn-sm att-del-btn" data-del-rec="' + attEsc(r.date) + '|' + attEsc(r.classCode) + '">🗑️ মুছুন</button></div>' +
                    '</div>';
            }).join('');

            box.querySelectorAll('[data-del-rec]').forEach(function (b) {
                b.addEventListener('click', function () {
                    var pr = b.getAttribute('data-del-rec').split('|');
                    if (!window.AttDB.isOnline()) { alert('মুছতে ইন্টারনেট লাগবে।'); return; }
                    if (!confirm(fmtDateBn(pr[0]) + ' · ' + CLASS_NAMES[pr[1]] + ' — এই হাজিরা Firebase ও ডিভাইস থেকে মুছে যাবে। মুছবেন?')) return;
                    b.disabled = true; b.textContent = 'মোছা হচ্ছে…';
                    window.AttDB.deleteAttendanceItems([{ date: pr[0], classCode: pr[1] }]).then(function (res) {
                        if (!res.ok) { alert('মোছা যায়নি: ' + (res.reason === 'offline' ? 'ইন্টারনেট নেই' : (res.error || res.reason))); }
                        refreshStatusBar();
                        renderPendingList();
                    });
                });
            });
            box.querySelectorAll('[data-sync-one]').forEach(function (b) {
                b.addEventListener('click', function () {
                    var k = b.getAttribute('data-sync-one');
                    b.disabled = true; b.textContent = 'Sync হচ্ছে…';
                    window.AttDB.syncOneAttendance(k).then(function (res) {
                        refreshStatusBar();
                        renderPendingList();
                        if (res.reason === 'conflict') alert('⚠️ Conflict আছে — নিচে সমাধান করুন।');
                        else if (res.reason === 'publish-failed' || res.reason === 'unpublish-failed') alert('হাজিরা Sync হয়েছে, কিন্তু প্রকাশ/সরানো ব্যর্থ — আবার চেষ্টা করুন।');
                        else if (res.ok) alert('Sync হয়েছে।');
                        else alert('Sync হয়নি: ' + attReasonBn(res.reason));
                    });
                });
            });
            box.querySelectorAll('[data-retry-pub]').forEach(function (b) {
                b.addEventListener('click', function () {
                    var k = b.getAttribute('data-retry-pub');
                    b.disabled = true; b.textContent = 'চেষ্টা হচ্ছে…';
                    window.AttDB.syncOneAttendance(k).then(function (res) {
                        refreshStatusBar();
                        renderPendingList();
                        if (res && res.ok) alert('হয়ে গেছে।');
                        else alert('হয়নি: ' + attReasonBn(res && res.reason) + ' — আবার চেষ্টা করুন।');
                    });
                });
            });
            box.querySelectorAll('[data-resolve]').forEach(function (b) {
                b.addEventListener('click', function () {
                    var k = b.getAttribute('data-key');
                    var choice = b.getAttribute('data-resolve');
                    if (choice === 'mine' && !confirm('আপনার হাজিরা দিয়ে সার্ভারের হাজিরা বদলে যাবে। নিশ্চিত?')) return;
                    b.disabled = true;
                    window.AttDB.resolveConflict(k, choice).then(function (res) {
                        refreshStatusBar();
                        renderPendingList();
                        if (res.ok) alert(choice === 'theirs' ? 'সার্ভারের হাজিরা রাখা হয়েছে।' : 'আপনার হাজিরা লেখা হয়েছে।');
                        else if (res.synced) alert('Conflict সমাধান হয়েছে, কিন্তু প্রকাশ/সরানো ব্যর্থ — Pending তালিকা থেকে আবার চেষ্টা করুন।');
                        else alert('সমাধান করা যায়নি: ' + attReasonBn(res.reason));
                    });
                });
            });
            box.querySelectorAll('[data-open-rec]').forEach(function (b) {
                b.addEventListener('click', function () {
                    var parts = b.getAttribute('data-open-rec').split('|');
                    attDate = parts[0];
                    attClass = parts[1];
                    attRecord = null;
                    attDirty = false;
                    var di = $('attDate');
                    if (di) di.value = attDate;
                    showView('take');
                });
            });
        }).catch(function (e) {
            box.innerHTML = '<div class="att-warn">তালিকা লোড করা যায়নি: ' + attEsc(e && e.message ? e.message : e) + '</div>';
        });
    }

    /* ---------------- ছুটির দিন ---------------- */

    function saveHolidayForm() {
        var d = $('attHolDate');
        var t = $('attHolType');
        var n = $('attHolNote');
        if (!d || !d.value) { alert('তারিখ দিন।'); return; }
        var closed = [];
        document.querySelectorAll('#attHolClasses input[type=checkbox][data-hol-class]').forEach(function (cb) {
            if (cb.checked) closed.push(cb.getAttribute('data-hol-class'));
        });
        if (!closed.length) { alert('কমপক্ষে একটি শ্রেণি বন্ধ হিসেবে টিক দিন।'); return; }
        window.AttDB.saveHoliday({ date: d.value, type: t ? t.value : 'বিশেষ ছুটি', note: n ? n.value.trim() : '', classes: closed })
            .then(function (res) {
                if (n) n.value = '';
                document.querySelectorAll('#attHolClasses input[type=checkbox][data-hol-class]').forEach(function (cb) { cb.checked = true; });
                renderHolidayList();
                if (res.offline) alert('অফলাইনে ছুটি সংরক্ষিত হয়েছে (Pending) — নেট ফিরলে Sync হবে।');
                else if (res.ok) alert('ছুটি সংরক্ষিত হয়েছে।' + (res.publicPublished ? ' পাবলিকেও প্রকাশ হয়েছে।' : (res.publicKeptOff ? ' পাবলিক থেকে সরানো অবস্থাতেই আছে (আগের পছন্দ)।' : ' তবে পাবলিকে প্রকাশ হয়নি — তালিকা থেকে "পাবলিক করুন" বাটনে চাপ দিন।')));
                else alert('ছুটি সংরক্ষণ করা যায়নি: ' + (res.error || res.reason || 'ত্রুটি'));
            });
    }

    function renderHolidayList() {
        var box = $('attHolidayList');
        if (!box || !window.AttDB) return;
        box.innerHTML = '<div class="att-note">লোড হচ্ছে…</div>';
        var d = $('attHolDate');
        if (d && !d.value) d.value = window.AttDB.todayStr();
        /* ছুটির তালিকা শুধু এই ডিভাইসের ক্যাশ থেকে পড়া হতো — মোবাইলে দেওয়া
           ছুটি তাই PC-তে দেখাত না। অনলাইনে থাকলে আগে Firebase
           (attendanceHolidays) থেকে নতুন করে এনে তারপর তালিকা দেখানো হয়;
           এই refresh পাবলিক কপি (publicSite/holidays)-ও মিলিয়ে দেয়।
           ব্যর্থ/অফলাইন হলে আগের ক্যাশ দিয়েই চলবে। */
        var freshHol = (window.AttDB.isOnline() && window.AttDB.refreshHolidaysFromServer)
            ? window.AttDB.refreshHolidaysFromServer().catch(function () {})
            : Promise.resolve();
        freshHol.then(function () { return window.AttDB.listHolidays(); }).then(function (all) {
            if (!all.length) {
                box.innerHTML = '<div class="att-note">কোনো ছুটির দিন নির্ধারণ করা হয়নি। শুক্রবার নিজে থেকে ছুটি ধরা হয় না — প্রয়োজন হলে এখানে যোগ করুন।</div>';
                return;
            }
            box.innerHTML = all.map(function (h) {
                var scope = (h.classes && h.classes.length)
                    ? ' <span class="att-pill att-pill-blue">বন্ধ: ' + h.classes.map(function (c) { return attEsc((CLASS_NAMES[c] || c).replace(' শ্রেণি', '')); }).join(', ') + '</span>'
                    : ' <span class="att-pill att-pill-grey">সব শ্রেণি বন্ধ</span>';
                return '<div class="att-holiday-row"><div><b>' + attEsc(fmtDateBn(h.date)) + '</b> · ' + attEsc(h.type) +
                    (h.note ? ' — ' + attEsc(h.note) : '') + scope +
                    (h.syncStatus === 'pending' ? ' <span class="att-pill att-pill-orange">🟠 Pending</span>' : '') +
                    (h.deletePending ? ' <span class="att-pill att-pill-red">⚠️ মোছা বাকি — পাবলিকে আছে</span>' : '') +
                    (!h.deletePending && h.publicPublished ? ' <span class="att-pill att-pill-blue">✓ পাবলিক করা আছে</span>' : '') + '</div>' +
                    '<span style="display:flex;gap:6px;flex-wrap:wrap">' +
                    (h.deletePending
                        ? '<button type="button" class="btn btn-ghost btn-sm" data-hol-unpub="' + attEsc(h.date) + '">পাবলিক থেকে সরান</button>'
                        : h.publicPublished
                        ? '<button type="button" class="btn btn-ghost btn-sm" data-hol-unpub="' + attEsc(h.date) + '">পাবলিক থেকে সরান</button>'
                        : '<button type="button" class="btn btn-primary btn-sm" data-hol-pub="' + attEsc(h.date) + '">🌐 পাবলিক করুন</button>') +
                    '<button type="button" class="btn btn-ghost btn-sm" data-hol-del="' + attEsc(h.date) + '">🗑 মুছুন</button></span></div>';
            }).join('');
            box.querySelectorAll('[data-hol-pub]').forEach(function (b) {
                b.addEventListener('click', function () {
                    b.disabled = true;
                    window.AttDB.publishHoliday(b.getAttribute('data-hol-pub')).then(function (res) {
                        if (res.ok) { renderHolidayList(); alert('ছুটি পাবলিকে প্রকাশ হয়েছে।'); }
                        else { b.disabled = false; alert('পাবলিক করা যায়নি: ' + (res.error || (res.reason === 'offline' ? 'ইন্টারনেট চালু থাকতে হবে।' : res.reason || 'ত্রুটি'))); }
                    });
                });
            });
            box.querySelectorAll('[data-hol-unpub]').forEach(function (b) {
                b.addEventListener('click', function () {
                    if (!confirm('এই ছুটি পাবলিক সাইট থেকে সরিয়ে দেবেন?')) return;
                    b.disabled = true;
                    window.AttDB.unpublishHoliday(b.getAttribute('data-hol-unpub')).then(function (res) {
                        if (res.ok) { renderHolidayList(); alert('ছুটি পাবলিক থেকে সরানো হয়েছে।'); }
                        else { b.disabled = false; alert('সরানো যায়নি: ' + (res.error || (res.reason === 'offline' ? 'ইন্টারনেট চালু থাকতে হবে।' : res.reason || 'ত্রুটি'))); }
                    });
                });
            });
            box.querySelectorAll('[data-hol-del]').forEach(function (b) {
                b.addEventListener('click', function () {
                    var date = b.getAttribute('data-hol-del');
                    if (!confirm(fmtDateBn(date) + '-এর ছুটি মুছে ফেলবেন?')) return;
                    window.AttDB.deleteHoliday(date).then(function (res) {
                        if (res.ok) renderHolidayList();
                        else alert('মোছা যায়নি: ' + (res.error || (res.reason === 'offline' ? 'ইন্টারনেট চালু থাকতে হবে।' : (res.reason || 'ত্রুটি'))));
                    });
                });
            });
        }).catch(function (e) {
            box.innerHTML = '<div class="att-warn">ছুটির তালিকা লোড করা যায়নি: ' + attEsc(e && e.message ? e.message : e) + '</div>';
        });
    }

    /* ---------------- রিপোর্ট ---------------- */

    function daysInMonth(year, month) { return new Date(year, month, 0).getDate(); }

    function loadMonthRecords(classCode, year, month, onProgress) {
        var total = daysInMonth(year, month);
        var out = {};
        var dates = [];
        for (var d = 1; d <= total; d++) {
            dates.push(year + '-' + (month < 10 ? '0' : '') + month + '-' + (d < 10 ? '0' : '') + d);
        }
        if (!window.AttDB.isOnline()) {
            return window.AttDB.listLocalAttendance().then(function (all) {
                all.forEach(function (r) {
                    if (r.classCode === classCode && r.date.indexOf(year + '-' + (month < 10 ? '0' : '') + month) === 0) out[r.date] = r;
                });
                return out;
            });
        }
        /* সার্ভারের সাথে এই ডিভাইসের Pending/খসড়া হাজিরাও মেলানো হয় —
           নইলে মোবাইলে নেওয়া কিন্তু Sync না হওয়া দিন রিপোর্টে থাকত না,
           আর PC-র রিপোর্টের সাথে মিলত না। Pending দিনে চিহ্ন থাকে। */
        var localP = window.AttDB.listLocalAttendance().then(function (all) {
            all.forEach(function (r) {
                if (r.classCode !== classCode) return;
                if (r.date.indexOf(year + '-' + (month < 10 ? '0' : '') + month) !== 0) return;
                if (['pending', 'failed', 'conflict', 'syncing', 'draft'].indexOf(r.syncStatus) >= 0) {
                    r._pendingLocal = true;
                    out[r.date] = r;
                }
            });
        }).catch(function () {});
        var chain = localP;
        var i = 0;
        var CHUNK = 8;
        function nextChunk() {
            var slice = dates.slice(i, i + CHUNK);
            i += CHUNK;
            if (!slice.length) return Promise.resolve(out);
            if (onProgress) onProgress(i, dates.length);
            return Promise.all(slice.map(function (ds) {
                var read = function () {
                    return fbGet('attendance/' + ds + '/' + classCode)
                        .then(function (snap) { if (snap.exists() && !(out[ds] && out[ds]._pendingLocal)) out[ds] = snap.val(); });
                };
                /* একবার ব্যর্থ হলে আবার চেষ্টা; তবু ব্যর্থ হলে গুনে রাখা হয় —
                   আগে নীরবে বাদ যেত, তাই PC-তে রিপোর্ট ফাঁকা দেখাত, কারণ বোঝা যেত না। */
                return read().catch(function () { return read(); })
                    .catch(function () { out._failedDays = (out._failedDays || 0) + 1; });
            })).then(nextChunk);
        }
        return nextChunk();
    }

    /* ---------------- মাসিক হাজিরা খাতা (গ্রিড) + A4 PDF ---------------- */

    var MONTHS_BN = ['জানুয়ারি', 'ফেব্রুয়ারি', 'মার্চ', 'এপ্রিল', 'মে', 'জুন', 'জুলাই', 'আগস্ট', 'সেপ্টেম্বর', 'অক্টোবর', 'নভেম্বর', 'ডিসেম্বর'];
    var lastMonthly = null;

    function pad2(n) { return n < 10 ? '0' + n : '' + n; }

    function buildMonthlyData(classCode, year, month, students, allRecords, holidays) {
        var total = daysInMonth(year, month);
        var days = [];
        var workingCount = 0;
        for (var d = 1; d <= total; d++) {
            var ds = year + '-' + pad2(month) + '-' + pad2(d);
            var rec = allRecords[ds];
            var kind = 'none';                       // none = হাজিরা নেওয়া হয়নি
            if (holidays[ds]) kind = 'holiday';
            else if (rec && rec.isCompleted) { kind = 'work'; workingCount++; }
            days.push({ d: d, ds: ds, kind: kind, rec: rec });
        }
        var rows = students.map(function (st) {
            var id = studentId(st);
            var cells = [], p = 0, a = 0, l = 0;
            days.forEach(function (day) {
                if (day.kind === 'holiday') { cells.push('H'); return; }
                if (day.kind !== 'work') { cells.push(''); return; }
                if (st.admissionDate && day.ds < st.admissionDate) { cells.push('-'); return; }
                var r = (day.rec.records || {})[id];
                var s = r && r.status;
                if (s === 'present') { cells.push('P'); p++; }
                else if (s === 'absent') { cells.push('A'); a++; }
                else if (s === 'leave') { cells.push('L'); l++; }
                else cells.push('');
            });
            return { st: st, cells: cells, p: p, a: a, l: l };
        });
        return { classCode: classCode, year: year, month: month, days: days, rows: rows, working: workingCount };
    }

    function gridTableHtml(data, cls) {
        var h = '<table class="' + cls + '"><thead><tr>' +
            '<th class="g-roll">রোল</th><th class="g-name">নাম</th>' +
            data.days.map(function (day) {
                return '<th class="g-day g-' + day.kind + '">' + bn(day.d) + '</th>';
            }).join('') +
            '<th class="g-tot g-tp">P</th><th class="g-tot g-ta">A</th><th class="g-tot g-tl">L</th></tr></thead><tbody>';
        data.rows.forEach(function (r) {
            h += '<tr><td class="g-roll">' + bn(r.st.roll) + '</td><td class="g-name">' + attEsc(r.st.name) + '</td>' +
                r.cells.map(function (c, i) {
                    var k = data.days[i].kind;
                    var t = c === 'H' ? '' : c;
                    return '<td class="g-c g-' + k + (c === 'P' ? ' g-P' : c === 'A' ? ' g-A' : c === 'L' ? ' g-L' : '') + '">' + t + '</td>';
                }).join('') +
                '<td class="g-tot g-tp">' + bn(r.p) + '</td><td class="g-tot g-ta">' + bn(r.a) + '</td><td class="g-tot g-tl">' + bn(r.l) + '</td></tr>';
        });
        return h + '</tbody></table>';
    }

    function printMonthlyPdf() {
        if (!lastMonthly) { alert('আগে "রিপোর্ট দেখুন" চাপুন।'); return; }
        var data = lastMonthly;
        var n = data.rows.length;
        var rowH = Math.max(4.2, Math.min(8, 138 / (n + 1)));
        var fs = Math.max(2.6, Math.min(4.2, rowH * 0.62));
        var dayW = 6.1;
        var logo = new URL('madrasa.jpeg', location.href).href;
        var title = 'মাসিক হাজিরা খাতা';
        var sub = CLASS_NAMES[data.classCode] + ' — ' + MONTHS_BN[data.month - 1] + ' ' + bn(data.year);
        var css =
            '@page{size:A4 landscape;margin:7mm}' +
            '*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
            'html,body{margin:0;padding:0;background:#fff;color:#111;font-family:"Hind Siliguri","Noto Sans Bengali","Kalpurush",sans-serif}' +
            '.bar{position:sticky;top:0;background:#0f3d2e;color:#fff;padding:10px;text-align:center;font-size:14px;z-index:5}' +
            '.bar button{font:inherit;font-weight:700;background:#c9a227;color:#0f3d2e;border:0;border-radius:8px;padding:8px 16px;margin-left:8px}' +
            '.sheet{width:283mm;margin:0 auto;padding:2mm 0}' +
            '.hd{display:flex;align-items:center;gap:4mm;border-bottom:.6mm solid #0f3d2e;padding-bottom:2mm;margin-bottom:2mm}' +
            '.hd img{width:15mm;height:15mm;object-fit:cover;border-radius:50%;border:.4mm solid #c9a227}' +
            '.hd .t{flex:1;text-align:center}.hd .m{font-size:5.4mm;font-weight:700;color:#0f3d2e;line-height:1.2}' +
            '.hd .s{font-size:3.6mm;font-weight:600;margin-top:.8mm}' +
            '.hd .r{font-size:3mm;text-align:right;line-height:1.5;min-width:38mm}' +
            'table.g{border-collapse:collapse;width:100%;table-layout:fixed;font-size:' + fs + 'mm}' +
            'table.g th,table.g td{border:.25mm solid #444;text-align:center;padding:0;height:' + rowH + 'mm;line-height:1;overflow:hidden}' +
            'table.g thead th{background:#0f3d2e;color:#fff;font-weight:700;height:' + Math.max(5.5, rowH) + 'mm}' +
            'table.g thead{display:table-header-group}tr{page-break-inside:avoid}' +
            '.g-roll{width:7mm}.g-name{width:46mm;text-align:left!important;padding-left:1mm!important;white-space:nowrap;font-weight:600}' +
            '.g-day{width:' + dayW + 'mm}.g-tot{width:8.5mm;font-weight:700}' +
            'thead .g-holiday{background:#8a8f8a}thead .g-none{background:#3d6a58}' +
            'td.g-holiday{background:#d9dbd7}td.g-none{background:#fff}' +
            'td.g-P{color:#0b6b3a;font-weight:700}' +
            'td.g-A{color:#b3201a;background:#fbd9d5;font-weight:800}' +
            'td.g-L{color:#8a6d1a;background:#fdf0d5;font-weight:700}' +
            '.g-tp{color:#0b6b3a}.g-ta{color:#b3201a}.g-tl{color:#8a6d1a}' +
            'tbody tr:nth-child(even) td.g-name,tbody tr:nth-child(even) td.g-roll{background:#f4f6f2}' +
            '.ft{display:flex;justify-content:space-between;align-items:flex-end;margin-top:2.5mm;font-size:3mm}' +
            '.lg span{display:inline-block;margin-right:3.5mm}.lg b{display:inline-block;min-width:4mm;text-align:center;border:.25mm solid #444;margin-right:1mm;padding:0 .8mm}' +
            '.sg{display:flex;gap:18mm}.sg div{border-top:.3mm solid #222;padding-top:1mm;min-width:32mm;text-align:center}' +
            '@media print{.bar{display:none}.sheet{margin:0}}';
        var html = '<!doctype html><html lang="bn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
            '<title>হাজিরা খাতা — ' + attEsc(sub) + '</title>' +
            '<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Hind+Siliguri:wght@400;600;700&display=swap" rel="stylesheet">' +
            '<style>' + css + '</style></head><body>' +
            '<div class="bar">PDF করতে: প্রিন্ট → "Save as PDF" (কাগজ: A4, Landscape) <button onclick="window.print()">🖨️ PDF / প্রিন্ট</button></div>' +
            '<div class="sheet"><div class="hd"><img src="' + logo + '" alt="" onerror="this.style.display=\'none\'">' +
            '<div class="t"><div class="m">আল হামরা নূরানী মাদ্রাসা</div><div class="s">' + title + ' — ' + attEsc(sub) + '</div></div>' +
            '<div class="r">কার্যদিবস: <b>' + bn(data.working) + '</b> দিন<br>মোট শিক্ষার্থী: <b>' + bn(n) + '</b> জন</div></div>' +
            gridTableHtml(data, 'g') +
            '<div class="ft"><div class="lg"><span><b>P</b>উপস্থিত</span><span><b style="color:#b3201a;background:#fbd9d5">A</b>অনুপস্থিত</span>' +
            '<span><b style="color:#8a6d1a;background:#fdf0d5">L</b>ছুটি</span><span><b style="background:#d9dbd7">&nbsp;</b>ছুটির দিন</span><span><b>&nbsp;</b>হাজিরা নেওয়া হয়নি</span></div>' +
            '<div class="sg"><div>শ্রেণি শিক্ষক</div><div>প্রধান শিক্ষক</div></div></div></div>' +
            '<script>window.addEventListener("load",function(){var go=function(){setTimeout(function(){window.print()},350)};' +
            'if(document.fonts&&document.fonts.ready){Promise.race([document.fonts.ready,new Promise(function(r){setTimeout(r,2500)})]).then(go)}else{go()}});<\/script>' +
            '</body></html>';
        var w = null;
        try { w = window.open('', '_blank'); } catch (e) { w = null; }
        if (w && w.document) {
            w.document.open(); w.document.write(html); w.document.close();
        } else {
            alert('পপআপ বন্ধ আছে — ব্রাউজারে এই সাইটের জন্য পপআপ চালু করে আবার চাপুন।');
        }
    }

    /* ---------------- হাজিরা মোছা ---------------- */

    function initCleanView() {
        var m = $('attCleanMonth');
        if (m && !m.value) {
            var now = new Date();
            now.setMonth(now.getMonth() - 1);
            m.value = now.getFullYear() + '-' + pad2(now.getMonth() + 1);
        }
        var btn = $('attCleanBtn');
        if (btn && !btn.dataset.bound) {
            btn.dataset.bound = '1';
            btn.addEventListener('click', function () {
                var mv = ($('attCleanMonth') || {}).value;
                var cls = ($('attCleanClass') || {}).value;
                var out = $('attCleanOut');
                if (!mv) { alert('মাস বেছে নিন।'); return; }
                var parts = mv.split('-');
                var y = parseInt(parts[0], 10), mo = parseInt(parts[1], 10);
                var label = MONTHS_BN[mo - 1] + ' ' + bn(y) + ' — ' + (cls ? CLASS_NAMES[cls] : 'সব শ্রেণি');
                if (!window.AttDB.isOnline()) { alert('মুছতে ইন্টারনেট লাগবে।'); return; }
                if (!confirm('⚠️ ' + label + '-এর সব হাজিরা Firebase ও এই ডিভাইস থেকে মুছে যাবে। পাবলিক পেজ থেকেও যাবে। ফেরত আনা যাবে না।\n\nআগে মাসিক PDF নামিয়েছেন তো? মুছবেন?')) return;
                btn.disabled = true; btn.textContent = 'মোছা হচ্ছে…';
                window.AttDB.deleteAttendanceMonth(y, mo, cls).then(function (res) {
                    if (res.ok) {
                        out.innerHTML = '<div class="att-note">✅ ' + attEsc(label) + ' — মোছা সম্পন্ন।</div>';
                    } else {
                        out.innerHTML = '<div class="att-warn">মোছা যায়নি: ' + attEsc(res.reason === 'offline' ? 'ইন্টারনেট নেই' : (res.error || res.reason)) + '</div>';
                    }
                    refreshStatusBar();
                }).finally(function () { btn.disabled = false; btn.textContent = '🗑️ মুছুন'; });
            });
        }
    }

    function renderReport() {
        var cls = $('attRepClass');
        var mon = $('attRepMonth');
        var typ = $('attRepType');
        var out = $('attReportOut');
        if (!cls || !mon || !out) return;
        var classCode = cls.value;
        var type = typ ? typ.value : 'monthly';
        var year, month;
        if (type === 'yearly') {
            year = parseInt(($('attRepYear') || {}).value, 10) || new Date().getFullYear();
            month = 0;
        } else {
            var mv = mon.value;
            if (!mv) { alert('মাস নির্বাচন করুন।'); return; }
            var parts = mv.split('-');
            year = parseInt(parts[0], 10);
            month = parseInt(parts[1], 10);
        }
        out.innerHTML = '<div class="att-note">রিপোর্ট তৈরি হচ্ছে…</div>';
        /* ছাত্র তালিকা ও ছুটি শুধু এই ডিভাইসের ক্যাশ থেকে নিলে যে ডিভাইসে
           হাজিরা নেওয়া হয়নি (যেমন PC) সেখানে তালিকা খালি/পুরোনো থাকতে পারে,
           ফলে রিপোর্ট আসে না। অনলাইনে থাকলে আগে Firebase থেকে নতুন করে
           এনে তারপর রিপোর্ট; ব্যর্থ হলে ক্যাশ দিয়েই চলবে (অফলাইন সুবিধা অক্ষত)। */
        var freshP = window.AttDB.isOnline()
            ? Promise.all([
                window.AttDB.syncStudents().catch(function () {}),
                (window.AttDB.refreshHolidaysFromServer
                    ? window.AttDB.refreshHolidaysFromServer().catch(function () {})
                    : Promise.resolve())
              ])
            : Promise.resolve();
        var holidaysP = freshP.then(function () { return window.AttDB.listHolidays(); });
        var studentsP = freshP.then(function () { return window.AttDB.getStudentsByClass(classCode); });
        var monthsToLoad = type === 'yearly'
            ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
            : [month];
        var allRecords = {};
        var chain = Promise.resolve();
        monthsToLoad.forEach(function (m) {
            chain = chain.then(function () {
                return loadMonthRecords(classCode, year, m, function (done, total) {
                    out.innerHTML = '<div class="att-note">রিপোর্ট তৈরি হচ্ছে… (' + bn(done) + '/' + bn(total) + ' দিন)</div>';
                }).then(function (recs) {
                    Object.keys(recs).forEach(function (ds) {
                        if (ds === '_failedDays') allRecords._failedDays = (allRecords._failedDays || 0) + recs[ds];
                        else allRecords[ds] = recs[ds];
                    });
                });
            });
        });
        chain.then(function () {
            return Promise.all([holidaysP, studentsP]);
        }).then(function (parts) {
            var holidays = {};
            parts[0].forEach(function (h) { if (window.AttDB.holidayAppliesTo(h, classCode)) holidays[h.date] = true; });
            var students = parts[1];
            if (!students.length) {
                out.innerHTML = '<div class="att-warn">এই শ্রেণির শিক্ষার্থীর তালিকা পাওয়া যায়নি।</div>';
                return;
            }
            var workingDates = Object.keys(allRecords)
                .filter(function (ds) { return allRecords[ds].isCompleted && !holidays[ds]; })
                .sort();
            var rows = students.map(function (st) {
                var id = studentId(st);
                var wd = 0, p = 0, a = 0, l = 0;
                workingDates.forEach(function (ds) {
                    if (st.admissionDate && ds < st.admissionDate) return;
                    wd++;
                    var r = (allRecords[ds].records || {})[id];
                    if (!r || !r.status) return;
                    if (r.status === 'present') p++;
                    else if (r.status === 'absent') a++;
                    else if (r.status === 'leave') l++;
                });
                var rate = wd > 0 ? (p / wd * 100) : null;
                return { st: st, wd: wd, p: p, a: a, l: l, rate: rate };
            });
            if (type === 'monthly') {
                lastMonthly = buildMonthlyData(classCode, year, month, students, allRecords, holidays);
                out.innerHTML = '<div id="attReportPrint"><h3>মাসিক হাজিরা খাতা — ' + MONTHS_BN[month - 1] + ' ' + bn(year) + ' · ' + attEsc(CLASS_NAMES[classCode]) + '</h3>' +
                    '<p class="att-note">কার্যদিবস: <b>' + bn(lastMonthly.working) + '</b> দিন · P = উপস্থিত, A = অনুপস্থিত, L = ছুটি। ধূসর কলাম = ছুটির দিন, ফাঁকা = হাজিরা নেওয়া হয়নি।' +
                    (Object.keys(allRecords).filter(function (ds) { return allRecords[ds]._pendingLocal; }).length
                        ? ' <b>⚠️ ' + bn(Object.keys(allRecords).filter(function (ds) { return allRecords[ds]._pendingLocal; }).length) + ' দিনের হাজিরা এই ডিভাইস থেকে এখনো Sync হয়নি।</b>' : '') +
                    (window.AttDB.isOnline() ? '' : ' <b>অফলাইন তথ্য।</b>') +
                    (allRecords._failedDays ? ' <b>⚠️ ' + bn(allRecords._failedDays) + ' দিনের তথ্য Firebase থেকে আনা যায়নি — ইন্টারনেট দেখে আবার \'রিপোর্ট দেখুন\' চাপুন।</b>' : '') + '</p>' +
                    '<div class="att-grid-wrap">' + gridTableHtml(lastMonthly, 'att-grid') + '</div>' +
                    '<div class="att-actions"><button type="button" class="btn btn-gold" id="attPdfBtn">📄 A4 PDF নামান</button></div></div>';
                var pb = $('attPdfBtn');
                if (pb) pb.addEventListener('click', printMonthlyPdf);
                var pb0 = $('attPrintBtn');
                if (pb0) pb0.style.display = 'none';
                return;
            }
            var title = type === 'yearly'
                ? 'বার্ষিক রিপোর্ট — ' + bn(year) + ' · ' + attEsc(CLASS_NAMES[classCode])
                : 'মাসিক রিপোর্ট — ' + bn(month) + '/' + bn(year) + ' · ' + attEsc(CLASS_NAMES[classCode]);
            var html = '<div id="attReportPrint"><h3>' + title + '</h3>' +
                '<p class="att-note">কার্যদিবস: ' + bn(workingDates.length) + ' দিন (সম্পূর্ণ হাজিরা আছে এমন দিন; ছুটির দিন বাদ)। ' +
                'যে দিন হাজিরা নেওয়া হয়নি, সে দিন গণনায় আসেনি।' +
                (window.AttDB.isOnline() ? '' : ' <b>অফলাইন তথ্য।</b>') +
                (allRecords._failedDays ? ' <b>⚠️ ' + bn(allRecords._failedDays) + ' দিনের তথ্য আনা যায়নি — আবার চেষ্টা করুন।</b>' : '') + '</p>' +
                '<table class="att-report-table"><thead><tr><th>শিক্ষার্থী</th><th>কার্যদিবস</th><th>উপস্থিত</th><th>অনুপস্থিত</th><th>ছুটি</th><th>উপস্থিতির হার</th></tr></thead><tbody>' +
                rows.map(function (r) {
                    return '<tr><td>' + attEsc(r.st.name) + ' (রোল ' + attEsc(r.st.roll) + ')</td>' +
                        '<td>' + bn(r.wd) + '</td><td>' + bn(r.p) + '</td><td>' + bn(r.a) + '</td><td>' + bn(r.l) + '</td>' +
                        '<td>' + (r.rate === null ? '—' : bnPct(r.rate) + '%') + '</td></tr>';
                }).join('') +
                '</tbody></table></div>';
            out.innerHTML = html;
            var printBtn = $('attPrintBtn');
            if (printBtn) printBtn.style.display = '';
        }).catch(function (e) {
            out.innerHTML = '<div class="att-warn">রিপোর্ট তৈরি করা যায়নি: ' + attEsc(e && e.message ? e.message : e) + '</div>';
        });
    }

    /* ---------------- Bottom Navigation (মোবাইল) ---------------- */

    var bnavBuilt = false;

    function tabClick(tab) {
        var b = document.querySelector('.tab-btn[data-tab="' + tab + '"]');
        if (b) { b.click(); return true; }
        return false;
    }

    function initAdminBottomNav() {
        if (bnavBuilt) return;
        bnavBuilt = true;
        var nav = document.createElement('nav');
        nav.className = 'att-bnav';
        nav.setAttribute('aria-label', 'নিচের মেনু');
        nav.innerHTML =
            '<button type="button" data-bnav="home">🏠<span>হোম</span></button>' +
            '<button type="button" data-bnav="attendance">📝<span>হাজিরা খাতা</span><span class="att-bnav-badge" id="attBnavPending" style="display:none"></span></button>' +
            '<button type="button" data-bnav="sms">💬<span>SMS</span></button>' +
            '<button type="button" data-bnav="payments">💳<span>পেমেন্ট খাতা</span></button>';
        document.body.appendChild(nav);

        /* নিচের বোতাম → পুরোনো ট্যাব (data-tab) */
        var TAB_OF = { home: 'fees', attendance: 'attendance', sms: 'sms', payments: 'online-payments' };
        /* পুরোনো ট্যাব → নিচের বোতামের চিহ্ন (অন্য ট্যাবে কোনোটাই জ্বলে না) */
        var KEY_OF = { fees: 'home', attendance: 'attendance', sms: 'sms', 'online-payments': 'payments' };

        function setActive(key) {
            nav.querySelectorAll('[data-bnav]').forEach(function (b) {
                b.classList.toggle('on', b.getAttribute('data-bnav') === key);
            });
        }

        nav.addEventListener('click', function (e) {
            var b = e.target.closest('[data-bnav]');
            if (!b) return;
            var key = b.getAttribute('data-bnav');
            tabClick(TAB_OF[key]);
            setActive(key);
            if (key === 'home') window.scrollTo({ top: 0, behavior: 'smooth' });
        });

        /* উপরের ট্যাব বদলালে নিচের মেনুর চিহ্ন মেলানো — পুরোনো কোডে হাত দেওয়া হয়নি। */
        document.addEventListener('click', function (e) {
            var t = e.target.closest ? e.target.closest('.tab-btn') : null;
            if (!t || !t.dataset || !t.dataset.tab) return;
            setActive(KEY_OF[t.dataset.tab] || '');
        });
        var activeBtn = document.querySelector('.tab-btn.active');
        if (activeBtn && activeBtn.dataset) setActive(KEY_OF[activeBtn.dataset.tab] || '');
        refreshStatusBar();
    }

    /* ---------------- চালু ---------------- */

    function bootAtt() {
        initAdminBottomNav();
        if (window.AttDB) {
            window.AttDB.open().then(function () {
                if (window.AttDB.isOnline()) syncNow(false);
            }).catch(function () {});
            window.addEventListener('online', function () {
                refreshStatusBar();
                if (window.AttDB) {
                    window.AttDB.syncStudents().catch(function () {});
                    syncNow(false);
                }
            });
            window.addEventListener('offline', function () { refreshStatusBar(); });
            document.addEventListener('visibilitychange', function () {
                if (!document.hidden && window.AttDB && window.AttDB.isOnline()) {
                    syncNow(false);
                    if (attView === 'take' && !attDirty && attClass) renderTakeArea();
                }
            });
            if (navigator.serviceWorker) {
                navigator.serviceWorker.addEventListener('message', function (ev) {
                    if (ev.data && ev.data.type === 'ATTENDANCE_SYNC_NOW') syncNow(false);
                });
            }
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bootAtt);
    } else {
        bootAtt();
    }
})();