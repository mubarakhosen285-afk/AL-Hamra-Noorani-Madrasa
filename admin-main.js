/* =========================================================
           STORAGE ENGINE
        ========================================================= */

        (function initStorage() {

            let localStorageOk = false;

            try {
                const testKey = '__storage_test__';
                localStorage.setItem(testKey, '1');
                localStorage.removeItem(testKey);
                localStorageOk = true;
            } catch (_) {}

            const memCache = {};

            function getLocalKeys(prefix) {
                const keys = [];
                try {
                    for (let i = 0; i < localStorage.length; i++) {
                        const key = localStorage.key(i);
                        if (key && key.startsWith(prefix)) {
                            keys.push(key);
                        }
                    }
                } catch (_) {}
                return keys;
            }

            window.storage = {

                get: function(key) {
                    if (localStorageOk) {
                        try {
                            const val = localStorage.getItem(key);
                            if (val !== null) {
                                memCache[key] = val;
                                return { value: val };
                            }
                        } catch (_) {}
                    }
                    if (Object.prototype.hasOwnProperty.call(memCache, key)) {
                        return { value: memCache[key] };
                    }
                    return null;
                },

                set: function(key, value) {
                    memCache[key] = value;
                    if (localStorageOk) {
                        try {
                            localStorage.setItem(key, value);
                            return { success: true };
                        } catch (_) {
                            return null;
                        }
                    }
                    return null;
                },

                delete: function(key) {
                    delete memCache[key];
                    if (localStorageOk) {
                        try {
                            localStorage.removeItem(key);
                            return { success: true };
                        } catch (_) {}
                    }
                    return null;
                },

                list: function(prefix) {
                    let keys = [];
                    if (localStorageOk) {
                        keys = getLocalKeys(prefix);
                    }
                    for (const k of Object.keys(memCache)) {
                        if (k.startsWith(prefix) && !keys.includes(k)) {
                            keys.push(k);
                        }
                    }
                    return { keys: keys };
                }

            };

            window.__storageHealthy = localStorageOk;

        })();


        /* =========================================================
           GLOBAL STORAGE / FIREBASE
        ========================================================= */

        const SHARED = true;

        const hasRealStorage = (
            typeof window.storage === 'object' &&
            window.storage !== null &&
            typeof window.storage.set === 'function'
        );

        const memStore = {};

        window.firebaseReady = new Promise((resolve) => {
            window.__resolveFirebaseReady = resolve;
        });


        function showStorageBanner() {
            const banner = document.getElementById('storageBanner');
            if (banner) {
                banner.classList.add('show');
            }
        }


        async function waitForFirebase() {
            try {
                const db = await window.firebaseReady;
                return db || window.firebaseDb || null;
            } catch (e) {
                return null;
            }
        }

        /* =========================================================
           অফলাইন Pending Queue (নতুন)
           নেট না থাকলে madrasaData-তে লেখা (বেতন, শিক্ষার্থী, settle ইত্যাদি)
           এই ডিভাইসে জমে থাকে; নেট ফিরলেই (online / প্যানেলে ফিরলে /
           Service Worker Background Sync) নিজে নিজে Firebase-এ Sync হয়।
           বেতনের Paid SMS-ও একইভাবে Pending হয়ে নেট এলে পাঠানো হয়।
           Firebase set-এর await অফলাইনে ঝুলে থাকে না — timeout দিয়ে
           Pending-এ রাখা হয়, তাই অফলাইনে বেতন জমা সঙ্গে সঙ্গে সম্পন্ন দেখায়।
        ========================================================= */
        const PENDING_CLOUD_KEY = 'alhamra_pending_cloud_v1';
        const PENDING_SMS_KEY = 'alhamra_pending_sms_v1';
        let pendingCloudFlushing = false;
        let firebaseDbQuickPromise = null;

        function pendingCloudLoad() {
            try { const v = JSON.parse(localStorage.getItem(PENDING_CLOUD_KEY) || '[]'); return Array.isArray(v) ? v : []; }
            catch (e) { return []; }
        }
        function pendingCloudSave(list) {
            let ok = true;
            try { localStorage.setItem(PENDING_CLOUD_KEY, JSON.stringify(list)); } catch (e) { ok = false; }
            renderPendingFees();
            return ok;
        }
        function pendingCloudQueue(key, value, deleted) {
            const list = pendingCloudLoad();
            const entry = deleted ? { key: key, deleted: true, at: Date.now() } : { key: key, value: value, at: Date.now() };
            const i = list.findIndex(x => x.key === key);
            if (i >= 0) list[i] = entry; else list.push(entry);
            /* জমা রাখা না গেলে false — সফল বলে চালানো হয় না */
            return pendingCloudSave(list);
        }
        function pendingCloudRemove(key) {
            const list = pendingCloudLoad();
            const next = list.filter(x => x.key !== key);
            if (next.length !== list.length) pendingCloudSave(next);
        }
        function pendingSmsLoad() {
            try { const v = JSON.parse(localStorage.getItem(PENDING_SMS_KEY) || '[]'); return Array.isArray(v) ? v : []; }
            catch (e) { return []; }
        }
        function pendingSmsSave(list) {
            try { localStorage.setItem(PENDING_SMS_KEY, JSON.stringify(list)); } catch (e) {}
            renderPendingFees();
        }
        function pendingSmsQueue(entry) {
            const list = pendingSmsLoad();
            const i = list.findIndex(x => x.id === entry.id);
            if (i >= 0) list[i] = entry; else list.push(entry);
            pendingSmsSave(list);
        }
        function pendingSmsRemoveForFee(feeId) {
            const list = pendingSmsLoad();
            const next = list.filter(x => String(x.feeId) !== String(feeId));
            if (next.length !== list.length) pendingSmsSave(next);
        }
        function withTimeout(promise, ms) {
            return Promise.race([
                Promise.resolve(promise),
                new Promise(resolve => setTimeout(() => resolve('__timeout__'), ms))
            ]);
        }
        function quickDb() {
            if (window.firebaseDb) return Promise.resolve(window.firebaseDb);
            if (!firebaseDbQuickPromise) {
                firebaseDbQuickPromise = withTimeout(waitForFirebase(), 6000)
                    .then(v => (v === '__timeout__' ? null : v))
                    .catch(() => null);
            }
            return firebaseDbQuickPromise.then(v => v || window.firebaseDb || null);
        }
        function mirrorToLocal(key, value) {
            /* Firebase থেকে লোড হওয়া শিক্ষার্থী/বেতন তথ্য এই ডিভাইসেও রাখা —
               যাতে পরে নেট না থাকলেও বেতন খাতার লিস্ট আসে। */
            if (!hasRealStorage) return;
            if (!(String(key).indexOf('student:') === 0 || String(key).indexOf('fee:') === 0 || String(key).indexOf('settle:') === 0)) return;
            try {
                const r = window.storage.set(key, value, SHARED);
                if (r && typeof r.catch === 'function') r.catch(function(){});
            } catch (e) {}
        }
        async function flushPendingSms() {
            const list = pendingSmsLoad();
            if (!list.length) return;
            const remain = [];
            for (const entry of list) {
                try {
                    /* বেতনটি মোছা হয়ে গেলে তার SMS আর পাঠানো হবে না */
                    if (entry.feeKey && entry.feeId) {
                        const fees = await getFees(entry.roll || '', entry.className || '');
                        if (!fees.some(f => String(f.id) === String(entry.feeId))) continue;
                    }
                    if (!entry.mobile || !entry.msg) continue;
                    const res = await sendSms(entry.mobile, entry.msg);
                    if (!res || !res.success) {
                        entry.attempts = (entry.attempts || 0) + 1;
                        remain.push(entry);
                    }
                } catch (e) { remain.push(entry); }
            }
            pendingSmsSave(remain);
        }
        async function flushPendingCloud(manual) {
            if (pendingCloudFlushing) return;
            if (navigator.onLine === false) {
                if (manual) alert('ইন্টারনেট নেই। নেট চালু করলেই Pending নিজে নিজে Sync হবে।');
                return;
            }
            const list = pendingCloudLoad();
            const smsList = pendingSmsLoad();
            if (!list.length && !smsList.length) { renderPendingFees(); return; }
            const db = await quickDb();
            if (!db || !window.firebaseFns) {
                if (manual) alert('Firebase সংযোগ হয়নি। লগইন/নেট ঠিক করে আবার Sync করুন।');
                return;
            }
            pendingCloudFlushing = true;
            const remain = [];
            let okCount = 0;
            for (const entry of list) {
                try {
                    if (entry.deleted) {
                        const r = await withTimeout(window.firebaseFns.remove(window.firebaseFns.ref(db, 'madrasaData/' + entry.key)), 12000);
                        if (r === '__timeout__') throw new Error('timeout');
                    } else {
                        const r = await withTimeout(window.firebaseFns.set(window.firebaseFns.ref(db, 'madrasaData/' + entry.key), entry.value), 12000);
                        if (r === '__timeout__') throw new Error('timeout');
                    }
                    if (firebaseDataCache !== null) {
                        if (entry.deleted) delete firebaseDataCache[entry.key];
                        else firebaseDataCache[entry.key] = entry.value;
                    }
                    okCount++;
                } catch (e) { remain.push(entry); }
            }
            pendingCloudSave(remain);
            pendingCloudFlushing = false;
            try { await flushPendingSms(); } catch (e) {}
            renderPendingFees();
            if (okCount > 0) {
                try { await refreshFeesTabData(); } catch (e) {}
                try { smsPanelDirty = true; } catch (e) {}
            }
            if (manual) {
                if (okCount && !remain.length) alert('✅ সব Pending Sync হয়েছে (' + toBn(okCount) + 'টি)।');
                else if (okCount) alert('আংশিক Sync: ' + toBn(okCount) + 'টি সফল, ' + toBn(remain.length) + 'টি Pending আছে। নেট ঠিক করে আবার Sync করুন।');
                else alert('Sync হয়নি। নেট/লগইন ঠিক আছে কি না দেখুন।');
            }
        }
        function renderPendingFees() {
            const box = document.getElementById('pendingFeeBox');
            if (!box) return;
            let cloud = [], sms = [];
            try { cloud = pendingCloudLoad(); sms = pendingSmsLoad(); } catch (e) { return; }
            if (!cloud.length && !sms.length) { box.hidden = true; box.innerHTML = ''; return; }
            box.hidden = false;
            const feePending = cloud.filter(x => String(x.key).indexOf('fee:') === 0).length;
            /* ২৪ ঘণ্টার বেশি পুরনো Pending থাকলে ✕ সতর্কতা — তথ্য নিজে থেকে মোছা হয় না,
               মালিক নেট চালু করে Sync করবেন। */
            const stalePending = cloud.concat(sms).filter(x => x && x.at && (Date.now() - x.at) > 24 * 60 * 60 * 1000).length;
            box.innerHTML = '<h3>⏳ অফলাইনে জমা Pending — ' + toBn(cloud.length + sms.length) + 'টি</h3>' +
                '<p class="pending-adm-sub">ইন্টারনেট ফিরলেই স্বয়ংক্রিয়ভাবে ক্লাউডে Sync হবে' +
                (feePending ? ' (এর মধ্যে বেতন: ' + toBn(feePending) + 'টি)' : '') +
                (sms.length ? ' এবং ' + toBn(sms.length) + 'টি SMS পাঠানো হবে' : '') + '।</p>' +
                (stalePending ? '<p class="pending-adm-sub" style="color:#b3261e;font-weight:700">✕ ' + toBn(stalePending) + 'টি Pending ২৪ ঘণ্টার বেশি পুরনো — ইন্টারনেট চালু করে এখনই Sync করুন। তথ্য মোছা হয়নি, এই ডিভাইসেই আছে।</p>' : '') +
                '<button type="button" class="btn btn-primary" id="syncPendingFeeBtn"' + (pendingCloudFlushing ? ' disabled' : '') + '>' + (pendingCloudFlushing ? 'Sync হচ্ছে...' : '🔄 এখনই Sync করুন') + '</button>';
            const sb = document.getElementById('syncPendingFeeBtn');
            if (sb) sb.addEventListener('click', () => flushPendingCloud(true));
        }
        window.addEventListener('online', () => { flushPendingCloud(false); });
        document.addEventListener('visibilitychange', () => { if (!document.hidden) flushPendingCloud(false); });
        if (navigator.serviceWorker && navigator.serviceWorker.addEventListener) {
            navigator.serviceWorker.addEventListener('message', e => {
                if (e.data && e.data.type === 'ALHAMRA_SYNC_NOW') flushPendingCloud(false);
            });
        }
        try {
            if (navigator.serviceWorker && navigator.serviceWorker.ready) {
                navigator.serviceWorker.ready.then(reg => {
                    if (reg.sync && reg.sync.register) reg.sync.register('alhamra-sync').catch(() => {});
                }).catch(() => {});
            }
        } catch (e) {}
        setTimeout(() => { renderPendingFees(); flushPendingCloud(false); }, 4000);


        /* =========================================================
           FIREBASE CACHE
        ========================================================= */

        let firebaseDataCache = null;
        let firebaseDataLoadPromise = null;


        /* ---------- Firebase (আসল ডেটা) ↔ এই ডিভাইসের কপি মিলিয়ে রাখা ----------
           শিক্ষার্থী/বেতন/settle-এর যে রেকর্ড Firebase-এ আর নেই, ডিভাইস থেকেও মোছা হয়।
           যেগুলো এখনো Sync হয়নি (Pending) সেগুলোতে হাত দেওয়া হয় না।
           অফলাইনে এই ফাংশন চলে না, তাই অফলাইনের কপি যেমন আছে তেমনই থাকে। */
        const PRUNED_BACKUP_KEY = 'alhamra_pruned_backup_v1';
        const recentWrites = new Map(); /* key -> শেষ কবে এই ডিভাইস থেকে লেখা/মোছা হয়েছে */
        const isMirroredKey = k => /^(student|fee|settle):/.test(k);

        function applyCloudData(data, fetchStartedAt) {
            const keep = new Set(pendingCloudLoad().map(x => x.key));
            recentWrites.forEach((at, k) => { if (at >= fetchStartedAt) keep.add(k); });

            const localKeys = new Set(Object.keys(memStore));
            if (hasRealStorage) {
                ['student:', 'fee:', 'settle:'].forEach(p => {
                    try { window.storage.list(p, SHARED).keys.forEach(k => localKeys.add(k)); } catch (e) {}
                });
            }

            const removed = {};
            let changed = false;
            localKeys.forEach(k => {
                if (!isMirroredKey(k) || keep.has(k) || Object.prototype.hasOwnProperty.call(data, k)) return;
                let old = memStore[k];
                if (old === undefined && hasRealStorage) {
                    const r = window.storage.get(k, SHARED);
                    old = r ? r.value : undefined;
                }
                removed[k] = old;
                delete memStore[k];
                if (hasRealStorage) window.storage.delete(k, SHARED);
                changed = true;
            });

            /* সাবধানতা: মোছা কপিগুলো একটি ব্যাকআপে রাখা হয় */
            if (changed) {
                try {
                    const backup = JSON.parse(localStorage.getItem(PRUNED_BACKUP_KEY) || '{}');
                    localStorage.setItem(PRUNED_BACKUP_KEY, JSON.stringify(Object.assign(backup, removed)));
                } catch (e) {}
            }

            Object.keys(data).forEach(k => {
                if (keep.has(k)) return;
                if (memStore[k] !== data[k]) changed = true;
                memStore[k] = data[k];
                mirrorToLocal(k, data[k]);
            });

            const cache = Object.assign({}, data);
            keep.forEach(k => {
                if (Object.prototype.hasOwnProperty.call(memStore, k)) cache[k] = memStore[k];
                else delete cache[k];
            });
            firebaseDataCache = cache;
            return changed;
        }

        async function refreshFromCloud() {
            if (navigator.onLine === false) return false;
            try {
                const db = await quickDb();
                if (!db || !window.firebaseFns) return false;
                const startedAt = Date.now();
                const snap = await withTimeout(window.firebaseFns.get(window.firebaseFns.ref(db, 'madrasaData')), 12000);
                /* পুরো ডেটা ফাঁকা এলে নিরাপত্তার জন্য কিছু মোছা হয় না */
                if (snap === '__timeout__' || !snap.exists()) return false;
                return applyCloudData(snap.val() || {}, startedAt);
            } catch (e) {
                console.warn('Cloud refresh failed:', e);
                return false;
            }
        }

        /* নেট ফিরলে বা অ্যাপে ফিরে এলে কপি মিলিয়ে নেওয়া */
        let lastCloudRefresh = Date.now();
        async function refreshFromCloudAndRedraw() {
            if (Date.now() - lastCloudRefresh < 30000) return;
            lastCloudRefresh = Date.now();
            await flushPendingCloud(false);
            if (!(await refreshFromCloud())) { lastCloudRefresh = 0; return; }
            try { smsPanelDirty = true; await renderStudentsTable(); await refreshFeesTabData(); } catch (e) {}
        }
        window.addEventListener('online', () => { lastCloudRefresh = 0; refreshFromCloudAndRedraw(); });
        document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshFromCloudAndRedraw(); });

        async function loadFirebaseDataCache(db) {

            if (firebaseDataCache !== null) {
                return firebaseDataCache;
            }

            if (firebaseDataLoadPromise) {
                return firebaseDataLoadPromise;
            }

            firebaseDataLoadPromise = (async () => {
                try {
                    const startedAt = Date.now();
                    const snap = await window.firebaseFns.get(
                        window.firebaseFns.ref(db, 'madrasaData')
                    );

                    if (snap.exists()) applyCloudData(snap.val() || {}, startedAt);
                    else firebaseDataCache = {};

                    /* local mirror থেকে আগে আঁকা থাকলে, Firebase-এর আসল ডেটা এলে
                       খাতা/তালিকা পুনরায় আঁকো (একবার) */
                    if (!window.__fbBgRefreshed) {
                        window.__fbBgRefreshed = true;
                        setTimeout(() => {
                            try {
                                if (window.__ledgerInPage && typeof refreshFeesTabData === 'function') {
                                    refreshFeesTabData();
                                }
                            } catch (e) {}
                        }, 0);
                    }

                    return firebaseDataCache;

                } catch (e) {
                    console.warn('Firebase initial data load failed:', e);
                    firebaseDataCache = {};
                    return firebaseDataCache;
                }
            })();

            return firebaseDataLoadPromise;

        }


        /* ---------- লগআউটে এই ডিভাইসের ছাত্র/বেতন কপি মোছা ----------
           student:/fee:/settle: কপি, ছাঁটা ব্যাকআপ, WhatsApp চিহ্ন (মোবাইল নম্বর)
           ও বার্তা-কেন্দ্রের বাছাই মোছা হয়। সেটিংস/PIN/ভয়েস থাকে।
           Pending Queue (sync হয়নি এমন ভর্তি/বেতন/SMS) মোছা হয় না —
           মুছলে সেই তথ্য চিরতরে হারাত; sync করে তারপর লগআউট করা উচিত। */
        function purgeLocalStudentData() {
            const prefixes = ['student:', 'fee:', 'settle:', 'alhamra_msgcenter_sel_'];
            const exact = [PRUNED_BACKUP_KEY, 'alhamra_wa_status_v1'];
            [window.localStorage, window.sessionStorage].forEach(store => {
                try {
                    const doomed = [];
                    for (let i = 0; i < store.length; i++) {
                        const k = store.key(i);
                        if (k && (exact.includes(k) || prefixes.some(pfx => k.indexOf(pfx) === 0))) doomed.push(k);
                    }
                    doomed.forEach(k => store.removeItem(k));
                } catch (e) {}
            });
            Object.keys(memStore).forEach(k => { if (isMirroredKey(k)) delete memStore[k]; });
            firebaseDataCache = null;
            firebaseDataLoadPromise = null;
        }
        window.__purgeLocalStudentData = purgeLocalStudentData;
        (function watchLogoutPurge() {
            if (!document.body || typeof MutationObserver === 'undefined') return;
            let wasUnlocked = !document.body.classList.contains('auth-locked');
            new MutationObserver(() => {
                const locked = document.body.classList.contains('auth-locked');
                if (!locked) { wasUnlocked = true; return; }
                if (wasUnlocked) { wasUnlocked = false; purgeLocalStudentData(); }
            }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
        })();


        async function storeGet(key) {

            if (Object.prototype.hasOwnProperty.call(memStore, key)) {
                return memStore[key];
            }

            if (hasRealStorage) {
                try {
                    const r = await window.storage.get(key, SHARED);
                    if (r && r.value !== undefined) {
                        memStore[key] = r.value;
                        return r.value;
                    }
                } catch (e) {}
            }

            /* অফলাইনে Firebase-এর জন্য অপেক্ষা নয় — লোকাল ডেটাই যথেষ্ট */
            const db = navigator.onLine === false ? null : await quickDb();

            if (db && window.firebaseFns) {
                try {
                    const data = await loadFirebaseDataCache(db);
                    if (Object.prototype.hasOwnProperty.call(data, key)) {
                        memStore[key] = data[key];
                        mirrorToLocal(key, data[key]);
                        return data[key];
                    }
                } catch (e) {
                    console.warn('Firebase read failed:', e);
                }
            }

            return null;

        }


        async function storeSet(key, value) {

            memStore[key] = value;
            recentWrites.set(key, Date.now());

            /* আগে এই ডিভাইসে (অফলাইনেও কাজ হবে), তারপর ক্লাউড */
            if (hasRealStorage) {
                try {
                    const r = await window.storage.set(key, value, SHARED);
                    if (!r) {
                        showStorageBanner();
                    }
                } catch (e) {
                    showStorageBanner();
                }
            }
            if (firebaseDataCache !== null) {
                firebaseDataCache[key] = value;
            }

            if (navigator.onLine === false) {
                return pendingCloudQueue(key, value, false);
            }

            const db = await quickDb();

            if (db && window.firebaseFns) {
                try {
                    const r = await withTimeout(window.firebaseFns.set(
                        window.firebaseFns.ref(db, 'madrasaData/' + key),
                        value
                    ), 12000);
                    if (r === '__timeout__') throw new Error('timeout');
                    pendingCloudRemove(key);
                    return true;
                } catch (e) {
                    console.warn('Firebase write failed (Pending-এ রাখা হলো):', e);
                }
            }

            return pendingCloudQueue(key, value, false);

        }


        async function storeDelete(key) {

            delete memStore[key];
            recentWrites.set(key, Date.now());

            if (firebaseDataCache !== null) {
                delete firebaseDataCache[key];
            }

            if (hasRealStorage) {
                try {
                    await window.storage.delete(key, SHARED);
                } catch (e) {}
            }

            if (navigator.onLine === false) {
                return pendingCloudQueue(key, null, true);
            }

            const db = await quickDb();

            if (db && window.firebaseFns) {
                try {
                    const r = await withTimeout(window.firebaseFns.remove(
                        window.firebaseFns.ref(db, 'madrasaData/' + key)
                    ), 12000);
                    if (r === '__timeout__') throw new Error('timeout');
                    pendingCloudRemove(key);
                    return true;
                } catch (e) {
                    console.warn('Firebase delete failed (Pending-এ রাখা হলো):', e);
                }
            }

            return pendingCloudQueue(key, null, true);

        }


        /* একাধিক key একসাথে (atomic multi-path update): রোল/শ্রেণি বদলে
           আগে delete পরে save-এর মাঝখানে ব্যর্থ হলে রেকর্ড হারাত।
           changes: [{key, value}] — value null মানে delete।
           ক্রম এমন রাখা হয় যাতে Pending flush মাঝখানে থামলেও নতুন রেকর্ড আগে থাকে।
           অনলাইনে update ব্যর্থ/অফলাইনে সবগুলো Pending Queue-তে যায়। */
        async function storeUpdateAtomic(changes) {
            const now = Date.now();
            changes.forEach(c => {
                recentWrites.set(c.key, now);
                if (c.value === null) {
                    delete memStore[c.key];
                    if (firebaseDataCache !== null) delete firebaseDataCache[c.key];
                    if (hasRealStorage) { try { window.storage.delete(c.key, SHARED); } catch (e) {} }
                } else {
                    memStore[c.key] = c.value;
                    if (firebaseDataCache !== null) firebaseDataCache[c.key] = c.value;
                    if (hasRealStorage) { try { window.storage.set(c.key, c.value, SHARED); } catch (e) { showStorageBanner(); } }
                }
            });
            const queueAll = () => {
                let ok = true;
                changes.forEach(c => { if (!pendingCloudQueue(c.key, c.value, c.value === null)) ok = false; });
                return ok;
            };
            if (navigator.onLine === false) return queueAll();
            const db = await quickDb();
            if (db && window.firebaseFns && typeof window.firebaseFns.update === 'function') {
                try {
                    const paths = {};
                    changes.forEach(c => { paths['madrasaData/' + c.key] = c.value; });
                    const r = await withTimeout(window.firebaseFns.update(window.firebaseFns.ref(db), paths), 12000);
                    if (r === '__timeout__') throw new Error('timeout');
                    changes.forEach(c => pendingCloudRemove(c.key));
                    return true;
                } catch (e) {
                    console.warn('Atomic update failed (Pending-এ রাখা হলো):', e);
                }
            }
            return queueAll();
        }


        async function storeListKeys(prefix) {

            const keySet = new Set();

            if (hasRealStorage) {
                try {
                    const r = await window.storage.list(prefix, SHARED);
                    (r && r.keys ? r.keys : []).forEach(k => keySet.add(k));
                } catch (e) {
                    showStorageBanner();
                }
            }

            Object.keys(memStore).forEach(k => {
                if (k.startsWith(prefix)) {
                    keySet.add(k);
                }
            });

            /* এই ডিভাইসের local mirror-এ কী থাকলে সাথে সাথে return —
               পুরো Firebase ডাউনলোডের জন্য অপেক্ষা নয় (খাতা সঙ্গে সঙ্গে আঁকা হয়,
               Firebase cache পরে পেছনে আপডেট হয়ে যাবে) */
            if (keySet.size) {
                return Array.from(keySet);
            }

            /* অফলাইনে Firebase-এর জন্য অপেক্ষা নয় — লোকাল কী দিয়েই লিস্ট হবে */
            const db = navigator.onLine === false ? null : await quickDb();

            if (db && window.firebaseFns) {
                try {
                    const data = await loadFirebaseDataCache(db);
                    Object.keys(data).forEach(k => {
                        if (k.startsWith(prefix)) {
                            keySet.add(k);
                        }
                    });
                } catch (e) {}
            }

            return Array.from(keySet);

        }


        /* =========================================================
           CLASS / STUDENT STORAGE
        ========================================================= */

        const classCodeMap = {
            'শিশু শ্রেণি': 'c0',
            'প্রথম শ্রেণি': 'c1',
            'দ্বিতীয় শ্রেণি': 'c2',
            'তৃতীয় শ্রেণি': 'c3'
        };


        function classCode(className) {
            return classCodeMap[className] || 'legacy';
        }


        async function saveStudent(student) {
            return await storeSet(
                `student:${classCode(student.className)}:${student.roll}`,
                JSON.stringify(student)
            );
        }


        async function getStudent(roll, className) {
            const raw = await storeGet(`student:${classCode(className)}:${roll}`);
            if (!raw) {
                return null;
            }
            try {
                return JSON.parse(raw);
            } catch (e) {
                return null;
            }
        }


        async function deleteStudentStorage(roll, className) {
            await storeDelete(`student:${classCode(className)}:${roll}`);
        }


        async function listStudents() {

            await migrateLegacyData();

            const keys = await storeListKeys('student:');

            const out = [];

            for (const k of keys) {
                const raw = await storeGet(k);
                if (raw) {
                    try {
                        out.push(JSON.parse(raw));
                    } catch (e) {}
                }
            }

            out.sort((a, b) =>
                (parseInt(a.roll) || 0) - (parseInt(b.roll) || 0) ||
                String(a.roll).localeCompare(String(b.roll))
            );

            return out;

        }


        async function getFees(roll, className) {
            const raw = await storeGet(`fee:${classCode(className)}:${roll}`);
            if (!raw) {
                return [];
            }
            try {
                return JSON.parse(raw);
            } catch (e) {
                return [];
            }
        }


        async function saveFees(roll, className, list) {
            return await storeSet(
                `fee:${classCode(className)}:${roll}`,
                JSON.stringify(list)
            );
        }


        async function deleteFeesStorage(roll, className) {
            await storeDelete(`fee:${classCode(className)}:${roll}`);
        }


        let legacyMigrationPromise = null;


        function migrateLegacyData() {

            if (!legacyMigrationPromise) {

                legacyMigrationPromise = (async () => {

                    try {

                        const studentKeys = await storeListKeys('student:');

                        const rollToCode = {};

                        for (const key of studentKeys) {

                            const parts = key.split(':');

                            if (parts.length !== 2) {
                                continue;
                            }

                            const roll = parts[1];

                            const raw = await storeGet(key);

                            if (!raw) {
                                continue;
                            }

                            let student;

                            try {
                                student = JSON.parse(raw);
                            } catch (e) {
                                continue;
                            }

                            const code = classCode(student.className);

                            const newKey = `student:${code}:${roll}`;

                            const existing = await storeGet(newKey);

                            if (!existing) {
                                await storeSet(newKey, raw);
                            }

                            await storeDelete(key);

                            rollToCode[roll] = code;

                        }


                        const feeKeys = await storeListKeys('fee:');

                        for (const key of feeKeys) {

                            const parts = key.split(':');

                            if (parts.length !== 2) {
                                continue;
                            }

                            const roll = parts[1];

                            const raw = await storeGet(key);

                            if (!raw) {
                                continue;
                            }

                            const code = rollToCode[roll] || 'legacy';

                            const newKey = `fee:${code}:${roll}`;

                            const existing = await storeGet(newKey);

                            if (!existing) {
                                await storeSet(newKey, raw);
                            }

                            await storeDelete(key);

                        }

                    } catch (e) {}

                })();

            }

            return legacyMigrationPromise;

        }


        /* =========================================================
           HELPERS
        ========================================================= */

        const banglaDigits = ['০','১','২','৩','৪','৫','৬','৭','৮','৯'];


        function toBn(num) {
            return String(num ?? '').replace(/[0-9]/g, d => banglaDigits[d]);
        }


        function fmtTaka(n) {
            const v = Number(n) || 0;
            return '৳' + toBn(v.toLocaleString('en-IN'));
        }


        const bnMonths = [
            'জানুয়ারি',
            'ফেব্রুয়ারি',
            'মার্চ',
            'এপ্রিল',
            'মে',
            'জুন',
            'জুলাই',
            'আগস্ট',
            'সেপ্টেম্বর',
            'অক্টোবর',
            'নভেম্বর',
            'ডিসেম্বর'
        ];


        const bnMonthsShort = [
            'জানু',
            'ফেব্রু',
            'মার্চ',
            'এপ্রিল',
            'মে',
            'জুন',
            'জুলাই',
            'আগস্ট',
            'সেপ্টে',
            'অক্টো',
            'নভে',
            'ডিসে'
        ];


        function escapeHtml(s) {
            return String(s ?? '').replace(/[&<>"']/g, c => ({
                '&': '&amp;',
                '<': '&lt;',
                '>': '&gt;',
                '"': '&quot;',
                "'": '&#39;'
            }[c]));
        }


        /* =========================================================
           TEXTBEE SMS CONFIGURATION

           IMPORTANT:
           1. নতুন API KEY বসাও
           2. Device ID বসাও
        ========================================================= */

        const SMS_API_URL =
            "https://al-hamra-backend.mubarakhosen285.workers.dev/send-sms";

        const SMS_DEVICE_ID =
            "6a876163300559904608b7b6";

        const MADRASA_NAME =
            "আল হামরা নূরানী মাদ্রাসা, ধানুয়াখালী";


        /* =========================================================
           MOBILE NUMBER NORMALIZER

           বাংলাদেশ:
           017xxxxxxxx
           ০১৭xxxxxxxx
           +88017xxxxxxxx
           88017xxxxxxxx

           সবশেষে:
           +88017xxxxxxxx
        ========================================================= */

        function normalizeMobile(input) {

            if (!input) {
                return '';
            }

            const bnToEnDigits = {
                '০': '0',
                '১': '1',
                '২': '2',
                '৩': '3',
                '৪': '4',
                '৫': '5',
                '৬': '6',
                '৭': '7',
                '৮': '8',
                '৯': '9'
            };

            let s = String(input).trim();

            s = s.replace(/[০-৯]/g, d => bnToEnDigits[d]);
            s = s.replace(/[\s\-.()]+/g, '');
            s = s.replace(/[^0-9+]/g, '');


            /* +88017XXXXXXXX */

            if (s.startsWith('+880')) {
                if (/^(\+8801[3-9]\d{8})$/.test(s)) {
                    return s;
                }
                return '';
            }


            /* 88017XXXXXXXX */

            if (s.startsWith('880')) {
                const local = s.substring(3);
                if (/^01[3-9]\d{8}$/.test(local)) {
                    return '+880' + local.substring(1);
                }
                return '';
            }


            /* 017XXXXXXXX */

            if (/^01[3-9]\d{8}$/.test(s)) {
                return '+880' + s.substring(1);
            }

            return '';

        }


        function fmtAmountPlain(n) {
            const v = Number(n) || 0;
            return v.toLocaleString('en-IN');
        }


        function buildPaidSmsMessage(studentName, month, amount , studentFather) {

            return (
` ${MADRASA_NAME}
    শিক্ষার্থী: ${studentName}
    পিতা: ${studentFather}
    মাস: ${month}
    বেতন: ${fmtAmountPlain(amount)} টাকা
  ${month} মাসের বেতন পরিশোধ করা হয়েছে। ধন্যবাদ।
  বিস্তারিত জানতেঃ https://mubarakhosen285-afk.github.io/All-Hamra-Noorani-Madrasa/`
            );

        }


        function buildDueSmsMessage(studentName, month, amount , studentFather) {

            return (
` ${MADRASA_NAME}
 শিক্ষার্থী: ${studentName}
 পিতা: ${studentFather}
 মাস: ${month}
 বকেয়া বেতন: ${fmtAmountPlain(amount)} টাকা
${month} মাসের বেতন এখনও বকেয়া রয়েছে।
 দয়া করে দ্রুত বেতন পরিশোধ করুন। ধন্যবাদ।
 বিস্তারিত জানতেঃ https://mubarakhosen285-afk.github.io/All-Hamra-Noorani-Madrasa/`
            );

        }


        function buildMultiDueSmsMessage(studentName, roll, months, total) {

            const years = [];

            months.forEach(m => {
                if (!years.includes(Number(m.year))) {
                    years.push(Number(m.year));
                }
            });

            const multiYear = years.length > 1;

            const lines = months
                .map(m =>
                    multiYear
                        ? `${m.name} ${m.year}: ${fmtAmountPlain(m.due)} টাকা`
                        : `${m.name}: ${fmtAmountPlain(m.due)} টাকা`
                )
                .join('\n');

            const yearLine = multiYear ? '' : `সাল: ${years[0]}\n`;

            return (
`${MADRASA_NAME}
শিক্ষার্থী: ${studentName} (রোল ${toBn(roll)})
${yearLine}বকেয়া মাস: ${toBn(months.length)} টি
${lines}
মোট বকেয়া: ${fmtAmountPlain(total)} টাকা
দয়া করে দ্রুত বেতন পরিশোধ করুন। ধন্যবাদ
বিস্তারিত জানতেঃ https://mubarakhosen285-afk.github.io/All-Hamra-Noorani-Madrasa/`
            );

        }


        function buildAdmissionSmsMessage(student) {

            const feeLine = Number(student.monthlyFee) > 0
                ? `মাসিক বেতন: ${fmtAmountPlain(student.monthlyFee)} টাকা\n`
                : '';

            const dateLine = student.admissionDate
                ? `ভর্তির তারিখ: ${toBn(student.admissionDate)}\n`
                : '';

            return (
`${MADRASA_NAME}
আপনার সন্তানের ভর্তি সম্পন্ন হয়েছে।
শিক্ষার্থী: ${student.name}
পিতা: ${student.father}
শ্রেণি: ${student.className}
রোল: ${toBn(student.roll)}
${feeLine}${dateLine}ধন্যবাদ
বিস্তারিত জানতেঃ https://mubarakhosen285-afk.github.io/All-Hamra-Noorani-Madrasa/`
            );

        }


        /* =========================================================
           TEXTBEE SEND SMS

           Correct API:
           x-api-key
           recipients: []
           message
           deviceId
        ========================================================= */

        let __smsInFlight = false;


        function smsSleep(ms) {
            return new Promise(r => setTimeout(r, ms));
        }


        /*
         * নিচের ফাংশনটি এক বা একাধিক নম্বরে একটি বার্তা পাঠায়।
         * একক SMS এবং বাল্ক (নোটিশ/তাগাদা) — দুই জায়গাতেই এটি ব্যবহৃত হয়।
         */

        async function smsApiSend(recipients, message) {

            const list = (recipients || []).filter(Boolean);

            if (!list.length) {
                return {
                    success: false,
                    error: 'কোনো বৈধ মোবাইল নম্বর পাওয়া যায়নি।'
                };
            }

            if (!message || !String(message).trim()) {
                return {
                    success: false,
                    error: 'বার্তা ফাঁকা রাখা যাবে না।'
                };
            }

            /* Worker যাচাই করে — তাই লগইন করা অ্যাডমিনের Firebase ID Token দরকার */

            let idToken = '';

            try {
                const auth = window.firebaseAuth;
                if (!auth || !auth.currentUser) {
                    return {
                        success: false,
                        error: 'লগইন পাওয়া যায়নি। পেজ রিফ্রেশ করে আবার লগইন করুন।'
                    };
                }
                idToken = await auth.currentUser.getIdToken();
            } catch (tokenErr) {
                console.error('Firebase token error:', tokenErr);
                return {
                    success: false,
                    error: 'লগইন টোকেন পাওয়া যায়নি। আবার লগইন করুন।'
                };
            }

            /* একসাথে একাধিক রিকোয়েস্ট না যাওয়ার জন্য অপেক্ষা */

            let waited = 0;

            while (__smsInFlight && waited < 20000) {
                await smsSleep(200);
                waited += 200;
            }

            if (__smsInFlight) {
                return {
                    success: false,
                    error: 'আগের SMS এখনো পাঠানো শেষ হয়নি।'
                };
            }

            __smsInFlight = true;

            try {

                const response = await fetch(SMS_API_URL, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': 'Bearer ' + idToken
                    },
                    body: JSON.stringify({
                        recipients: list,
                        message: message
                    })
                });

                let data = {};

                try {
                    data = await response.json();
                } catch (e) {}

                if (!response.ok || (data && data.success === false)) {

                    let errorMessage = 'HTTP ' + response.status;

                    if (data && data.message) {
                        errorMessage = data.message;
                    } else if (data && data.error) {
                        errorMessage =
                            typeof data.error === 'string'
                                ? data.error
                                : JSON.stringify(data.error);
                    }

                    return { success: false, error: errorMessage };

                }

                return { success: true, data: data };

            } catch (err) {

                console.error('SMS Worker error:', err);

                return {
                    success: false,
                    error: 'Worker-এ পৌঁছানো যায়নি (CORS)। Worker-এর ALLOWED_ORIGIN অবশ্যই ' + location.origin + ' হতে হবে।'
                };

            } finally {

                __smsInFlight = false;

            }

        }


        async function sendSms(mobileRaw, message) {

            const mobile = normalizeMobile(mobileRaw);

            if (!mobile) {
                return {
                    success: false,
                    error: 'মোবাইল নম্বর সঠিক নয়। উদাহরণ: 01883109096'
                };
            }

            return await smsApiSend([mobile], message);

        }


        function showAdmSmsStatus(text, ok) {

            const el = document.getElementById('admSmsStatus');

            if (!el) {
                return;
            }

            el.textContent = text;
            el.style.color = ok ? 'var(--green-deep)' : 'var(--red)';

        }


        function showSmsStatus(text, ok) {

            const el = document.getElementById('smsStatus');

            if (!el) {
                return;
            }

            el.textContent = text;
            el.style.color = ok ? 'var(--green-deep)' : 'var(--red)';

        }


        /* =========================================================
           TAB MANAGEMENT
        ========================================================= */

        document.querySelectorAll('.tab-btn').forEach(btn => {

            btn.addEventListener('click', () => {

                document.querySelectorAll('.tab-btn')
                    .forEach(b => b.classList.remove('active'));

                document.querySelectorAll('.panel')
                    .forEach(p => p.classList.remove('active'));

                btn.classList.add('active');

                document.getElementById('panel-' + btn.dataset.tab)
                    .classList.add('active');

                if (btn.dataset.tab === 'students') {
                    renderStudentsTable();
                }

                if (btn.dataset.tab === 'fees') {
                    renderFeeLedger();
                }

                if (btn.dataset.tab === 'sms') {
                    initSmsPanel();
                    loadPublicNoticeManager();
                }

                if (btn.dataset.tab === 'online-payments') {
                    initOnlinePayments();
                }

                if (btn.dataset.tab === 'admission-apps') {
                    initAdmissionApps();
                }

                if (btn.dataset.tab === 'attendance') {
                    if (typeof initAttendanceTab === 'function') initAttendanceTab();
                }

            });

        });


        /* =========================================================
           MESSAGE
        ========================================================= */

        function showMsg(el, text, ok = true) {

            if (!el || typeof el.classList === 'undefined') {
                return;
            }

            el.textContent = text;

            el.className = 'msg show ' + (ok ? 'ok' : 'err');

            setTimeout(() => {
                el.classList.remove('show');
            }, 3500);

        }


        /* =========================================================
           ADMISSION
        ========================================================= */

        const admissionForm = document.getElementById('admissionForm');

        const admMsg = document.getElementById('admMsg');


        function clearAdmissionForm() {

            admissionForm.reset();
            window.currentStudentPhoto = '';
            updateStudentPhotoPreview('');

            document.getElementById('editingRoll').value = '';
            document.getElementById('editingClass').value = '';
            window.currentApplicationId = '';

            document.getElementById('admFormTitle').textContent = 'নতুন ভর্তি ফরম';

            document.getElementById('submitBtn').textContent = 'ভর্তি ফরম সংরক্ষণ করুন';

            document.getElementById('f_date').valueAsDate = new Date();

        }


        document.getElementById('clearFormBtn')
            .addEventListener('click', clearAdmissionForm);


        /* =========================================================
           STUDENT PHOTO
           ছবিটি ছোট করে Firebase Realtime Database-এ data URL হিসেবে রাখা হবে
        ========================================================= */

        window.currentStudentPhoto = '';

        function updateStudentPhotoPreview(src) {
            const wrap = document.getElementById('photoPreviewWrap');
            const img = document.getElementById('photoPreview');
            if (src && /^(data:image\/|https?:\/\/|blob:)/i.test(String(src))) {
                img.src = src;
                wrap.style.display = 'block';
            } else {
                img.removeAttribute('src');
                wrap.style.display = 'none';
            }
        }

        function compressStudentPhoto(file) {
            return new Promise((resolve, reject) => {
                if (!file || !file.type.startsWith('image/')) {
                    reject(new Error('সঠিক ছবি নির্বাচন করুন।'));
                    return;
                }
                const reader = new FileReader();
                reader.onload = () => {
                    const img = new Image();
                    img.onload = () => {
                        const max = 480;
                        const scale = Math.min(1, max / Math.max(img.width, img.height));
                        const w = Math.max(1, Math.round(img.width * scale));
                        const h = Math.max(1, Math.round(img.height * scale));
                        const canvas = document.createElement('canvas');
                        canvas.width = w;
                        canvas.height = h;
                        const ctx = canvas.getContext('2d');
                        ctx.drawImage(img, 0, 0, w, h);
                        resolve(canvas.toDataURL('image/jpeg', 0.78));
                    };
                    img.onerror = () => reject(new Error('ছবিটি পড়া যায়নি।'));
                    img.src = reader.result;
                };
                reader.onerror = () => reject(new Error('ছবি পড়া যায়নি।'));
                reader.readAsDataURL(file);
            });
        }

        document.getElementById('f_photo').addEventListener('change', async e => {
            const file = e.target.files && e.target.files[0];
            if (!file) return;
            try {
                const photo = await compressStudentPhoto(file);
                window.currentStudentPhoto = photo;
                updateStudentPhotoPreview(photo);
            } catch (err) {
                window.currentStudentPhoto = '';
                updateStudentPhotoPreview('');
                showMsg(admMsg, err.message || 'ছবি নেওয়া যায়নি।', false);
            }
        });

        document.getElementById('removePhotoBtn').addEventListener('click', () => {
            window.currentStudentPhoto = '';
            document.getElementById('f_photo').value = '';
            updateStudentPhotoPreview('');
        });



        /* =========================================================
           অফলাইন ভর্তি Queue
           নেট না থাকলে ভর্তির তথ্য localStorage-তে Pending হিসেবে থাকে;
           নেট ফিরলেই (online event / পেজে ফিরলে / ম্যানুয়াল বাটনে)
           Firebase-এ সংরক্ষণ নিশ্চিত করে Queue থেকে সরানো হয়।
        ========================================================= */
        const ADM_QUEUE_KEY = 'alhamra_pending_admissions_v1';
        let admSyncing = false;
        const admEsc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

        function admPendingLoad() {
            try { const v = JSON.parse(localStorage.getItem(ADM_QUEUE_KEY) || '[]'); return Array.isArray(v) ? v : []; }
            catch (e) { return []; }
        }
        function admPendingSave(list) { localStorage.setItem(ADM_QUEUE_KEY, JSON.stringify(list)); }

        function admQueueStudent(entry) {
            const list = admPendingLoad();
            const i = list.findIndex(x => x.student && entry.student && x.student.studentUid === entry.student.studentUid);
            const idx = i >= 0 ? i : list.length;
            list[idx] = entry;
            try {
                admPendingSave(list);
            } catch (e) {
                if (entry.student && entry.student.photo) {
                    /* ছবি বাদ দিয়ে আবার চেষ্টা — ঠিক এই entry-র জায়গাতেই বসে,
                       তালিকার শেষের অন্য ছাত্রের Pending মুছে নয় */
                    const slim = Object.assign({}, entry.student, { photo: '' });
                    const e2 = Object.assign({}, entry, { student: slim });
                    list[idx] = e2;
                    admPendingSave(list);
                } else throw e;
            }
            renderPendingAdmissions();
            return true;
        }

        function admQueueFromForm(o) {
            const mobile = normalizeMobile(document.getElementById('f_mobile').value);
            if (!mobile) return 'mobile';
            const student = {
                roll: o.roll,
                name: document.getElementById('f_name').value.trim(),
                photo: window.currentStudentPhoto || '',
                father: document.getElementById('f_father').value.trim(),
                className: o.className,
                village: document.getElementById('f_village').value.trim(),
                upazila: document.getElementById('f_upazila').value.trim(),
                district: document.getElementById('f_district').value.trim(),
                guardian: document.getElementById('f_guardian').value.trim(),
                mobile: mobile,
                monthlyFee: document.getElementById('f_fee').value ? Number(document.getElementById('f_fee').value) : 0,
                admissionDate: document.getElementById('f_date').value || '',
                updatedAt: new Date().toISOString()
            };
            if (o.isEditing) {
                try {
                    const raw = (typeof memStore !== 'undefined') ? memStore['student:' + classCode(o.editingClass) + ':' + o.editingRoll] : null;
                    if (raw) {
                        const prev = JSON.parse(raw);
                        ['studentUid', 'enrollmentId', 'status', 'previousClass', 'previousRoll', 'promotedFromYear', 'promotedAt', 'promotionBatchId'].forEach(k => {
                            if (prev[k] !== undefined) student[k] = prev[k];
                        });
                    }
                } catch (e) {}
            }
            if (!student.studentUid) {
                student.studentUid = rbNewId('stu_');
                student.enrollmentId = student.enrollmentId || rbNewId('enr_');
                student.status = 'current';
            }
            if (o.keyChanged) {
                const dupQ = admPendingLoad().some(x => x.student && x.student.className === o.className && String(x.student.roll) === String(o.roll) && x.student.studentUid !== student.studentUid);
                let dupM = false;
                try { dupM = typeof memStore !== 'undefined' && Object.prototype.hasOwnProperty.call(memStore, 'student:' + classCode(o.className) + ':' + o.roll); } catch (e) {}
                if (dupQ || dupM) return 'dup';
            }
            try {
                admQueueStudent({
                    id: rbNewId('adm_'), student: student, isEditing: !!o.isEditing,
                    editingRoll: o.editingRoll || '', editingClass: o.editingClass || '',
                    keyChanged: !!o.keyChanged,
                    sendSms: !o.isEditing && document.getElementById('f_admission_sms').checked && !!mobile,
                    applicationId: (!o.isEditing && window.currentApplicationId) || '',
                    createdAt: Date.now(), error: '', attempts: 0
                });
            } catch (e) {
                /* জমা রাখা যায়নি — সফল বলে চালানো হয় না, ফরম যেমন আছে থাকে */
                return false;
            }
            return true;
        }

        function renderPendingAdmissions() {
            const box = document.getElementById('pendingAdmBox');
            if (!box) return;
            const list = admPendingLoad();
            if (!list.length) { box.hidden = true; box.innerHTML = ''; return; }
            box.hidden = false;
            const items = list.map(en => {
                const st = en.student || {};
                const dt = en.createdAt ? new Date(en.createdAt) : null;
                let when = '';
                try { when = dt ? dt.toLocaleDateString('bn-BD') + ' ' + dt.toLocaleTimeString('bn-BD', { hour: '2-digit', minute: '2-digit' }) : ''; } catch (e) { when = dt ? dt.toLocaleString() : ''; }
                return '<div class="pending-adm-item"><div><b>' + admEsc(st.name || '(নাম নেই)') + '</b> · ' + admEsc(st.className || '') + ' · রোল ' + admEsc(toBn(st.roll || '')) +
                    (en.isEditing ? ' · <span class="pending-adm-tag">সম্পাদনা</span>' : '') +
                    '<div class="pending-adm-meta">নেওয়া হয়েছে: ' + admEsc(when) + (en.attempts ? ' · চেষ্টা: ' + admEsc(toBn(en.attempts)) + ' বার' : '') + '</div>' +
                    (en.error ? '<div class="pending-adm-err">⚠️ ' + admEsc(en.error) + '</div>' : '') +
                    '</div><button type="button" class="btn btn-ghost btn-sm" data-adm-cancel="' + admEsc(en.id) + '">✕ বাতিল</button></div>';
            }).join('');
            box.innerHTML = '<h3>⏳ অফলাইনে নেওয়া ভর্তি (Pending) — ' + toBn(list.length) + 'টি</h3>' +
                '<p class="pending-adm-sub">ইন্টারনেট ফিরলেই স্বয়ংক্রিয়ভাবে ভর্তি সম্পন্ন হবে। চাইলে নিচের বাটনে এখনই Sync করুন।</p>' + items +
                '<button type="button" class="btn btn-primary" id="syncPendingAdmBtn"' + (admSyncing ? ' disabled' : '') + '>' + (admSyncing ? 'Sync হচ্ছে...' : '🔄 এখনই Sync করুন') + '</button>';
            box.querySelectorAll('[data-adm-cancel]').forEach(b => b.addEventListener('click', () => {
                const id = b.getAttribute('data-adm-cancel');
                try { admPendingSave(admPendingLoad().filter(x => x.id !== id)); }
                catch (e) { alert('বাতিল করা যায়নি — ডিভাইসে জায়গা শেষ হতে পারে। Pending তালিকা যেমন ছিল তেমনই আছে।'); return; }
                renderPendingAdmissions();
            }));
            const sb = document.getElementById('syncPendingAdmBtn');
            if (sb) sb.addEventListener('click', () => syncPendingAdmissions(true));
        }

        async function admApplyEntry(entry) {
            const student = entry.student;
            if (!student || !student.roll || !student.className) throw new Error('তথ্য অসম্পূর্ণ — Pending থেকে বাতিল করে আবার ভর্তি করুন।');
            if (!entry.isEditing) {
                const ex = await getStudent(student.roll, student.className);
                if (ex && ex.studentUid !== student.studentUid)
                    throw new Error(student.className + '-এ রোল ' + student.roll + ' এখন অন্য শিক্ষার্থীর। Pending থেকে বাতিল করুন বা রোল বদলে আবার ভর্তি করুন।');
            }
            if (entry.isEditing && entry.keyChanged) {
                const oldFees = await getFees(entry.editingRoll, entry.editingClass);
                /* নতুন রেকর্ড + ফি + পুরোনো মোছা — এক atomic update-এ */
                const okAtomic = await storeUpdateAtomic([
                    { key: 'student:' + classCode(student.className) + ':' + student.roll, value: JSON.stringify(student) },
                    { key: 'fee:' + classCode(student.className) + ':' + student.roll, value: (oldFees && oldFees.length) ? JSON.stringify(oldFees) : null },
                    { key: 'student:' + classCode(entry.editingClass) + ':' + entry.editingRoll, value: null },
                    { key: 'fee:' + classCode(entry.editingClass) + ':' + entry.editingRoll, value: null }
                ]);
                if (!okAtomic) throw new Error('সংরক্ষণ জমা রাখা যায়নি (ডিভাইসে জায়গা শেষ?) — আবার Sync করুন।');
            } else {
                const okSave = await saveStudent(student);
                if (!okSave) throw new Error('সংরক্ষণ জমা রাখা যায়নি (ডিভাইসে জায়গা শেষ?) — আবার Sync করুন।');
            }
            /* storeSet সবসময় true দেয় — তাই Firebase-এ আসলেই গেছে কি না যাচাই করা হয়। */
            const checkRaw = await resultGet('madrasaData/student:' + classCode(student.className) + ':' + student.roll);
            let check = null;
            try { check = typeof checkRaw === 'string' ? JSON.parse(checkRaw) : checkRaw; } catch (e) {}
            if (!check || check.studentUid !== student.studentUid)
                throw new Error('Firebase-এ সংরক্ষণ নিশ্চিত হয়নি — নেট ঠিক করে আবার Sync করুন।');
            if (entry.sendSms && student.mobile) {
                try { await sendSms(student.mobile, buildAdmissionSmsMessage(student)); } catch (e) {}
            }
            if (entry.applicationId && !entry.isEditing) {
                try { await admAppMarkAdmitted(entry.applicationId, student); } catch (e) {}
            }
        }

        async function syncPendingAdmissions(manual) {
            if (admSyncing) return;
            const list = admPendingLoad();
            if (!list.length) { renderPendingAdmissions(); return; }
            if (navigator.onLine === false) {
                if (manual) alert('ইন্টারনেট নেই। নেট চালু করে আবার Sync করুন।');
                return;
            }
            admSyncing = true;
            renderPendingAdmissions();
            let okCount = 0;
            const remain = [];
            for (const entry of list) {
                try { await admApplyEntry(entry); okCount++; }
                catch (e) { entry.error = (e && e.message) || String(e); entry.attempts = (entry.attempts || 0) + 1; remain.push(entry); }
            }
            admSyncing = false;
            let remainSaveFailed = false;
            try { admPendingSave(remain); } catch (e) { remainSaveFailed = true; }
            renderPendingAdmissions();
            if (okCount > 0) {
                try { await renderStudentsTable(); } catch (e) {}
                try { await refreshFeesTabData(); } catch (e) {}
                try { smsPanelDirty = true; } catch (e) {}
            }
            if (remainSaveFailed) alert('⚠️ Sync-এর পর Pending তালিকা এই ডিভাইসে সংরক্ষণ করা যায়নি — তালিকা পুরোনো অবস্থায় থাকতে পারে। পেজ রিফ্রেশ করে যাচাই করুন, একই ভর্তি আবার Sync হলে duplicate হবে না।');
            if (manual) {
                if (okCount && !remain.length) alert('✅ সব Pending ভর্তি Sync হয়েছে (' + toBn(okCount) + 'টি)।');
                else if (okCount) alert('আংশিক Sync হয়েছে: ' + toBn(okCount) + 'টি সফল, ' + toBn(remain.length) + 'টি Pending আছে। কারণ তালিকায় দেখুন।');
                else alert('Sync হয়নি। নেট/লগইন ঠিক আছে কি না দেখুন — Pending তালিকায় কারণ দেওয়া আছে।');
            }
        }

        window.addEventListener('online', () => { syncPendingAdmissions(false); });
        document.addEventListener('visibilitychange', () => { if (!document.hidden) syncPendingAdmissions(false); });
        renderPendingAdmissions();
        setTimeout(() => { syncPendingAdmissions(false); }, 4000);

        admissionForm.addEventListener('submit', async e => {

            e.preventDefault();

            const roll = document.getElementById('f_roll').value.trim();

            const editingRoll = document.getElementById('editingRoll').value.trim();

            const editingClass = document.getElementById('editingClass').value;

            if (!roll) {
                showMsg(admMsg, 'রোল নম্বর আবশ্যক।', false);
                return;
            }

            const className = document.getElementById('f_class').value;

            if (!className) {
                showMsg(admMsg, 'শ্রেণি বাছাই করুন।', false);
                return;
            }

            const isEditing = !!editingRoll;

            const keyChanged =
                !isEditing ||
                editingRoll !== roll ||
                editingClass !== className;

            /* অফলাইন: Firebase-এর কোনো await না করে Pending Queue-তে রাখা হয় */
            if (navigator.onLine === false) {

                const qRes = admQueueFromForm({ roll, className, isEditing, editingRoll, editingClass, keyChanged });

                if (qRes === 'dup') {
                    showMsg(admMsg, className + '-এ রোল নম্বর ' + toBn(roll) + ' ইতিমধ্যে ব্যবহৃত হয়েছে।', false);
                    return;
                }
                if (qRes === 'mobile') {
                    showMsg(admMsg, 'সঠিক বাংলাদেশি মোবাইল নম্বর দিন।', false);
                    return;
                }
                if (qRes) {
                    showMsg(admMsg, '📶 ইন্টারনেট নেই — ভর্তির তথ্য এই ডিভাইসে Pending হিসেবে সংরক্ষণ করা হয়েছে। নেট ফিরলেই স্বয়ংক্রিয়ভাবে ভর্তি সম্পন্ন হবে।', true);
                    clearAdmissionForm();
                    renderPendingAdmissions();
                } else {
                    showMsg(admMsg, 'অফলাইনে সংরক্ষণ করা যায়নি। নেট চালু করে আবার চেষ্টা করুন।', false);
                }
                return;
            }

            if (keyChanged) {

                const existing = await getStudent(roll, className);

                if (existing) {
                    showMsg(
                        admMsg,
                        className + '-এ রোল নম্বর ' + toBn(roll) + ' ইতিমধ্যে ব্যবহৃত হয়েছে।',
                        false
                    );
                    return;
                }

            }

            const student = {

                roll: roll,

                name: document.getElementById('f_name').value.trim(),

                photo: window.currentStudentPhoto || '',

                father: document.getElementById('f_father').value.trim(),

                className: className,

                village: document.getElementById('f_village').value.trim(),

                upazila: document.getElementById('f_upazila').value.trim(),

                district: document.getElementById('f_district').value.trim(),

                guardian: document.getElementById('f_guardian').value.trim(),

                mobile: normalizeMobile(document.getElementById('f_mobile').value),

                monthlyFee: document.getElementById('f_fee').value
                    ? Number(document.getElementById('f_fee').value)
                    : 0,

                admissionDate: document.getElementById('f_date').value || '',

                updatedAt: new Date().toISOString()

            };

            if (!student.mobile) {
                showMsg(admMsg, 'সঠিক বাংলাদেশি মোবাইল নম্বর দিন।', false);
                return;
            }

            /* Permanent student ID: keep on edit, create on new admission */
            const prevStudent = isEditing ? await getStudent(editingRoll, editingClass) : null;
            if (prevStudent) {
                ['studentUid', 'enrollmentId', 'status', 'previousClass', 'previousRoll',
                 'promotedFromYear', 'promotedAt', 'promotionBatchId'].forEach(k => {
                    if (prevStudent[k] !== undefined) student[k] = prevStudent[k];
                });
            }
            if (!student.studentUid) {
                student.studentUid = rbNewId('stu_');
                student.enrollmentId = student.enrollmentId || rbNewId('enr_');
                student.status = 'current';
            }

            const linkedAppId = (!isEditing && window.currentApplicationId) || '';

            const submitBtn = document.getElementById('submitBtn');

            submitBtn.disabled = true;
            submitBtn.textContent = 'সংরক্ষণ হচ্ছে...';

            try {

                let result;
                if (isEditing && keyChanged) {

                    const oldFees = await getFees(editingRoll, editingClass);

                    /* নতুন রেকর্ড + ফি + পুরোনো মোছা — এক atomic update-এ,
                       মাঝখানে ব্যর্থ হলে রেকর্ড হারায় না */
                    result = await storeUpdateAtomic([
                        { key: 'student:' + classCode(className) + ':' + roll, value: JSON.stringify(student) },
                        { key: 'fee:' + classCode(className) + ':' + roll, value: oldFees.length ? JSON.stringify(oldFees) : null },
                        { key: 'student:' + classCode(editingClass) + ':' + editingRoll, value: null },
                        { key: 'fee:' + classCode(editingClass) + ':' + editingRoll, value: null }
                    ]);

                } else {

                    result = await saveStudent(student);

                }

                if (result) {

                    showMsg(
                        admMsg,
                        isEditing
                            ? 'তথ্য হালনাগাদ করা হয়েছে।'
                            : 'ভর্তি ফরম সফলভাবে সংরক্ষণ করা হয়েছে।',
                        true
                    );

                    const sendAdmSms =
                        !isEditing &&
                        document.getElementById('f_admission_sms').checked &&
                        student.mobile;

                    clearAdmissionForm();

                    if (linkedAppId) admAppMarkAdmitted(linkedAppId, student);

                    renderStudentsTable();

                    refreshFeesTabData();

                    smsPanelDirty = true;

                    if (sendAdmSms) {

                        showAdmSmsStatus('ভর্তি নিশ্চিতকরণ SMS পাঠানো হচ্ছে...', true);

                        const res = await sendSms(
                            student.mobile,
                            buildAdmissionSmsMessage(student)
                        );

                        if (res.success) {
                            showAdmSmsStatus('ভর্তি নিশ্চিতকরণ SMS পাঠানো হয়েছে।', true);
                        } else {
                            showAdmSmsStatus(
                                'তথ্য সংরক্ষণ হয়েছে, কিন্তু SMS পাঠানো যায়নি: ' + res.error,
                                false
                            );
                        }

                    } else {

                        showAdmSmsStatus('', true);

                    }

                } else {

                    showMsg(admMsg, 'সংরক্ষণ ব্যর্থ হয়েছে।', false);

                }

            } catch (err) {

                if (navigator.onLine === false) {
                    try {
                        admQueueStudent({
                            id: rbNewId('adm_'), student: student, isEditing: isEditing,
                            editingRoll: editingRoll, editingClass: editingClass, keyChanged: keyChanged,
                            sendSms: !isEditing && document.getElementById('f_admission_sms').checked && !!student.mobile,
                            applicationId: linkedAppId,
                            createdAt: Date.now(), error: '', attempts: 0
                        });
                        showMsg(admMsg, '📶 ইন্টারনেট চলে গেছে — ভর্তির তথ্য Pending হিসেবে এই ডিভাইসে রাখা হয়েছে। নেট ফিরলেই ভর্তি সম্পন্ন হবে।', true);
                        clearAdmissionForm();
                        renderPendingAdmissions();

                        return;
                    } catch (e2) { /* Queue ব্যর্থ হলে নিচের ত্রুটি দেখাবে */ }
                }

                showMsg(
                    admMsg,
                    'ত্রুটি: ' + (err.message || 'অজানা ত্রুটি'),
                    false
                );

            } finally {

                submitBtn.disabled = false;

                submitBtn.textContent = isEditing
                    ? 'হালনাগাদ সংরক্ষণ করুন'
                    : 'ভর্তি ফরম সংরক্ষণ করুন';

            }

        });


        function loadStudentIntoForm(s) {

            document.getElementById('editingRoll').value = s.roll;
            document.getElementById('editingClass').value = s.className || '';

            document.getElementById('f_name').value = s.name || '';

            window.currentStudentPhoto = s.photo || s.image || s.photoUrl || s.imageUrl || '';
            updateStudentPhotoPreview(window.currentStudentPhoto);

            document.getElementById('f_father').value = s.father || '';
            document.getElementById('f_roll').value = s.roll || '';
            document.getElementById('f_class').value = s.className || '';
            document.getElementById('f_fee').value = s.monthlyFee || '';
            document.getElementById('f_village').value = s.village || '';
            document.getElementById('f_upazila').value = s.upazila || '';
            document.getElementById('f_district').value = s.district || '';
            document.getElementById('f_guardian').value = s.guardian || '';
            document.getElementById('f_mobile').value = s.mobile || '';
            document.getElementById('f_date').value = s.admissionDate || '';

            document.getElementById('admFormTitle').textContent =
                'তথ্য সম্পাদনা করুন — রোল ' + toBn(s.roll);

            document.getElementById('submitBtn').textContent = 'হালনাগাদ সংরক্ষণ করুন';

            document.querySelector('.tab-btn[data-tab="admission"]').click();

            window.scrollTo({ top: 0, behavior: 'smooth' });

        }


        /* =========================================================
           CLASS DEFINITIONS
        ========================================================= */

        const classDefs = [
            { key: 'শিশু শ্রেণি', badge: '০' },
            { key: 'প্রথম শ্রেণি', badge: '১' },
            { key: 'দ্বিতীয় শ্রেণি', badge: '২' },
            { key: 'তৃতীয় শ্রেণি', badge: '৩' }
        ];


        const classIconSvg =
            `<svg class="cls-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linecap="round"
                stroke-linejoin="round">

                <path d="M4 19.5V6.2c0-.9.7-1.6 1.6-1.7C7.6 4.3 10 4.6 12 6c2-1.4 4.4-1.7 6.4-1.5.9.1 1.6.8 1.6 1.7v13.3"/>

                <path d="M4 19.5c1.9-.7 4.6-.9 6.4-.5.6.1 1.2.4 1.6.7"/>

                <path d="M20 19.5c-1.9-.7-4.6-.9-6.4-.5-.6.1-1.2.4-1.6.7"/>

                <path d="M12 6v13.7"/>

            </svg>`;


        /* =========================================================
           STUDENTS TABLE
        ========================================================= */

        let allStudentsCache = [];

        let selectedStudentClass = null;


        async function renderStudentsTable() {

            allStudentsCache = await listStudents();

            renderStudentClassCards();

            if (selectedStudentClass) {
                applyStudentClassFilter();
            }

        }


        function renderStudentClassCards() {

            const wrap = document.getElementById('studentClassSelector');

            wrap.innerHTML = classDefs.map(c => {

                const count = allStudentsCache
                    .filter(s => s.className === c.key)
                    .length;

                const activeCls = selectedStudentClass === c.key ? 'active' : '';

                return `
                    <div
                        class="class-card ${activeCls}"
                        onclick="selectStudentClass(${escapeHtml(JSON.stringify(String(c.key)))})">

                        <span class="cls-icon-wrap">
                            ${classIconSvg}
                            <span class="cls-badge">${escapeHtml(c.badge)}</span>
                        </span>

                        <span class="cls-label">${escapeHtml(c.key)}</span>

                        <span class="cls-count">${toBn(count)} জন শিক্ষার্থী</span>

                    </div>
                `;

            }).join('');

        }


        window.selectStudentClass = function(key) {

            selectedStudentClass = key;

            document.getElementById('studentsTopSub').textContent =
                key + ' এর শিক্ষার্থী তালিকা — যেকোনো ঘরে ক্লিক করলেই এখানেই বদলানো যাবে, Enter দিলে জমা হবে।';

            renderStudentClassCards();

            document.getElementById('studentsListArea').style.display = 'block';

            applyStudentClassFilter();

        };


        function applyStudentClassFilter() {

            const q = document.getElementById('studentSearch').value.trim().toLowerCase();

            let list = allStudentsCache.filter(s => s.className === selectedStudentClass);

            if (q) {

                list = list.filter(s =>
                    String(s.roll).toLowerCase().includes(q) ||
                    (s.name || '').toLowerCase().includes(q) ||
                    (s.mobile || '').toLowerCase().includes(q) ||
                    (s.guardian || '').toLowerCase().includes(q)
                );

            }

            drawStudentsTable(list);

        }


        function bnAdmissionDate(v) {
            const m = String(v || '').match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
            if (!m) return v || '-';
            const months = ['জানুয়ারি','ফেব্রুয়ারি','মার্চ','এপ্রিল','মে','জুন','জুলাই','আগস্ট','সেপ্টেম্বর','অক্টোবর','নভেম্বর','ডিসেম্বর'];
            return toBn(Number(m[3])) + ' ' + months[Number(m[2]) - 1] + ' ' + toBn(m[1]);
        }

        function drawStudentsTable(list) {

            const wrap = document.getElementById('studentsTableWrap');

            if (!list.length) {

                wrap.innerHTML = `
                    <div class="empty-state">

                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                            <path d="M4 20c0-4 3.5-6 8-6s8 2 8 6M12 12a4 4 0 100-8 4 4 0 000 8z"/>
                        </svg>

                        <div>এখনো কোনো শিক্ষার্থী ভর্তি করা হয়নি।</div>

                    </div>
                `;

                return;

            }

            const rows = list.map(s => `

                <tr data-roll="${escapeHtml(String(s.roll ?? ''))}" data-class="${escapeHtml(String(s.className || ''))}">

                    <td data-label="রোল" class="student-roll stu-cell" data-field="roll" title="ক্লিক করে এখানেই বদলান">
                        <span class="roll-chip">${escapeHtml(toBn(s.roll))}</span>
                    </td>

                    <td data-label="নাম" class="student-name stu-cell" data-field="name" title="ক্লিক করে এখানেই বদলান">
                        ${(s.photo || s.image || s.photoUrl || s.imageUrl) ? `<img class="stu-thumb" src="${escapeHtml(s.photo || s.image || s.photoUrl || s.imageUrl)}" alt="">` : `<span class="stu-thumb-fallback">${escapeHtml((s.name || '?').trim().charAt(0))}</span>`}<span class="stu-name-text">${escapeHtml(s.name)}</span>
                    </td>

                    <td data-label="শ্রেণি" class="student-class stu-cell" data-field="className" title="ক্লিক করে এখানেই বদলান">
                        <span class="class-badge">${escapeHtml(s.className || '-')}</span>
                    </td>

                    <td data-label="পিতার নাম" class="student-father stu-cell" data-field="father" title="ক্লিক করে এখানেই বদলান">
                        ${escapeHtml(s.father)}
                    </td>

                    <td data-label="ঠিকানা" class="student-address stu-cell" data-field="address" title="ক্লিক করে এখানেই বদলান">
                        ${escapeHtml(s.village)}, ${escapeHtml(s.upazila)}, ${escapeHtml(s.district || '')}
                    </td>

                    <td data-label="অভিভাবক" class="student-guardian stu-cell" data-field="guardian" title="ক্লিক করে এখানেই বদলান">
                        ${escapeHtml(s.guardian)}
                    </td>

                    <td data-label="মোবাইল" class="student-mobile stu-cell" data-field="mobile" title="ক্লিক করে এখানেই বদলান">
                        <span class="stu-mobile-num">${escapeHtml(s.mobile)}</span>
                    </td>

                    <td data-label="মাসিক বেতন" class="student-fee stu-cell" data-field="monthlyFee" title="ক্লিক করে এখানেই বদলান">
                        ${s.monthlyFee ? '<span class="fee-chip">' + escapeHtml(toBn(s.monthlyFee)) + ' টাকা</span>' : '-'}
                    </td>

                    <td data-label="ভর্তির তারিখ" class="student-admdate stu-cell" data-field="admissionDate" title="ক্লিক করে এখানেই বদলান">
                        <span class="adm-date">${escapeHtml(bnAdmissionDate(s.admissionDate))}</span>
                    </td>

                    <td data-label="কার্যক্রম" class="student-actions-cell">

                        <div class="table-actions">

                            <button
                                class="btn btn-ghost btn-sm"
                                onclick="event.stopPropagation();editStudentByRoll(${escapeHtml(JSON.stringify(String(s.roll ?? '')))},${escapeHtml(JSON.stringify(String(s.className || '')))})">
                                ✏️ সংশোধন
                            </button>

                            <button
                                class="btn btn-danger btn-sm"
                                onclick="event.stopPropagation();removeStudent(${escapeHtml(JSON.stringify(String(s.roll ?? '')))},${escapeHtml(JSON.stringify(String(s.className || '')))})">
                                মুছুন
                            </button>

                        </div>

                    </td>

                </tr>

            `).join('');

            wrap.innerHTML = `

                <table class="students-table">

                    <colgroup>
                        <col class="col-roll">
                        <col class="col-name">
                        <col class="col-class">
                        <col class="col-father">
                        <col class="col-addr">
                        <col class="col-guard">
                        <col class="col-mobile">
                        <col class="col-fee">
                        <col class="col-admdate">
                        <col class="col-action">
                    </colgroup>

                    <thead>
                        <tr>
                            <th>রোল</th>
                            <th>নাম</th>
                            <th>শ্রেণি</th>
                            <th>পিতার নাম</th>
                            <th>ঠিকানা</th>
                            <th>অভিভাবক</th>
                            <th>মোবাইল</th>
                            <th>মাসিক বেতন</th>
                            <th>ভর্তির তারিখ</th>
                            <th>কার্যক্রম</th>
                        </tr>
                    </thead>

                    <tbody>
                        ${rows}
                    </tbody>

                </table>

            `;

        }


        document.getElementById('studentSearch').addEventListener('input', () => {

            if (!selectedStudentClass) {
                return;
            }

            applyStudentClassFilter();

        });



        /* ===== সেল-এ ক্লিক করেই এখানে edit (ফলাফল তৈরির মতো) ===== */
        let stuInlineBusy = false;
        const stuFieldLabels = { roll:'রোল', name:'নাম', className:'শ্রেণি', father:'পিতার নাম', address:'ঠিকানা', guardian:'অভিভাবক', mobile:'মোবাইল', monthlyFee:'মাসিক বেতন', admissionDate:'ভর্তির তারিখ' };

        function stuInlineInput(type, value, ph) {
            const inp = document.createElement('input');
            inp.type = type; inp.className = 'stu-inline-input';
            inp.value = value == null ? '' : value;
            if (ph) inp.placeholder = ph;
            return inp;
        }

        async function stuInlineSave(roll, className, field, values) {
            const prev = await getStudent(roll, className);
            if (!prev) throw new Error('শিক্ষার্থীর তথ্য পাওয়া যায়নি।');
            const student = Object.assign({}, prev, values, { updatedAt: new Date().toISOString() });
            if (!String(student.name||'').trim() || !String(student.father||'').trim() ||
                !String(student.village||'').trim() || !String(student.upazila||'').trim() ||
                !String(student.district||'').trim() || !String(student.guardian||'').trim() ||
                !String(student.roll||'').trim() || !student.className)
                throw new Error('ঘর খালি রাখা যাবে না।');
            const mobile = normalizeMobile(student.mobile);
            if (!mobile) throw new Error('সঠিক বাংলাদেশি মোবাইল নম্বর দিন।');
            student.mobile = mobile;
            student.monthlyFee = student.monthlyFee ? Number(student.monthlyFee) : 0;
            if (isNaN(student.monthlyFee) || student.monthlyFee < 0) throw new Error('বেতন ঠিকমতো লিখুন।');
            const keyChanged = String(roll) !== String(student.roll) || className !== student.className;
            let result;
            if (keyChanged) {
                const existing = await getStudent(student.roll, student.className);
                if (existing) throw new Error(student.className + '-এ রোল নম্বর ' + toBn(student.roll) + ' ইতিমধ্যে ব্যবহৃত হয়েছে।');
                const oldFees = await getFees(roll, className);
                result = await storeUpdateAtomic([
                    { key: 'student:' + classCode(student.className) + ':' + student.roll, value: JSON.stringify(student) },
                    { key: 'fee:' + classCode(student.className) + ':' + student.roll, value: oldFees.length ? JSON.stringify(oldFees) : null },
                    { key: 'student:' + classCode(className) + ':' + roll, value: null },
                    { key: 'fee:' + classCode(className) + ':' + roll, value: null }
                ]);
            } else {
                result = await saveStudent(student);
            }
            if (!result) throw new Error('সংরক্ষণ ব্যর্থ হয়েছে। আবার চেষ্টা করুন।');
            return student;
        }

        function stuCellEdit(td) {
            if (stuInlineBusy || td.classList.contains('editing')) return;
            const tr = td.closest('tr'); if (!tr) return;
            const roll = tr.dataset.roll, className = tr.dataset.class, field = td.dataset.field;
            const s = allStudentsCache.find(x => String(x.roll) === String(roll) && x.className === className);
            if (!s) return;
            const oldHtml = td.innerHTML;
            td.classList.add('editing');
            td.innerHTML = '';
            const box = document.createElement('div'); box.className = 'stu-inline-box';
            let inputs = [];
            if (field === 'address') {
                inputs = [stuInlineInput('text', s.village, 'গ্রাম'), stuInlineInput('text', s.upazila, 'উপজেলা'), stuInlineInput('text', s.district, 'জেলা')];
                inputs.forEach(i => box.appendChild(i));
            } else if (field === 'className') {
                const sel = document.createElement('select'); sel.className = 'stu-inline-input';
                classDefs.forEach(c => { const o = document.createElement('option'); o.value = c.key; o.textContent = c.key; if (c.key === s.className) o.selected = true; sel.appendChild(o); });
                inputs = [sel]; box.appendChild(sel);
            } else {
                const type = field === 'admissionDate' ? 'date' : (field === 'monthlyFee' || field === 'roll') ? 'number' : field === 'mobile' ? 'tel' : 'text';
                const inp = stuInlineInput(type, s[field]);
                if (field === 'roll') inp.min = '1';
                if (field === 'monthlyFee') inp.min = '0';
                inputs = [inp]; box.appendChild(inp);
            }
            const hint = document.createElement('small'); hint.className = 'stu-inline-hint';
            hint.textContent = 'Enter = জমা, Esc = বাতিল';
            box.appendChild(hint);
            td.appendChild(box);
            inputs[0].focus(); if (inputs[0].select) inputs[0].select();

            let done = false;
            const cancel = () => { if (done) return; done = true; td.classList.remove('editing'); td.innerHTML = oldHtml; };
            const commit = async () => {
                if (done || stuInlineBusy) return;
                let values = {};
                if (field === 'address') values = { village: inputs[0].value.trim(), upazila: inputs[1].value.trim(), district: inputs[2].value.trim() };
                else if (field === 'monthlyFee') values = { monthlyFee: inputs[0].value === '' ? 0 : Number(inputs[0].value) };
                else values[field] = inputs[0].value.trim();
                // বদল না হলে শুধু বন্ধ
                const unchanged = Object.keys(values).every(k => String(values[k] ?? '') === String(s[k] ?? ''));
                if (unchanged) { cancel(); return; }
                done = true; stuInlineBusy = true;
                box.classList.add('saving'); hint.textContent = 'জমা হচ্ছে...';
                try {
                    const student = await stuInlineSave(roll, className, field, values);
                    if (student.className !== selectedStudentClass) selectedStudentClass = student.className;
                    await renderStudentsTable();
                    document.getElementById('studentsListArea').style.display = 'block';
                    applyStudentClassFilter();
                    refreshFeesTabData(); smsPanelDirty = true;
                    showMsg(document.getElementById('studentsMsg'), '✅ ' + student.name + '-এর ' + (stuFieldLabels[field] || '') + ' বদলে জমা হয়েছে।', true);
                } catch (err) {
                    td.classList.remove('editing'); td.innerHTML = oldHtml;
                    showMsg(document.getElementById('studentsMsg'), '❌ ' + (err.message || 'জমা হয়নি।'), false);
                } finally { stuInlineBusy = false; }
            };
            inputs.forEach(inp => {
                inp.addEventListener('click', e => e.stopPropagation());
                inp.addEventListener('keydown', e => {
                    if (e.key === 'Enter') { e.preventDefault(); commit(); }
                    else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
                });
                inp.addEventListener('blur', () => {
                    setTimeout(() => { if (!box.contains(document.activeElement)) commit(); }, 120);
                });
            });
        }

        document.getElementById('studentsTableWrap').addEventListener('click', e => {
            const td = e.target.closest('td.stu-cell');
            if (td) stuCellEdit(td);
        });

        /* তালিকা থেকেই সংশোধন — ভর্তি পেজে যাওয়া নয় */
        let stuEditPhoto = '';

        function stuEditSetPhoto(src) {
            stuEditPhoto = src || '';
            const img = document.getElementById('stuEditPhotoPreview');
            if (stuEditPhoto && /^(data:image\/|https?:\/\/|blob:)/i.test(stuEditPhoto)) {
                img.src = stuEditPhoto; img.style.display = 'block';
            } else { img.removeAttribute('src'); img.style.display = 'none'; }
        }

        function closeStuEdit() {
            const bd = document.getElementById('stuEditBackdrop');
            bd.classList.remove('open'); bd.setAttribute('aria-hidden', 'true');
            document.body.style.overflow = '';
        }

        window.editStudentByRoll = async function(roll, className) {
            const s = await getStudent(roll, className);
            if (!s) { showMsg(document.getElementById('studentsMsg'), 'শিক্ষার্থীর তথ্য পাওয়া যায়নি।', false); return; }
            document.getElementById('se_editingRoll').value = s.roll ?? '';
            document.getElementById('se_editingClass').value = s.className || '';
            document.getElementById('se_name').value = s.name || '';
            stuEditSetPhoto(s.photo || s.image || s.photoUrl || s.imageUrl || '');
            document.getElementById('se_photo').value = '';
            document.getElementById('se_father').value = s.father || '';
            document.getElementById('se_roll').value = s.roll || '';
            document.getElementById('se_class').value = s.className || '';
            document.getElementById('se_fee').value = s.monthlyFee || '';
            document.getElementById('se_village').value = s.village || '';
            document.getElementById('se_upazila').value = s.upazila || '';
            document.getElementById('se_district').value = s.district || '';
            document.getElementById('se_guardian').value = s.guardian || '';
            document.getElementById('se_mobile').value = s.mobile || '';
            document.getElementById('se_date').value = s.admissionDate || '';
            document.getElementById('stuEditTitle').textContent = 'তথ্য সংশোধন — ' + (s.name || '') + ' (রোল ' + toBn(s.roll) + ')';
            const bd = document.getElementById('stuEditBackdrop');
            bd.classList.add('open'); bd.setAttribute('aria-hidden', 'false');
            document.body.style.overflow = 'hidden';
        };

        document.getElementById('stuEditCancelBtn').addEventListener('click', closeStuEdit);
        document.getElementById('stuEditBackdrop').addEventListener('click', e => {
            if (e.target === e.currentTarget) closeStuEdit();
        });
        document.addEventListener('keydown', e => {
            if (e.key === 'Escape' && document.getElementById('stuEditBackdrop').classList.contains('open')) closeStuEdit();
        });
        document.getElementById('se_removePhoto').addEventListener('click', () => {
            stuEditSetPhoto(''); document.getElementById('se_photo').value = '';
        });
        document.getElementById('se_photo').addEventListener('change', async e => {
            const file = e.target.files && e.target.files[0];
            if (!file) return;
            try { stuEditSetPhoto(await compressStudentPhoto(file)); }
            catch (err) { showMsg(document.getElementById('stuEditMsg'), err.message || 'ছবি নেওয়া যায়নি।', false); }
        });

        document.getElementById('stuEditForm').addEventListener('submit', async e => {
            e.preventDefault();
            const msg = document.getElementById('stuEditMsg');
            const editingRoll = document.getElementById('se_editingRoll').value.trim();
            const editingClass = document.getElementById('se_editingClass').value;
            const roll = document.getElementById('se_roll').value.trim();
            const className = document.getElementById('se_class').value;
            const val = id => document.getElementById(id).value.trim();
            if (!val('se_name') || !val('se_father') || !roll || !className || !val('se_village') || !val('se_upazila') || !val('se_district') || !val('se_guardian')) {
                showMsg(msg, 'তারকা (*) দেওয়া সব ঘর পূরণ করুন।', false); return;
            }
            const mobile = normalizeMobile(val('se_mobile'));
            if (!mobile) { showMsg(msg, 'সঠিক বাংলাদেশি মোবাইল নম্বর দিন।', false); return; }
            const keyChanged = editingRoll !== roll || editingClass !== className;
            if (keyChanged) {
                const existing = await getStudent(roll, className);
                if (existing) { showMsg(msg, className + '-এ রোল নম্বর ' + toBn(roll) + ' ইতিমধ্যে ব্যবহৃত হয়েছে।', false); return; }
            }
            const prev = await getStudent(editingRoll, editingClass);
            const student = Object.assign({}, prev || {}, {
                roll: roll,
                name: val('se_name'),
                photo: stuEditPhoto || '',
                father: val('se_father'),
                className: className,
                village: val('se_village'),
                upazila: val('se_upazila'),
                district: val('se_district'),
                guardian: val('se_guardian'),
                mobile: mobile,
                monthlyFee: document.getElementById('se_fee').value ? Number(document.getElementById('se_fee').value) : 0,
                admissionDate: document.getElementById('se_date').value || '',
                updatedAt: new Date().toISOString()
            });
            const btn = document.getElementById('stuEditSaveBtn');
            btn.disabled = true; btn.textContent = 'সংরক্ষণ হচ্ছে...';
            try {
                let result;
                if (keyChanged) {
                    const oldFees = await getFees(editingRoll, editingClass);
                    result = await storeUpdateAtomic([
                        { key: 'student:' + classCode(className) + ':' + roll, value: JSON.stringify(student) },
                        { key: 'fee:' + classCode(className) + ':' + roll, value: oldFees.length ? JSON.stringify(oldFees) : null },
                        { key: 'student:' + classCode(editingClass) + ':' + editingRoll, value: null },
                        { key: 'fee:' + classCode(editingClass) + ':' + editingRoll, value: null }
                    ]);
                } else {
                    result = await saveStudent(student);
                }
                if (!result) { showMsg(msg, 'সংরক্ষণ ব্যর্থ হয়েছে। আবার চেষ্টা করুন।', false); return; }
                closeStuEdit();
                if (className !== selectedStudentClass) selectedStudentClass = className;
                await renderStudentsTable();
                document.getElementById('studentsListArea').style.display = 'block';
                applyStudentClassFilter();
                refreshFeesTabData();
                smsPanelDirty = true;
                showMsg(document.getElementById('studentsMsg'), '✅ ' + student.name + '-এর তথ্য সংশোধন করে সংরক্ষণ করা হয়েছে।', true);
            } catch (err) {
                showMsg(msg, 'ত্রুটি: ' + (err.message || 'অজানা ত্রুটি'), false);
            } finally {
                btn.disabled = false; btn.textContent = '💾 সংরক্ষণ করুন';
            }
        });


        window.removeStudent = async function(roll, className) {

            if (!confirm('আপনি কি নিশ্চিত এই শিক্ষার্থীর তথ্য ও বেতনের রেকর্ড মুছে ফেলতে চান?')) {
                return;
            }

            await deleteStudentStorage(roll, className);

            await deleteFeesStorage(roll, className);

            renderStudentsTable();

            refreshFeesTabData();

            smsPanelDirty = true;

        };


        /* =========================================================
           FEE REGISTER
        ========================================================= */

        let ledgerYear = new Date().getFullYear();

        let allStudentsFull = [];

        let selectedClass = null;

        let ledgerStudents = [];

        let ledgerFeesByRoll = {};

        let ledgerSearchTerm = '';

        let currentSettleTs = 0;


        document.getElementById('yearLabel').textContent = toBn(ledgerYear);


        document.getElementById('yearPrev').addEventListener('click', () => {

            ledgerYear -= 1;

            document.getElementById('yearLabel').textContent = toBn(ledgerYear);

            drawLedgerTable();

        });


        document.getElementById('yearNext').addEventListener('click', () => {

            ledgerYear += 1;

            document.getElementById('yearLabel').textContent = toBn(ledgerYear);

            drawLedgerTable();

        });


        document.getElementById('ledgerSearch').addEventListener('input', e => {

            ledgerSearchTerm = e.target.value.trim().toLowerCase();

            drawLedgerTable();

        });


        function renderClassCards() {

            const wrap = document.getElementById('classSelector');

            wrap.innerHTML = classDefs.map(c => {

                const count = allStudentsFull
                    .filter(s => s.className === c.key)
                    .length;

                const activeCls = selectedClass === c.key ? 'active' : '';

                return `
                    <div
                        class="class-card ${activeCls}"
                        onclick="openClassLedgerPage(${escapeHtml(JSON.stringify(String(c.key)))})">

                        <span class="cls-icon-wrap">
                            ${classIconSvg}
                            <span class="cls-badge">${escapeHtml(c.badge)}</span>
                        </span>

                        <span class="cls-label">${escapeHtml(c.key)}</span>

                        <span class="cls-count">${toBn(count)} জন শিক্ষার্থী</span>

                    </div>
                `;

            }).join('');

        }


        /* বেতন খাতা এখন একই পেজের ভেতরে খোলে (reload নয়) — fee-ledger.html আগের মতোই আছে, সরাসরি লিংকেও কাজ করবে */
        window.__ledgerInPage = false;

        function ledgerSwitchRender(key) {
            const sw = document.getElementById('ledgerSwitch');
            if (!sw) return;
            sw.innerHTML = classDefs.map(c =>
                `<button type="button" data-ledger-class="${escapeHtml(c.key)}" class="${c.key === key ? 'on' : ''}">${escapeHtml(c.key)}</button>`
            ).join('');
        }

        window.openClassLedgerPage = function(key) {
            window.selectClass(key);   /* async, ভেতরেই ledger-mode চালু হয় */
        };

        window.closeClassLedgerPage = function() {
            window.__ledgerInPage = false;
            document.body.classList.remove('ledger-mode');
            try { history.replaceState(null, '', location.pathname); } catch (e) {}
            const la = document.getElementById('ledgerArea');
            if (la) la.style.display = 'none';
            renderClassCards();
        };

        document.addEventListener('click', function(ev) {
            const back = ev.target.closest && ev.target.closest('#ledgerBackBtn');
            if (back) { window.closeClassLedgerPage(); return; }
            const swb = ev.target.closest && ev.target.closest('[data-ledger-class]');
            if (swb) { window.openClassLedgerPage(swb.getAttribute('data-ledger-class')); }
        });

        window.selectClass = async function(key) {

            selectedClass = key;

            /* একই পেজের ভেতরে খাতা — reload নয় */
            window.__ledgerInPage = true;
            document.body.classList.add('ledger-mode');
            ledgerSwitchRender(key);
            try { history.replaceState(null, '', location.pathname + '?class=' + encodeURIComponent(key)); } catch (e) {}

            document.getElementById('feeTopSub').textContent =
                key + ' এর বেতন খাতা — যেকোনো মাসের ঘরে ক্লিক করে বেতন যোগ করুন।';

            renderClassCards();

            document.getElementById('ledgerArea').style.display = 'block';

            await loadClassLedger(key);

        };


        async function loadClassLedger(key) {

            const wrap = document.getElementById('ledgerWrap');

            wrap.innerHTML = '<div class="loading">বেতন খাতা লোড হচ্ছে...</div>';

            document.getElementById('yearLabel').textContent = toBn(ledgerYear);

            ledgerStudents = allStudentsFull.filter(s => s.className === key);

            ledgerFeesByRoll = {};

            /* সব শিক্ষার্থীর বেতন একসাথে (parallel) — আগে একটা একটা করে পড়ায় দেরি হতো */
            const feeLists = await Promise.all(ledgerStudents.map(s => getFees(s.roll, s.className)));
            ledgerStudents.forEach((s, i) => { ledgerFeesByRoll[s.roll] = feeLists[i]; });

            currentSettleTs = await getSettleTimestamp(key);

            updateSettleDisplay();

            drawLedgerTable();

        }


        async function getSettleTimestamp(className) {

            const raw = await storeGet('settle:' + classCode(className));

            if (!raw) {
                return 0;
            }

            try {
                return Number(JSON.parse(raw).timestamp) || 0;
            } catch (e) {
                return 0;
            }

        }


        async function setSettleTimestamp(className, ts) {

            return await storeSet(
                'settle:' + classCode(className),
                JSON.stringify({ timestamp: ts })
            );

        }


        function computeRunningTotal() {

            let total = 0;

            for (const roll in ledgerFeesByRoll) {

                const list = ledgerFeesByRoll[roll] || [];

                for (const f of list) {
                    if (Number(f.id) > currentSettleTs) {
                        total += Number(f.amount) || 0;
                    }
                }

            }

            return total;

        }


        function updateSettleDisplay() {

            const el = document.getElementById('settleAmt');

            if (el) {
                el.textContent = fmtTaka(computeRunningTotal());
            }

        }


        document.getElementById('settleBtn').addEventListener('click', async () => {

            if (!selectedClass) {
                return;
            }

            if (!confirm('এখন পর্যন্ত হিসাব সম্পন্ন ধরা হবে এবং কাউন্টার শূন্য হয়ে যাবে। এগিয়ে যাবেন?')) {
                return;
            }

            const btn = document.getElementById('settleBtn');

            btn.disabled = true;

            try {

                const ts = Date.now();

                await setSettleTimestamp(selectedClass, ts);

                currentSettleTs = ts;

                updateSettleDisplay();

                showMsg(
                    document.getElementById('feeMsg'),
                    'হিসাব সম্পন্ন ধরা হয়েছে।',
                    true
                );

            } catch (err) {

                showMsg(
                    document.getElementById('feeMsg'),
                    'ত্রুটি ঘটেছে।',
                    false
                );

            } finally {

                btn.disabled = false;

            }

        });


        async function refreshFeesTabData() {

            allStudentsFull = await listStudents();

            renderClassCards();

            if (selectedClass) {
                await loadClassLedger(selectedClass);
            }

        }


        async function renderFeeLedger() {

            await refreshFeesTabData();

        }


        function monthAmount(roll, monthIdx, year) {

            const list = ledgerFeesByRoll[roll] || [];

            return list
                .filter(f =>
                    f.month === bnMonths[monthIdx] &&
                    Number(f.year) === Number(year)
                )
                .reduce((sum, f) => sum + (Number(f.amount) || 0), 0);

        }


        function drawLedgerTable() {

            const wrap = document.getElementById('ledgerWrap');

            let students = ledgerStudents;

            if (ledgerSearchTerm) {

                students = students.filter(s =>
                    String(s.roll).toLowerCase().includes(ledgerSearchTerm) ||
                    (s.name || '').toLowerCase().includes(ledgerSearchTerm) ||
                    (s.father || '').toLowerCase().includes(ledgerSearchTerm)
                );

            }

            if (!students.length) {

                wrap.innerHTML = `
                    <div class="empty-state">

                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                            <path d="M4 20c0-4 3.5-6 8-6s8 2 8 6M12 12a4 4 0 100-8 4 4 0 000 8z"/>
                        </svg>

                        <div>
                            ${
                                ledgerSearchTerm
                                    ? 'কোনো মিল পাওয়া যায়নি।'
                                    : 'এখনো কোনো শিক্ষার্থী ভর্তি করা হয়নি। প্রথমে ভর্তি ফরম পূরণ করুন।'
                            }
                        </div>

                    </div>
                `;

                return;

            }

            const monthTotals = new Array(12).fill(0);

            let grandTotal = 0;

            const bodyRows = students.map(s => {

                let rowTotal = 0;

                const cells = bnMonths.map((mName, idx) => {

                    const amt = monthAmount(s.roll, idx, ledgerYear);

                    monthTotals[idx] += amt;

                    rowTotal += amt;

                    const cellContent = amt > 0
                        ? `<span class="paid-amt">${fmtTaka(amt)}</span>`
                        : `<span class="unpaid-dash">—</span>`;

                    return `
                        <td
                            class="month-cell"
                            onclick="openMonthModal(${escapeHtml(JSON.stringify(String(s.roll ?? '')))}, ${idx}, ${ledgerYear})">
                            ${cellContent}
                        </td>
                    `;

                }).join('');

                grandTotal += rowTotal;

                return `

                    <tr>

                        <td class="col-roll">
                            <span class="roll-chip">${escapeHtml(toBn(s.roll))}</span>
                        </td>

                        <td class="col-name">${escapeHtml(s.name)}</td>

                        <td class="col-father">${escapeHtml(s.father)}</td>

                        ${cells}

                        <td class="col-total">${fmtTaka(rowTotal)}</td>

                    </tr>

                `;

            }).join('');

            const monthHeaders = bnMonthsShort.map(m => `<th>${m}</th>`).join('');

            const footerMonthCells = monthTotals.map(t => `<td>${fmtTaka(t)}</td>`).join('');

            wrap.innerHTML = `

                <table class="ledger">

                    <thead>
                        <tr>
                            <th class="col-roll">রোল</th>
                            <th class="col-name">নাম</th>
                            <th class="col-father">পিতার নাম</th>
                            ${monthHeaders}
                            <th class="col-total">মোট</th>
                        </tr>
                    </thead>

                    <tbody>
                        ${bodyRows}
                    </tbody>

                    <tfoot>
                        <tr>
                            <td class="col-roll"></td>
                            <td class="col-name">সর্বমোট</td>
                            <td class="col-father"></td>
                            ${footerMonthCells}
                            <td class="col-grand">${fmtTaka(grandTotal)}</td>
                        </tr>
                    </tfoot>

                </table>

            `;

        }


        /* =========================================================
           PAYMENT MODAL
        ========================================================= */

        let modalRoll = null;
        let modalClassName = null;
        let modalMonthIdx = null;
        let modalYear = null;


        window.openMonthModal = function(roll, monthIdx, year) {

            const s = ledgerStudents.find(x => String(x.roll) === String(roll));

            if (!s) {
                return;
            }

            modalRoll = roll;
            modalClassName = s.className;
            modalMonthIdx = monthIdx;
            modalYear = year;

            document.getElementById('modalTitle').textContent =
                `${s.name} — ${bnMonths[monthIdx]} ${toBn(year)}`;

            document.getElementById('modalSub').textContent =
                `রোল ${toBn(s.roll)} · পিতা: ${s.father}`;

            document.getElementById('m_amount').value = s.monthlyFee || '';

            document.getElementById('m_date').valueAsDate = new Date();

            document.getElementById('modalMsg').classList.remove('show');

            document.getElementById('smsStatus').textContent = '';

            drawModalExisting();

            document.getElementById('modalOverlay').classList.add('show');

            document.getElementById('m_amount').focus();

        };


        function drawModalExisting() {

            const list = (ledgerFeesByRoll[modalRoll] || []).filter(f =>
                f.month === bnMonths[modalMonthIdx] &&
                Number(f.year) === Number(modalYear)
            );

            const box = document.getElementById('modalExisting');

            if (!list.length) {

                box.innerHTML = `
                    <p style="color:var(--ink-soft);font-size:.85rem;margin:0 0 4px;">
                        এই মাসে এখনো কোনো বেতন যোগ করা হয়নি।
                    </p>
                `;

                return;

            }

            box.innerHTML = list.map(f => `

                <div class="pay-row">

                    <span>
                        ${fmtTaka(f.amount)}
                        ${f.date ? ' · ' + escapeHtml(toBn(f.date)) : ''}
                    </span>

                    <button
                        type="button"
                        class="btn btn-danger btn-sm"
                        onclick="deleteModalPayment(${escapeHtml(JSON.stringify(String(f.id ?? '')))})">
                        মুছুন
                    </button>

                </div>

            `).join('');

        }


        function closeModal() {

            document.getElementById('modalOverlay').classList.remove('show');

            modalRoll = null;
            modalClassName = null;
            modalMonthIdx = null;
            modalYear = null;

        }


        document.getElementById('modalCloseBtn').addEventListener('click', closeModal);

        document.getElementById('modalCancelBtn').addEventListener('click', closeModal);

        document.getElementById('modalOverlay').addEventListener('click', e => {

            if (e.target.id === 'modalOverlay') {
                closeModal();
            }

        });


        /* =========================================================
           ADD PAYMENT + PAID SMS
        ========================================================= */

        document.getElementById('modalPayForm').addEventListener('submit', async e => {

            e.preventDefault();

            const amount = Number(document.getElementById('m_amount').value);

            const modalMsg = document.getElementById('modalMsg');

            if (!amount || amount <= 0) {
                showMsg(modalMsg, 'সঠিক পরিমাণ লিখুন।', false);
                return;
            }

            const submitBtn = e.target.querySelector('button[type="submit"]');

            submitBtn.disabled = true;

            try {

                const student = ledgerStudents.find(
                    x => String(x.roll) === String(modalRoll)
                );

                const entry = {
                    id: Date.now().toString(),
                    month: bnMonths[modalMonthIdx],
                    year: modalYear,
                    amount: amount,
                    date:
                        document.getElementById('m_date').value ||
                        new Date().toISOString().slice(0, 10)
                };

                const list = await getFees(modalRoll, modalClassName);

                list.push(entry);

                await saveFees(modalRoll, modalClassName, list);

                ledgerFeesByRoll[modalRoll] = list;

                document.getElementById('m_amount').value = '';

                drawModalExisting();

                drawLedgerTable();

                updateSettleDisplay();

                showMsg(modalMsg, 'বেতন যোগ করা হয়েছে।', true);


                /* ============================
                   PAID SMS
                   ============================ */

                if (navigator.onLine === false) {

                    /* অফলাইন: বেতন ইতিমধ্যে এই ডিভাইসে জমা + ক্লাউড Pending;
                       SMS-ও Pending রাখা হলো — নেট ফিরলেই Sync-এর পর যাবে। */
                    if (student && student.mobile) {
                        pendingSmsQueue({
                            id: 'sms_' + entry.id, feeId: String(entry.id),
                            roll: String(modalRoll), className: modalClassName,
                            mobile: student.mobile,
                            msg: buildPaidSmsMessage(student.name, bnMonths[modalMonthIdx], amount, student.father),
                            attempts: 0, at: Date.now()
                        });
                    }
                    showSmsStatus('📶 অফলাইনে বেতন জমা হয়েছে (Pending) — নেট ফিরলেই ক্লাউড Sync ও SMS হবে।', true);
                    renderPendingFees();

                } else if (student && student.mobile) {

                    showSmsStatus('বেতন সংরক্ষণ হয়েছে। SMS পাঠানো হচ্ছে...', true);

                    const msg = buildPaidSmsMessage(
                        student.name,
                        bnMonths[modalMonthIdx],
                        amount ,  
                        student.father
                    );

                    const res = await sendSms(student.mobile, msg);

                    if (res.success) {
                        showSmsStatus('বেতন SMS সফলভাবে পাঠানোর হয়েছে।', true);
                    } else {
                        showSmsStatus(
                            'বেতন সংরক্ষণ হয়েছে, কিন্তু SMS পাঠানো যায়নি: ' + res.error,
                            false
                        );
                    }

                } else {

                    showSmsStatus('মোবাইল নম্বর না থাকায় SMS পাঠানো হয়নি।', false);

                }


                /*
                 * SMS status দেখানোর জন্য
                 * modal কিছুক্ষণ খোলা রাখা হচ্ছে।
                 */

                setTimeout(() => {
                    closeModal();
                }, 1800);

            } catch (err) {

                showMsg(
                    modalMsg,
                    'ত্রুটি হয়েছে: ' + (err.message || 'অজানা ত্রুটি'),
                    false
                );

            } finally {

                submitBtn.disabled = false;

            }

        });


        /* =========================================================
           DUE SMS (একজনের জন্য — মডাল থেকে)
        ========================================================= */

        document.getElementById('modalDueAlertBtn').addEventListener('click', async () => {

            const student = ledgerStudents.find(
                x => String(x.roll) === String(modalRoll)
            );

            if (!student) {
                return;
            }

            if (!student.mobile) {
                showSmsStatus('মোবাইল নম্বর না থাকায় SMS পাঠানো যায়নি।', false);
                return;
            }

            if (navigator.onLine === false) {
                showSmsStatus('📶 তাগাদা SMS পাঠাতে ইন্টারনেট লাগবে — নেট চালু করে আবার পাঠান।', false);
                return;
            }

            const paidSoFar = (ledgerFeesByRoll[modalRoll] || [])
                .filter(f =>
                    f.month === bnMonths[modalMonthIdx] &&
                    Number(f.year) === Number(modalYear)
                )
                .reduce((sum, f) => sum + (Number(f.amount) || 0), 0);

            const monthlyFee = Number(student.monthlyFee) || 0;

            const dueAmount = monthlyFee - paidSoFar;

            if (dueAmount <= 0) {
                showSmsStatus('এই মাসের বেতন সম্পূর্ণ পরিশোধিত — তাগাদার প্রয়োজন নেই।', false);
                return;
            }

            const btn = document.getElementById('modalDueAlertBtn');

            btn.disabled = true;

            showSmsStatus('বকেয়া তাগাদা SMS পাঠানো হচ্ছে...', true);

            try {

                const msg = buildDueSmsMessage(
                    student.name,
                    bnMonths[modalMonthIdx],
                    dueAmount ,
                     student.father
                );

                const res = await sendSms(student.mobile, msg);

                if (res.success) {
                    showSmsStatus('বকেয়া তাগাদার SMS সফলভাবে পাঠানো হয়েছে।', true);
                } else {
                    showSmsStatus('SMS পাঠানো যায়নি: ' + res.error, false);
                }

            } finally {

                btn.disabled = false;

            }

        });


        /* =========================================================
           DELETE PAYMENT
        ========================================================= */

        window.deleteModalPayment = async function(id) {

            try {

                const list = await getFees(modalRoll, modalClassName);

                const updated = list.filter(f => f.id !== id);

                await saveFees(modalRoll, modalClassName, updated);

                pendingSmsRemoveForFee(id);

                ledgerFeesByRoll[modalRoll] = updated;

                drawModalExisting();

                drawLedgerTable();

                updateSettleDisplay();

            } catch (err) {

                showMsg(
                    document.getElementById('modalMsg'),
                    'মুছে ফেলা যায়নি।',
                    false
                );

            }

        };



        /* =========================================================
           PUBLIC NOTICE MANAGER
           Firebase paths:
           publicNotices/scrolling
           publicNotices/box
        ========================================================= */

        const PUBLIC_NOTICE_ROOT = 'publicNotices';

        function noticeManagerDb() {
            return waitForFirebase();
        }

        function noticeManagerRef(db, type) {
            return window.firebaseFns.ref(
                db,
                PUBLIC_NOTICE_ROOT + '/' + type
            );
        }

        function makeNoticeId() {
            return String(Date.now()) + '_' +
                Math.random().toString(36).slice(2, 8);
        }

        function noticeDateText(timestamp) {
            if (!timestamp) {
                return '';
            }

            try {
                const d = new Date(Number(timestamp));

                return toBn(d.getDate()) + '/' +
                    toBn(d.getMonth() + 1) + '/' +
                    toBn(d.getFullYear()) + ' ' +
                    toBn(String(d.getHours()).padStart(2, '0')) + ':' +
                    toBn(String(d.getMinutes()).padStart(2, '0'));

            } catch (e) {
                return '';
            }
        }

        /* নোটিসের লেখা পাবলিক পেজে যেমন দেখাবে ঠিক তেমন সাজানো (প্রিভিউ ও তালিকার জন্য)।
           আগে escape করা হয়, তাই HTML/স্ক্রিপ্ট ঢুকতে পারে না।
           লাইন ভাঙা = নতুন লাইন, ফাঁকা লাইন = নতুন অনুচ্ছেদ,
           **লেখা** = মোটা, [লেখা](https://...) = ক্লিকযোগ্য লিংক,
           খালি https:// ঠিকানাও নিজে থেকে ক্লিকযোগ্য হয়।
           শুধু http/https আর tel: লিংক চলবে। */
        function formatNoticeHtml(text) {
            const links = [];
            let raw = String(text ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f]/g, '');
            /* ফোনের কিবোর্ডে আসা ফুলউইডথ বন্ধনী ও ]( এর মাঝের ফাঁকা জায়গা মেনে নেওয়া */
            raw = raw.replace(/［/g, '[').replace(/］/g, ']').replace(/（/g, '(').replace(/）/g, ')').replace(/\]\s+\(/g, '](');
            const stash = (label, url) => {
                links.push('<a href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer">' +
                    escapeHtml(label).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>') + '</a>');
                return '\u0001' + (links.length - 1) + '\u0002';
            };
            raw = raw.replace(/\[([^\]\n]{1,120})\]\(([^)\s]+)\)/g, (m, label, url) => {
                if (!/^(https?:\/\/[^\s<>"']+|tel:\+?[0-9][0-9-]{4,})$/i.test(url)) return m;
                return stash(label.trim() || url, url);
            });
            raw = raw.replace(/https?:\/\/[^\s<>"']+/gi, (m) => {
                let url = m, tail = '';
                while (/[.,;:!?।)\]]$/.test(url)) { tail = url.slice(-1) + tail; url = url.slice(0, -1); }
                return stash(url, url) + tail;
            });
            const paras = escapeHtml(raw)
                .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
                .replace(/\*/g, '')
                .split(/\n{2,}/)
                .map(part => part.trim())
                .filter(Boolean)
                .map(part => '<p>' + part.replace(/\n/g, '<br>') + '</p>')
                .join('');
            return paras.replace(/\u0001(\d+)\u0002/g, (m, i) => links[Number(i)] || '');
        }

        /* আবেদন ফরমের নির্দিষ্ট লিংক — এক চাপে বসে */
        const APPLY_FORM_LINK_SNIPPET = '[এখানে ক্লিক করুন](https://mubarakhosen285-afk.github.io/All-Hamra-Noorani-Madrasa/apply.html)';

        /* টেক্সট বক্সের কার্সরের জায়গায় (বা সিলেক্ট করা লেখার জায়গায়) snippet বসানো */
        function insertSnippetAtCursor(area, snippet) {
            if (!area) { return; }
            const start = typeof area.selectionStart === 'number' ? area.selectionStart : area.value.length;
            const end = typeof area.selectionEnd === 'number' ? area.selectionEnd : area.value.length;
            const before = area.value.slice(0, start);
            const after = area.value.slice(end);
            const padBefore = before && !/[\s\n]$/.test(before) ? ' ' : '';
            const padAfter = after && !/^[\s\n.,;:!?।]/.test(after) ? ' ' : '';
            area.value = before + padBefore + snippet + padAfter + after;
            area.focus();
            const pos = (before + padBefore + snippet).length;
            try { area.setSelectionRange(pos, pos); } catch (e) {}
            area.dispatchEvent(new Event('input', { bubbles: true }));
        }

        function insertApplyFormLink(area) {
            insertSnippetAtCursor(area, APPLY_FORM_LINK_SNIPPET);
            showPublicNoticeMsg('✔ আবেদন ফরমের লিংক বসানো হয়েছে। সংরক্ষণ করলে পাবলিক পেজে সবুজ বাটন হয়ে দেখাবে।', true);
        }

        /* নোটিস বক্সের লেখায় কার্সরের জায়গায় ক্লিকযোগ্য লিংক বসানো */
        function insertNoticeBoxLink() {
            const area = document.getElementById('noticeBoxInput');
            const labelInput = document.getElementById('noticeLinkLabel');
            const urlInput = document.getElementById('noticeLinkUrl');
            if (!area || !urlInput) { return; }

            let url = urlInput.value.trim();
            const label = (labelInput ? labelInput.value.trim() : '') || 'এখানে ক্লিক করুন';

            if (!url) {
                showPublicNoticeMsg('আগে লিংকের ঠিকানা লিখুন (যেমন https://...)।', false);
                urlInput.focus();
                return;
            }
            if (/^www\./i.test(url)) { url = 'https://' + url; }
            if (!/^(https?:\/\/[^\s<>"']+|tel:\+?[0-9][0-9-]{4,})$/i.test(url)) {
                showPublicNoticeMsg('লিংকের ঠিকানা ঠিক মনে হচ্ছে না। https:// দিয়ে শুরু হওয়া ঠিকানা দিন।', false);
                urlInput.focus();
                return;
            }

            const snippet = '[' + label.replace(/[\[\]]/g, '') + '](' + url + ')';
            const start = typeof area.selectionStart === 'number' ? area.selectionStart : area.value.length;
            const end = typeof area.selectionEnd === 'number' ? area.selectionEnd : area.value.length;
            const before = area.value.slice(0, start);
            const after = area.value.slice(end);
            const padBefore = before && !/[\s\n]$/.test(before) ? ' ' : '';
            const padAfter = after && !/^[\s\n.,;:!?।]/.test(after) ? ' ' : '';
            area.value = before + padBefore + snippet + padAfter + after;
            area.focus();
            const pos = (before + padBefore + snippet).length;
            try { area.setSelectionRange(pos, pos); } catch (e) {}
            urlInput.value = '';
            if (labelInput) { labelInput.value = ''; }
            area.dispatchEvent(new Event('input', { bubbles: true }));
            showPublicNoticeMsg('✔ লিংক বসানো হয়েছে। নিচের প্রিভিউতে দেখুন কেমন দেখাবে।', true);
        }

        /* লেখার সময়ই পাবলিক পেজে কেমন দেখাবে তার প্রিভিউ */
        function refreshNoticeBoxPreview() {
            const area = document.getElementById('noticeBoxInput');
            const preview = document.getElementById('noticeBoxPreview');
            if (!area || !preview) { return; }
            const text = area.value.trim();
            preview.innerHTML = text
                ? '<div class="notice-preview-label">পাবলিক পেজে এমন দেখাবে:</div>' + formatNoticeHtml(text)
                : '';
            preview.style.display = text ? '' : 'none';
        }

        function showPublicNoticeMsg(text, ok = true) {
            showMsg(
                document.getElementById('publicNoticeMsg'),
                text,
                ok
            );
        }

        async function getPublicNoticeList(type) {

            const db = await noticeManagerDb();

            if (!db || !window.firebaseFns) {
                throw new Error('Firebase সংযোগ পাওয়া যায়নি।');
            }

            const snap = await window.firebaseFns.get(
                noticeManagerRef(db, type)
            );

            if (!snap.exists()) {
                return [];
            }

            const value = snap.val() || {};

            return Object.entries(value)
                .map(([id, item]) => ({
                    id,
                    ...(item || {})
                }))
                .filter(item => item.text && String(item.text).trim())
                .sort(
                    (a, b) =>
                        Number(b.createdAt || 0) -
                        Number(a.createdAt || 0)
                );
        }

        async function savePublicNotice(type, text) {

            const cleanText = String(text || '').trim();

            if (!cleanText) {
                throw new Error('নোটিস ফাঁকা রাখা যাবে না।');
            }

            const db = await noticeManagerDb();

            if (!db || !window.firebaseFns) {
                throw new Error('Firebase সংযোগ পাওয়া যায়নি।');
            }

            const id = makeNoticeId();

            await window.firebaseFns.set(
                noticeManagerRef(db, type + '/' + id),
                {
                    text: cleanText,
                    createdAt: Date.now(),
                    published: false
                }
            );

            return id;
        }

        /* নোটিসের লেখা বদলানো অথবা পাবলিক/অপাবলিক করা (বাকি তথ্য অপরিবর্তিত) */
        async function updatePublicNotice(type, item, changes) {
            const db = await noticeManagerDb();
            if (!db || !window.firebaseFns) {
                throw new Error('Firebase সংযোগ পাওয়া যায়নি।');
            }
            const next = {
                text: item.text,
                createdAt: item.createdAt || Date.now(),
                published: item.published !== false
            };
            Object.assign(next, changes || {});
            next.text = String(next.text || '').trim();
            if (!next.text) {
                throw new Error('নোটিস ফাঁকা রাখা যাবে না।');
            }
            await window.firebaseFns.set(
                noticeManagerRef(db, type + '/' + item.id),
                next
            );
        }

        async function deletePublicNotice(type, id) {

            const db = await noticeManagerDb();

            if (!db || !window.firebaseFns) {
                throw new Error('Firebase সংযোগ পাওয়া যায়নি।');
            }

            await window.firebaseFns.remove(
                noticeManagerRef(db, type + '/' + id)
            );
        }

        function renderPublicNoticeList(type, list) {

            const boxId = type === 'scrolling' ? 'scrollingNoticeList' : 'noticeBoxList';
            const box = document.getElementById(boxId);
            if (!box) { return; }

            const title = type === 'scrolling' ? 'স্ক্রলিং নোটিসের তালিকা' : 'নোটিস বক্সের তালিকা';

            if (!list.length) {
                box.innerHTML = `<div class="notice-empty">${title} — এখনো কোনো নোটিস যোগ করা হয়নি।</div>`;
                return;
            }

            const byId = {};
            list.forEach(item => { byId[item.id] = item; });

            box.innerHTML = `
                <div style="font-size:.78rem;font-weight:700;color:var(--green-deep);margin-bottom:2px;">${title}</div>
            ` + list.map(item => {
                const live = item.published !== false;
                return `
                <div class="saved-notice nm-item ${live ? 'nm-live' : 'nm-draft'}" data-nid="${escapeHtml(item.id)}">
                    <div class="saved-notice-content">
                        <span class="saved-notice-type">${type === 'scrolling' ? 'স্ক্রলিং' : 'নোটিস বক্স'}</span>
                        <span class="nm-badge ${live ? 'on' : 'off'}">${live ? '🟢 পাবলিকে চালু' : '⚪ পাবলিকে নেই'}</span>
                        <div class="saved-notice-text">${formatNoticeHtml(item.text)}</div>
                        <div class="saved-notice-date">${noticeDateText(item.createdAt)}</div>
                    </div>
                    <div class="nm-actions">
                        <button type="button" class="btn ${live ? 'btn-ghost' : 'btn-gold'} btn-sm" data-na="toggle">${live ? 'পাবলিক থেকে সরান' : 'পাবলিক করুন'}</button>
                        <button type="button" class="btn btn-ghost btn-sm" data-na="edit">সম্পাদনা</button>
                        <button type="button" class="btn btn-danger btn-sm" data-na="delete">ডিলেট</button>
                    </div>
                </div>`;
            }).join('');

            box.querySelectorAll('.nm-item').forEach(row => {

                const item = byId[row.dataset.nid];
                if (!item) { return; }

                const run = async (btn, job, okText) => {
                    btn.disabled = true;
                    try {
                        await job();
                        await loadPublicNoticeManager();
                        showPublicNoticeMsg(okText, true);
                    } catch (err) {
                        console.error(err);
                        btn.disabled = false;
                        showPublicNoticeMsg(err.message || 'কাজটি করা যায়নি।', false);
                    }
                };

                row.querySelector('[data-na="toggle"]').addEventListener('click', function () {
                    const goLive = item.published === false;
                    run(
                        this,
                        () => updatePublicNotice(type, item, { published: goLive }),
                        goLive ? '✔ নোটিসটি পাবলিক পেজে দেখানো হচ্ছে।' : 'নোটিসটি পাবলিক পেজ থেকে সরানো হয়েছে (মোছা হয়নি)।'
                    );
                });

                row.querySelector('[data-na="delete"]').addEventListener('click', function () {
                    if (!confirm('এই নোটিসটি ডিলেট করতে চান?')) { return; }
                    run(this, () => deletePublicNotice(type, item.id), 'নোটিস সফলভাবে ডিলেট করা হয়েছে।');
                });

                row.querySelector('[data-na="edit"]').addEventListener('click', function () {
                    const content = row.querySelector('.saved-notice-text');
                    if (row.querySelector('.nm-edit-area')) { return; }

                    const area = document.createElement('textarea');
                    area.className = 'nm-edit-area';
                    area.value = item.text;
                    area.rows = 10;
                    area.style.minHeight = '240px';
                    area.style.resize = 'vertical';
                    area.style.lineHeight = '1.7';
                    const fitArea = () => {
                        area.style.height = 'auto';
                        area.style.height = Math.min(Math.max(area.scrollHeight + 4, 240), Math.round(window.innerHeight * 0.7)) + 'px';
                    };
                    area.addEventListener('input', fitArea);

                    const linkBar = document.createElement('div');
                    linkBar.className = 'nm-edit-bar';
                    const linkBtn = document.createElement('button');
                    linkBtn.type = 'button'; linkBtn.className = 'btn btn-ghost btn-sm nm-apply-link-btn';
                    linkBtn.textContent = '🔗 আবেদন ফরমের লিংক বসান';
                    linkBtn.addEventListener('click', () => { insertApplyFormLink(area); fitArea(); });
                    linkBar.append(linkBtn);

                    const bar = document.createElement('div');
                    bar.className = 'nm-edit-bar';
                    const ok = document.createElement('button');
                    ok.type = 'button'; ok.className = 'btn btn-primary btn-sm'; ok.textContent = '✔ পরিবর্তন সংরক্ষণ';
                    const no = document.createElement('button');
                    no.type = 'button'; no.className = 'btn btn-ghost btn-sm'; no.textContent = 'বাতিল';
                    bar.append(ok, no);

                    content.style.display = 'none';
                    content.after(area, linkBar, bar);
                    area.focus();
                    fitArea();

                    no.addEventListener('click', () => { area.remove(); linkBar.remove(); bar.remove(); content.style.display = ''; });
                    ok.addEventListener('click', () => {
                        run(ok, () => updatePublicNotice(type, item, { text: area.value }), '✔ নোটিস আপডেট হয়েছে।');
                    });
                });
            });
        }

        async function loadPublicNoticeManager() {

            try {

                const [scrolling, box] = await Promise.all([
                    getPublicNoticeList('scrolling'),
                    getPublicNoticeList('box')
                ]);

                renderPublicNoticeList(
                    'scrolling',
                    scrolling
                );

                renderPublicNoticeList(
                    'box',
                    box
                );

            } catch (err) {

                console.error('Public notice load failed:', err);

                renderPublicNoticeList('scrolling', []);

                renderPublicNoticeList('box', []);

                showPublicNoticeMsg(
                    err.message || 'নোটিস লোড করা যায়নি।',
                    false
                );

            }

        }

        document
            .getElementById('saveScrollingNoticeBtn')
            .addEventListener('click', async () => {

                const input =
                    document.getElementById('scrollingNoticeInput');

                const btn =
                    document.getElementById('saveScrollingNoticeBtn');

                const text = input.value.trim();

                if (!text) {
                    showPublicNoticeMsg(
                        'স্ক্রলিং নোটিস লিখুন।',
                        false
                    );
                    input.focus();
                    return;
                }

                btn.disabled = true;

                try {

                    await savePublicNotice(
                        'scrolling',
                        text
                    );

                    input.value = '';

                    await loadPublicNoticeManager();

                    showPublicNoticeMsg(
                        '✔ স্ক্রলিং নোটিস সংরক্ষিত হয়েছে। পাবলিক পেজে দেখাতে নিচের তালিকা থেকে "পাবলিক করুন" চাপুন।',
                        true
                    );

                } catch (err) {

                    console.error(err);

                    showPublicNoticeMsg(
                        err.message || 'স্ক্রলিং নোটিস যোগ করা যায়নি।',
                        false
                    );

                } finally {

                    btn.disabled = false;

                }

            });

        const insertNoticeLinkBtn = document.getElementById('insertNoticeLinkBtn');
        if (insertNoticeLinkBtn) {
            insertNoticeLinkBtn.addEventListener('click', insertNoticeBoxLink);
        }
        const applyLinkBtnEl = document.getElementById('insertApplyFormLinkBtn');
        if (applyLinkBtnEl) {
            applyLinkBtnEl.addEventListener('click', () => insertApplyFormLink(document.getElementById('noticeBoxInput')));
        }
        const noticeBoxInputEl = document.getElementById('noticeBoxInput');
        if (noticeBoxInputEl) {
            noticeBoxInputEl.addEventListener('input', refreshNoticeBoxPreview);
            refreshNoticeBoxPreview();
        }

        document
            .getElementById('saveNoticeBoxBtn')
            .addEventListener('click', async () => {

                const input =
                    document.getElementById('noticeBoxInput');

                const btn =
                    document.getElementById('saveNoticeBoxBtn');

                const text = input.value.trim();

                if (!text) {
                    showPublicNoticeMsg(
                        'নোটিস বক্সের নোটিস লিখুন।',
                        false
                    );
                    input.focus();
                    return;
                }

                btn.disabled = true;

                try {

                    await savePublicNotice(
                        'box',
                        text
                    );

                    input.value = '';
                    refreshNoticeBoxPreview();

                    await loadPublicNoticeManager();

                    showPublicNoticeMsg(
                        '✔ নোটিস সংরক্ষিত হয়েছে। পাবলিক পেজে দেখাতে নিচের তালিকা থেকে "পাবলিক করুন" চাপুন।',
                        true
                    );

                } catch (err) {

                    console.error(err);

                    showPublicNoticeMsg(
                        err.message || 'নোটিস বক্সের নোটিস যোগ করা যায়নি।',
                        false
                    );

                } finally {

                    btn.disabled = false;

                }

            });

        /* =========================================================
           SMS কেন্দ্র — নোটিশ ও বকেয়া তাগাদা  (নতুন সিস্টেম)
        ========================================================= */

        const SMS_BULK_CHUNK = 20;   /* এক রিকোয়েস্টে সর্বোচ্চ কতটি নম্বর */
        const SMS_GAP_MS = 700;      /* দুই রিকোয়েস্টের মাঝে বিরতি */

        let smsStudentCache = [];
        let smsPanelReady = false;
        let smsPanelDirty = true;
        let smsBusy = false;

        let dueListCache = [];
        let dueContext = { monthIdx: 0, year: 0, className: 'ALL', scope: 'all' };


        const noticeTemplates = {

            holiday:
`আগামী ...... তারিখ মাদ্রাসা বন্ধ থাকবে।
পরবর্তী ক্লাস ...... তারিখ থেকে যথারীতি চলবে।
Visit: https://mubarakhosen285-afk.github.io/All-Hamra-Noorani-Madrasa/`,

            exam:
`আগামী ...... তারিখ থেকে পরীক্ষা শুরু হবে।
সন্তানকে সময়মতো মাদ্রাসায় পাঠানোর জন্য অনুরোধ করা হলো।
Visit: https://mubarakhosen285-afk.github.io/All-Hamra-Noorani-Madrasa/`,

            meeting:
`আগামী ...... তারিখ সকাল ...... টায় অভিভাবক সভা অনুষ্ঠিত হবে।
সকল অভিভাবকের উপস্থিতি কামনা করা হচ্ছে।
Visit: https://mubarakhosen285-afk.github.io/All-Hamra-Noorani-Madrasa/`,

            fee:
`চলতি মাসের বেতন পরিশোধের কার্যক্রম চলতেছে ।
দয়া করে নির্ধারিত সময়ের মধ্যে বেতন পরিশোধ করুন। 
Visit: https://mubarakhosen285-afk.github.io/All-Hamra-Noorani-Madrasa/`

        };


        function fillSmsClassSelect(sel) {

            if (!sel) {
                return;
            }

            sel.innerHTML =
                `<option value="ALL">সকল শ্রেণি (সবাই)</option>` +
                classDefs.map(c =>
                    `<option value="${escapeHtml(c.key)}">${escapeHtml(c.key)}</option>`
                ).join('');

        }


        function fillDueMonthYear() {

            const mSel = document.getElementById('due_month');
            const ySel = document.getElementById('due_year');

            const now = new Date();

            mSel.innerHTML = bnMonths
                .map((m, i) => `<option value="${i}">${m}</option>`)
                .join('');

            mSel.value = String(now.getMonth());

            const y = now.getFullYear();

            let opts = '';

            for (let i = y - 3; i <= y + 1; i++) {
                opts += `<option value="${i}">${toBn(i)}</option>`;
            }

            ySel.innerHTML = opts;
            ySel.value = String(y);

        }


        /* ---------- প্রাপক তালিকা ও নম্বর বাছাই ---------- */

        let noticePool = [];                 /* [{mobile, names[], rolls[], classes[]}] */
        let noticeSelected = new Set();      /* বাছাই করা নম্বর */


        function buildNoticePool(classKey) {

            const list = classKey === 'ALL'
                ? smsStudentCache
                : smsStudentCache.filter(s => s.className === classKey);

            const map = new Map();

            for (const s of list) {

                const m = normalizeMobile(s.mobile);

                if (!m) {
                    continue;
                }

                if (!map.has(m)) {
                    map.set(m, { mobile: m, names: [], rolls: [], classes: [] });
                }

                const e = map.get(m);

                e.names.push(s.name || '');
                e.rolls.push(s.roll);

                if (s.className && !e.classes.includes(s.className)) {
                    e.classes.push(s.className);
                }

            }

            return Array.from(map.values());

        }


        function refreshNoticePool(keepSelection) {

            const classKey = document.getElementById('notice_class').value || 'ALL';

            noticePool = buildNoticePool(classKey);

            if (keepSelection) {

                const valid = new Set(noticePool.map(r => r.mobile));

                noticeSelected = new Set(
                    Array.from(noticeSelected).filter(m => valid.has(m))
                );

            } else {

                noticeSelected = new Set(noticePool.map(r => r.mobile));

            }

            renderNoticeRecipients();

        }


        function renderNoticeRecipients() {

            const box = document.getElementById('noticeRecipientList');

            const q = (document.getElementById('notice_search').value || '')
                .trim()
                .toLowerCase();

            if (!noticePool.length) {

                box.innerHTML =
                    '<div class="rcp-empty">এই তালিকায় কোনো বৈধ মোবাইল নম্বর নেই।</div>';

                updateNoticeInfo();

                return;

            }

            let list = noticePool;

            if (q) {
                list = list.filter(r =>
                    r.mobile.toLowerCase().includes(q) ||
                    r.names.join(' ').toLowerCase().includes(q) ||
                    r.rolls.join(' ').toLowerCase().includes(q) ||
                    toBn(r.rolls.join(' ')).includes(q)
                );
            }

            if (!list.length) {

                box.innerHTML = '<div class="rcp-empty">কোনো মিল পাওয়া যায়নি।</div>';

                updateNoticeInfo();

                return;

            }

            box.innerHTML = list.map(r => `

                <label class="recipient-row">

                    <input
                        type="checkbox"
                        class="rcp-check"
                        data-mobile="${escapeHtml(r.mobile)}"
                        ${noticeSelected.has(r.mobile) ? 'checked' : ''}>

                    <span class="rcp-info">
                        <span class="rcp-name">${escapeHtml(r.names.join(', '))}</span>
                        <span class="rcp-meta">রোল ${escapeHtml(r.rolls.map(x => toBn(x)).join(', '))}${
                            r.classes.length ? ' · ' + escapeHtml(r.classes.join(', ')) : ''
                        }</span>
                    </span>

                    <span class="rcp-mobile">${escapeHtml(r.mobile)}</span>

                </label>

            `).join('');

            box.querySelectorAll('.rcp-check').forEach(cb => {

                cb.addEventListener('change', e => {

                    const m = e.target.dataset.mobile;

                    if (e.target.checked) {
                        noticeSelected.add(m);
                    } else {
                        noticeSelected.delete(m);
                    }

                    updateNoticeInfo();

                });

            });

            updateNoticeInfo();

        }


        function parseExtraNumbers() {

            const raw = document.getElementById('notice_extra').value || '';

            const good = [];
            const bad = [];

            raw.split(/[,\n;\s]+/)
                .filter(Boolean)
                .forEach(t => {

                    const m = normalizeMobile(t);

                    if (m) {
                        if (!good.includes(m)) {
                            good.push(m);
                        }
                    } else {
                        bad.push(t);
                    }

                });

            return { good: good, bad: bad };

        }


        function noticeFinalRecipients() {

            const sel = noticePool
                .filter(r => noticeSelected.has(r.mobile))
                .map(r => r.mobile);

            const extra = parseExtraNumbers().good.filter(m => !sel.includes(m));

            return sel.concat(extra);

        }


        function smsPartCount(msg) {

            if (!msg) {
                return 0;
            }

            const unicode = /[^\x00-\x7F]/.test(msg);

            const single = unicode ? 70 : 160;
            const multi = unicode ? 67 : 153;

            if (msg.length <= single) {
                return 1;
            }

            return Math.ceil(msg.length / multi);

        }


        /* ---------- প্রগ্রেস ও লগ ---------- */

        function setSmsProgress(prefix, done, total, ok, fail) {

            const wrap = document.getElementById(prefix + 'ProgressWrap');

            if (!wrap) {
                return;
            }

            wrap.classList.add('show');

            const pct = total ? Math.round((done / total) * 100) : 0;

            document.getElementById(prefix + 'ProgressFill').style.width = pct + '%';

            document.getElementById(prefix + 'ProgressText').textContent =
                `${toBn(done)}/${toBn(total)} সম্পন্ন · সফল ${toBn(ok || 0)} · ব্যর্থ ${toBn(fail || 0)}`;

        }


        function resetSmsLog(id) {

            const box = document.getElementById(id);

            box.innerHTML = '';
            box.classList.remove('show');

        }


        function addSmsLog(id, who, result, ok) {

            const box = document.getElementById(id);

            box.classList.add('show');

            const row = document.createElement('div');

            row.className = 'log-row';

            row.innerHTML =
                `<span class="who">${escapeHtml(who)}</span>` +
                `<span class="${ok ? 'res-ok' : 'res-fail'}">${escapeHtml(result)}</span>`;

            box.appendChild(row);

            box.scrollTop = box.scrollHeight;

        }


        /* ---------- নোটিশ ---------- */

        function noticeFullMessage() {

            const body = document.getElementById('notice_text').value.trim();

            if (!body) {
                return '';
            }

            const withHeader = document.getElementById('notice_header').checked;

            return withHeader ? MADRASA_NAME + '\n' + body : body;

        }


        function updateNoticeInfo() {

            const msg = noticeFullMessage();

            const extra = parseExtraNumbers();

            const total = noticeFinalRecipients().length;

            let recipText =
                'প্রাপক: <b>' + toBn(total) + '</b> / ' +
                toBn(noticePool.length) + ' টি নম্বর';

            if (extra.good.length) {
                recipText += ' (অতিরিক্ত ' + toBn(extra.good.length) + ')';
            }

            if (extra.bad.length) {
                recipText += ' · <span style="color:var(--red);">' +
                    toBn(extra.bad.length) + ' টি নম্বর ভুল</span>';
            }

            document.getElementById('noticeRecipients').innerHTML = recipText;

            document.getElementById('noticeCount').innerHTML =
                toBn(msg.length) + ' অক্ষর · <b>' + toBn(smsPartCount(msg)) + ' SMS</b>';

            const pv = document.getElementById('noticePreview');

            pv.innerHTML = msg
                ? escapeHtml(msg)
                : '<span class="ph">বার্তা লিখলে এখানে হুবহু প্রিভিউ দেখা যাবে।</span>';

        }


        document.getElementById('notice_text')
            .addEventListener('input', updateNoticeInfo);

        document.getElementById('notice_header')
            .addEventListener('change', updateNoticeInfo);

        document.getElementById('notice_extra')
            .addEventListener('input', updateNoticeInfo);

        document.getElementById('notice_search')
            .addEventListener('input', renderNoticeRecipients);

        document.getElementById('notice_class')
            .addEventListener('change', () => refreshNoticePool(false));


        document.getElementById('noticeSelectAll').addEventListener('click', () => {

            noticeSelected = new Set(noticePool.map(r => r.mobile));

            renderNoticeRecipients();

        });


        document.getElementById('noticeSelectNone').addEventListener('click', () => {

            noticeSelected = new Set();

            renderNoticeRecipients();

        });


        document.getElementById('notice_template').addEventListener('change', e => {

            const key = e.target.value;

            if (!key) {
                return;
            }

            const box = document.getElementById('notice_text');

            if (
                box.value.trim() &&
                !confirm('লেখা বার্তাটি মুছে নমুনা বার্তা বসানো হবে। এগিয়ে যাবেন?')
            ) {
                e.target.value = '';
                return;
            }

            box.value = noticeTemplates[key] || '';

            updateNoticeInfo();

            box.focus();

        });


        document.getElementById('noticeClearBtn').addEventListener('click', () => {

            document.getElementById('notice_text').value = '';
            document.getElementById('notice_template').value = '';
            document.getElementById('notice_extra').value = '';

            resetSmsLog('noticeLog');

            document.getElementById('noticeProgressWrap').classList.remove('show');

            updateNoticeInfo();

        });


        document.getElementById('noticeRefreshBtn').addEventListener('click', async () => {

            smsStudentCache = await listStudents();

            refreshNoticePool(true);

            showMsg(
                document.getElementById('noticeMsg'),
                'নম্বর তালিকা হালনাগাদ হয়েছে।',
                true
            );

        });


        document.getElementById('noticeSendBtn').addEventListener('click', async () => {

            const msgEl = document.getElementById('noticeMsg');

            if (smsBusy) {
                showMsg(msgEl, 'আগের SMS পাঠানো এখনো চলছে।', false);
                return;
            }

            const message = noticeFullMessage();

            if (!message) {
                showMsg(msgEl, 'আগে বার্তা লিখুন।', false);
                return;
            }

            const mobiles = noticeFinalRecipients();

            if (!mobiles.length) {
                showMsg(msgEl, 'অন্তত একটি নম্বর নির্বাচন করুন।', false);
                return;
            }

            if (!confirm(
                toBn(mobiles.length) + ' টি নম্বরে নোটিশ পাঠানো হবে (প্রতি নম্বরে ' +
                toBn(smsPartCount(message)) + ' টি SMS)। নিশ্চিত?'
            )) {
                return;
            }

            const btn = document.getElementById('noticeSendBtn');

            smsBusy = true;
            btn.disabled = true;
            btn.textContent = 'পাঠানো হচ্ছে...';

            resetSmsLog('noticeLog');

            let sent = 0;
            let failed = 0;

            setSmsProgress('notice', 0, mobiles.length, 0, 0);

            try {

                for (let i = 0; i < mobiles.length; i += SMS_BULK_CHUNK) {

                    const chunk = mobiles.slice(i, i + SMS_BULK_CHUNK);

                    const batchNo = Math.floor(i / SMS_BULK_CHUNK) + 1;

                    const res = await smsApiSend(chunk, message);

                    const who =
                        'ব্যাচ ' + toBn(batchNo) + ' — ' + toBn(chunk.length) + ' টি নম্বর';

                    if (res.success) {
                        sent += chunk.length;
                        addSmsLog('noticeLog', who, 'পাঠানো হয়েছে', true);
                    } else {
                        failed += chunk.length;
                        addSmsLog('noticeLog', who, res.error, false);
                    }

                    setSmsProgress(
                        'notice',
                        Math.min(i + chunk.length, mobiles.length),
                        mobiles.length,
                        sent,
                        failed
                    );

                    if (i + SMS_BULK_CHUNK < mobiles.length) {
                        await smsSleep(SMS_GAP_MS);
                    }

                }

                showMsg(
                    msgEl,
                    failed === 0
                        ? toBn(sent) + ' টি নম্বরে নোটিশ পাঠানো হয়েছে।'
                        : toBn(sent) + ' টি সফল, ' + toBn(failed) + ' টি ব্যর্থ — নিচের তালিকা দেখুন।',
                    failed === 0
                );

            } finally {

                smsBusy = false;
                btn.disabled = false;
                btn.textContent = 'নোটিশ পাঠান';

            }

        });


        /* ---------- বকেয়া তাগাদা (সব বছরের সব মাস) ---------- */

        const DUE_MAX_YEARS_BACK = 6;   /* সর্বোচ্চ কত বছর পিছনে হিসাব হবে */


        function monthPaidFor(fees, monthIdx, year) {

            return fees
                .filter(f =>
                    f.month === bnMonths[monthIdx] &&
                    Number(f.year) === Number(year)
                )
                .reduce((sum, f) => sum + (Number(f.amount) || 0), 0);

        }


        /*
         * হিসাব কোথা থেকে শুরু হবে তা ঠিক করা হয়:
         *   ১. ভর্তির তারিখ থাকলে সেই মাস থেকে
         *   ২. না থাকলে যে বছরের প্রথম বেতন রেকর্ড আছে সেই বছরের জানুয়ারি থেকে
         *   ৩. কিছুই না থাকলে নির্বাচিত বছরের জানুয়ারি থেকে
         * ফলে আগের বছরের বকেয়া মাসগুলোও ধরা পড়ে।
         */

        function dueStartPoint(student, fees, endYear, endMonthIdx) {

            let y = endYear;
            let m = 0;

            let gotStart = false;

            if (student.admissionDate) {

                const d = new Date(student.admissionDate);

                if (!isNaN(d.getTime())) {
                    y = d.getFullYear();
                    m = d.getMonth();
                    gotStart = true;
                }

            }

            if (!gotStart) {

                let minY = endYear;

                fees.forEach(f => {
                    const fy = Number(f.year);
                    if (fy && fy < minY) {
                        minY = fy;
                    }
                });

                y = minY;
                m = 0;

            }

            /* বেতনের রেকর্ড আরও পুরোনো হলে সেখান থেকেই শুরু */

            fees.forEach(f => {
                const fy = Number(f.year);
                if (fy && fy < y) {
                    y = fy;
                    m = 0;
                }
            });

            if (y < endYear - DUE_MAX_YEARS_BACK) {
                y = endYear - DUE_MAX_YEARS_BACK;
                m = 0;
            }

            if (y > endYear || (y === endYear && m > endMonthIdx)) {
                return null;
            }

            return { year: y, month: m };

        }


        async function buildDueList(classKey, monthIdx, year, scope) {

            const students = classKey === 'ALL'
                ? smsStudentCache
                : smsStudentCache.filter(s => s.className === classKey);

            const out = [];

            for (const s of students) {

                const monthlyFee = Number(s.monthlyFee) || 0;

                if (monthlyFee <= 0) {
                    continue;
                }

                const fees = await getFees(s.roll, s.className);

                let start;

                if (scope === 'single') {

                    start = { year: Number(year), month: monthIdx };

                } else if (scope === 'year') {

                    start = { year: Number(year), month: 0 };

                    /* ঐ বছরে ভর্তি হলে ভর্তির মাস থেকে */

                    if (s.admissionDate) {
                        const d = new Date(s.admissionDate);
                        if (!isNaN(d.getTime())) {
                            if (d.getFullYear() > Number(year)) {
                                start = null;
                            } else if (d.getFullYear() === Number(year)) {
                                start = { year: Number(year), month: d.getMonth() };
                            }
                        }
                    }

                } else {

                    start = dueStartPoint(s, fees, Number(year), monthIdx);

                }

                if (!start) {
                    continue;
                }

                const months = [];

                let total = 0;

                for (let y = start.year; y <= Number(year); y++) {

                    const from = (y === start.year) ? start.month : 0;
                    const to = (y === Number(year)) ? monthIdx : 11;

                    for (let m = from; m <= to; m++) {

                        const due = monthlyFee - monthPaidFor(fees, m, y);

                        if (due > 0) {
                            months.push({
                                idx: m,
                                year: y,
                                name: bnMonths[m],
                                due: due
                            });
                            total += due;
                        }

                    }

                }

                if (!months.length) {
                    continue;
                }

                out.push({
                    roll: s.roll,
                    name: s.name,
                    father: s.father,
                    className: s.className,
                    mobile: normalizeMobile(s.mobile),
                    monthlyFee: monthlyFee,
                    months: months,
                    total: total
                });

            }

            return out;

        }


        let waStatusCache = null;
        function waStatusMap() {
            let local = {};
            try { local = JSON.parse(localStorage.getItem('alhamra_wa_status_v1') || '{}'); } catch (e) {}
            return Object.assign({}, local, waStatusCache || {});
        }
        async function waStatusLoad() {
            try {
                const db = await waitForFirebase();
                if (!db || !window.firebaseFns) return;
                const snap = await window.firebaseFns.get(window.firebaseFns.ref(db, 'madrasaData/whatsappStatus'));
                const remote = snap.exists() ? (snap.val() || {}) : {};
                let local = {};
                try { local = JSON.parse(localStorage.getItem('alhamra_wa_status_v1') || '{}'); } catch (e) {}
                waStatusCache = Object.assign({}, local, remote);
                try { localStorage.setItem('alhamra_wa_status_v1', JSON.stringify(waStatusCache)); } catch (e) {}
                for (const k of Object.keys(local)) {
                    if (!(k in remote)) waStatusSave(k, local[k]);
                }
                renderDueTable();
            } catch (e) { console.warn('WhatsApp status load failed:', e); }
        }
        async function waStatusSave(mobile, status) {
            waStatusCache = waStatusCache || {};
            if (status === 'unknown') delete waStatusCache[mobile]; else waStatusCache[mobile] = status;
            try {
                const db = await waitForFirebase();
                if (!db || !window.firebaseFns) return;
                const r = window.firebaseFns.ref(db, 'madrasaData/whatsappStatus/' + mobile.replace(/[^0-9]/g, ''));
                if (status === 'unknown') await window.firebaseFns.remove(r);
                else await window.firebaseFns.set(r, status);
            } catch (e) { console.warn('WhatsApp status save failed:', e); }
        }
        function waStatusBtn(mobile) {
            const st = waStatusMap()[mobile.replace(/[^0-9]/g, '')] || waStatusMap()[mobile] || 'unknown';
            const label = st === 'yes' ? '✅ WhatsApp আছে' : st === 'no' ? '❌ WhatsApp নেই' : '❓ WhatsApp জানা নেই';
            const bg = st === 'yes' ? '#e6f4ea' : st === 'no' ? '#fdecea' : '#fff8e1';
            const fg = st === 'yes' ? '#137333' : st === 'no' ? '#b3261e' : '#8a6d1a';
            return `<button type="button" class="wa-status-btn" data-mobile="${escapeHtml(mobile)}" title="চাপ দিলে অবস্থা বদলাবে" style="display:inline-block;margin-top:4px;padding:2px 9px;border-radius:999px;border:1px solid ${fg};background:${bg};color:${fg};font-size:.72rem;font-weight:700;cursor:pointer;white-space:nowrap">${label}</button>`;
        }

        function waDueMessage(d) {
            const monthsText = (d.months || []).map(m => m.name + (m.year ? ' ' + toBn(m.year) : '')).join(', ');
            return 'আসসালামু আলাইকুম ওয়া রহমাতুল্লাহ 🌙\n\n' +
                '*আল হামরা নূরানী মাদ্রাসা*, ধানুয়াখালী\n' +
                'জামালগঞ্জ, সুনামগঞ্জ\n' +
                '━━━━━━━━━━━━━━\n\n' +
                'সম্মানিত অভিভাবক,\n' +
                'আপনার সন্তান,\n' +
                '    নামঃ *' + d.name + '*\n' +
                (d.father ? '    পিতার নামঃ ' + d.father + '\n' : '') +
                '    শ্রেণিঃ ' + (d.className || '') + '\n' +
                (monthsText ? '    বকেয়া মাসঃ ' + monthsText + '\n' : '') +
                'তার বেতন বাবদ মোট *' + fmtTaka(d.total) + '* বকেয়া আছে।\n\n' +
                'অনুগ্রহ করে সুবিধামতো সময়ে পরিশোধ করার অনুরোধ রইল। 🤲\n\n' +
                'বিস্তারিত জানতেঃ https://mubarakhosen285-afk.github.io/All-Hamra-Noorani-Madrasa/\n\n' +
                '_জাযাকাল্লাহু খাইরান_';
        }
        let waQueueIdx = 0;

        function updateDueStats() {

            const selected = document.querySelectorAll('.due-check:checked').length;

            const totalTaka = dueListCache.reduce((sum, d) => sum + d.total, 0);

            const totalMonths = dueListCache.reduce((sum, d) => sum + d.months.length, 0);

            document.getElementById('dueCount').textContent = toBn(dueListCache.length);
            document.getElementById('dueSelected').textContent = toBn(selected);
            document.getElementById('dueMonthsTotal').textContent = toBn(totalMonths);
            document.getElementById('dueTotal').textContent = fmtTaka(totalTaka);

        }


        /* এক শিক্ষার্থীর বার্তাটি হুবহু দেখানো */

        window.showDueMessage = function(idx) {

            const d = dueListCache[Number(idx)];

            if (!d) {
                return;
            }

            const msg = buildMultiDueSmsMessage(d.name, d.roll, d.months, d.total);

            const box = document.getElementById('duePreview');

            box.style.display = 'block';

            box.innerHTML =
                escapeHtml(msg) +
                '\n\n' +
                escapeHtml(
                    '— ' + (d.mobile || 'নম্বর নেই') +
                    ' · ' + toBn(smsPartCount(msg)) + ' টি SMS'
                );

        };


        let waStatusLoadStarted = false;
        function renderDueTable() {
            if (!waStatusLoadStarted) { waStatusLoadStarted = true; waStatusLoad(); }

            const wrap = document.getElementById('dueWrap');

            document.getElementById('dueSummary').style.display = 'flex';
            document.getElementById('duePreview').style.display = 'none';

            wrap.style.display = 'block';

            if (!dueListCache.length) {

                document.getElementById('dueActions').style.display = 'none';

                wrap.innerHTML = `
                    <div class="empty-state">
                        <div>
                            ${escapeHtml(bnMonths[dueContext.monthIdx])} ${escapeHtml(toBn(dueContext.year))}
                            পর্যন্ত কারও বেতন বকেয়া নেই।
                        </div>
                    </div>
                `;

                updateDueStats();

                return;

            }

            document.getElementById('dueActions').style.display = 'flex';

            const multiYear = dueListCache.some(d =>
                d.months.some(m => Number(m.year) !== Number(dueContext.year))
            );

            const rows = dueListCache.map((d, i) => {

                const chips = d.months
                    .map(m =>
                        `<span class="month-chip">${escapeHtml(m.name)}${
                            multiYear ? ' ' + escapeHtml(toBn(m.year)) : ''
                        } · ${fmtTaka(m.due)}</span>`
                    )
                    .join('');

                return `

                    <tr>

                        <td>
                            <input type="checkbox" class="due-check" data-idx="${i}" ${d.mobile ? 'checked' : 'disabled'}>
                        </td>

                        <td><span class="roll-chip">${escapeHtml(toBn(d.roll))}</span></td>

                        <td class="name-cell">${escapeHtml(d.name)}</td>

                        <td>${escapeHtml(d.className || '-')}</td>

                        <td><b>${toBn(d.months.length)}</b> মাস</td>

                        <td class="months-cell">
                            <div class="due-months">${chips}</div>
                        </td>

                        <td class="due-amt">${fmtTaka(d.total)}</td>

                        <td>${d.mobile ? escapeHtml(d.mobile) + '<br>' + waStatusBtn(d.mobile) : '<span class="unpaid-dash">নম্বর নেই</span>'}</td>

                        <td>
                            <button type="button" class="btn btn-ghost btn-sm" onclick="showDueMessage(${i})">
                                বার্তা
                            </button>
                            ${d.mobile ? `<a class="btn btn-ghost btn-sm" target="_blank" rel="noopener" href="https://wa.me/${d.mobile.replace(/[^0-9]/g, '')}?text=${encodeURIComponent(waDueMessage(d))}">💬 WhatsApp</a>` : ''}
                        </td>

                    </tr>

                `;

            }).join('');

            wrap.innerHTML = `
                <div style="margin:0 0 10px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
                    <button type="button" id="waQueueBtn" class="btn btn-primary btn-sm">💬 একে একে WhatsApp-এ নিয়ে যাও</button>
                    <span id="waQueueInfo" style="font-size:.82rem;color:#5b6b60">চাপ দিলে পরের অভিভাবকের WhatsApp খুলবে, পাঠাবেন আপনি নিজে</span>
                </div>

                <table class="due-table">

                    <thead>
                        <tr>
                            <th><input type="checkbox" id="dueCheckAll" checked></th>
                            <th>রোল</th>
                            <th>নাম</th>
                            <th>শ্রেণি</th>
                            <th>বকেয়া</th>
                            <th>কোন কোন মাস</th>
                            <th>মোট টাকা</th>
                            <th>মোবাইল</th>
                            <th>বার্তা</th>
                        </tr>
                    </thead>

                    <tbody>
                        ${rows}
                    </tbody>

                </table>

            `;

            document.getElementById('dueCheckAll').addEventListener('change', e => {

                document.querySelectorAll('.due-check').forEach(cb => {
                    if (!cb.disabled) {
                        cb.checked = e.target.checked;
                    }
                });

                updateDueStats();

            });

            document.querySelectorAll('.due-check').forEach(cb => {
                cb.addEventListener('change', updateDueStats);
            });
            document.querySelectorAll('.wa-status-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    const key = btn.dataset.mobile.replace(/[^0-9]/g, '');
                    const map = waStatusMap();
                    const cur = map[key] || map[btn.dataset.mobile] || 'unknown';
                    const next = cur === 'unknown' ? 'yes' : cur === 'yes' ? 'no' : 'unknown';
                    if (next === 'unknown') delete map[key]; else map[key] = next;
                    try { localStorage.setItem('alhamra_wa_status_v1', JSON.stringify(map)); } catch (e) {}
                    waStatusSave(key, next);
                    renderDueTable();
                });
            });

            const waBtn = document.getElementById('waQueueBtn');
            if (waBtn) waBtn.addEventListener('click', () => {
                const map = waStatusMap();
                const queue = dueListCache.filter(d => d.mobile && map[d.mobile.replace(/[^0-9]/g, '')] !== 'no' && map[d.mobile] !== 'no');
                if (!queue.length) { document.getElementById('waQueueInfo').textContent = 'WhatsApp পাঠানোর মতো কেউ নেই'; return; }
                if (waQueueIdx >= queue.length) waQueueIdx = 0;
                const d = queue[waQueueIdx];
                waQueueIdx++;
                document.getElementById('waQueueInfo').textContent = toBn(waQueueIdx) + '/' + toBn(queue.length) + ' — ' + d.name + ' (' + (d.className || '') + ')';
                window.open('https://wa.me/' + d.mobile.replace(/[^0-9]/g, '') + '?text=' + encodeURIComponent(waDueMessage(d)), '_blank', 'noopener');
            });

            updateDueStats();

        }


        document.getElementById('dueLoadBtn').addEventListener('click', async () => {

            const btn = document.getElementById('dueLoadBtn');

            const classKey = document.getElementById('due_class').value || 'ALL';
            const monthIdx = Number(document.getElementById('due_month').value);
            const year = Number(document.getElementById('due_year').value);
            const scope = document.getElementById('due_scope').value || 'all';

            btn.disabled = true;
            btn.textContent = 'হিসাব করা হচ্ছে...';

            try {

                smsStudentCache = await listStudents();

                dueContext = {
                    monthIdx: monthIdx,
                    year: year,
                    className: classKey,
                    scope: scope
                };

                dueListCache = await buildDueList(classKey, monthIdx, year, scope);

                renderDueTable();

                resetSmsLog('dueLog');

                document.getElementById('dueProgressWrap').classList.remove('show');

            } catch (err) {

                showMsg(
                    document.getElementById('dueMsg'),
                    'তালিকা তৈরি করা যায়নি: ' + (err.message || 'অজানা ত্রুটি'),
                    false
                );

            } finally {

                btn.disabled = false;
                btn.textContent = 'বকেয়া তালিকা দেখুন';

            }

        });


        document.getElementById('dueSendBtn').addEventListener('click', async () => {

            const msgEl = document.getElementById('dueMsg');

            if (smsBusy) {
                showMsg(msgEl, 'আগের SMS পাঠানো এখনো চলছে।', false);
                return;
            }

            const selected = Array.from(document.querySelectorAll('.due-check:checked'))
                .map(cb => dueListCache[Number(cb.dataset.idx)])
                .filter(d => d && d.mobile);

            if (!selected.length) {
                showMsg(msgEl, 'অন্তত একজনকে নির্বাচন করুন।', false);
                return;
            }

            const totalMonths = selected.reduce((sum, d) => sum + d.months.length, 0);

            if (!confirm(
                toBn(selected.length) + ' জনকে বকেয়া তাগাদা SMS পাঠানো হবে (মোট ' +
                toBn(totalMonths) + ' মাসের হিসাব)। নিশ্চিত?'
            )) {
                return;
            }

            const btn = document.getElementById('dueSendBtn');

            smsBusy = true;
            btn.disabled = true;
            btn.textContent = 'পাঠানো হচ্ছে...';

            resetSmsLog('dueLog');

            let ok = 0;
            let fail = 0;

            setSmsProgress('due', 0, selected.length, 0, 0);

            try {

                for (let i = 0; i < selected.length; i++) {

                    const d = selected[i];

                    const message = buildMultiDueSmsMessage(d.name, d.roll, d.months, d.total);

                    const res = await smsApiSend([d.mobile], message);

                    const who =
                        d.name + ' (রোল ' + toBn(d.roll) + ') · ' +
                        toBn(d.months.length) + ' মাস · ' + fmtTaka(d.total);

                    if (res.success) {
                        ok++;
                        addSmsLog('dueLog', who, 'পাঠানো হয়েছে', true);
                    } else {
                        fail++;
                        addSmsLog('dueLog', who, res.error, false);
                    }

                    setSmsProgress('due', i + 1, selected.length, ok, fail);

                    if (i < selected.length - 1) {
                        await smsSleep(SMS_GAP_MS);
                    }

                }

                showMsg(
                    msgEl,
                    fail === 0
                        ? toBn(ok) + ' জনকে বকেয়া তাগাদা SMS পাঠানো হয়েছে।'
                        : toBn(ok) + ' টি সফল, ' + toBn(fail) + ' টি ব্যর্থ — নিচের তালিকা দেখুন।',
                    fail === 0
                );

            } finally {

                smsBusy = false;
                btn.disabled = false;
                btn.textContent = '⚠️ নির্বাচিতদের তাগাদা SMS পাঠান';

            }

        });


        async function initSmsPanel() {

            if (!smsPanelReady) {

                fillSmsClassSelect(document.getElementById('notice_class'));
                fillSmsClassSelect(document.getElementById('due_class'));

                fillDueMonthYear();

                smsPanelReady = true;

            }

            if (smsPanelDirty || !smsStudentCache.length) {

                smsStudentCache = await listStudents();

                smsPanelDirty = false;

                refreshNoticePool(false);

            } else if (!noticePool.length) {

                refreshNoticePool(false);

            }

            updateNoticeInfo();

        }


        /* =========================================================
           INITIALIZE
        ========================================================= */

        document.getElementById('f_date').valueAsDate = new Date();


        if (
            !hasRealStorage ||
            (typeof window.__storageHealthy !== 'undefined' && !window.__storageHealthy)
        ) {
            showStorageBanner();
        }


        Promise.all([
            renderStudentsTable(),
            renderFeeLedger()
        ]).catch(console.error);


        window.firebaseReady
            .then(async db => {

                if (!db) {
                    return;
                }

                await loadFirebaseDataCache(db);

                smsPanelDirty = true;

                await Promise.all([
                    renderStudentsTable(),
                    renderFeeLedger()
                ]);

                if (
                    document.getElementById('panel-sms') &&
                    document.getElementById('panel-sms').classList.contains('active')
                ) {
                    loadPublicNoticeManager();
                }

            })
            .catch(console.error);

        // ================= FIREBASE EXAM RESULT MANAGER =================
        // Result drafts and publication are kept separate: only published rows appear publicly.
        const resultSubjectsByClass = {
            'শিশু শ্রেণি':['বাংলা','ইংরেজি','গণিত','আরবি লিখা','ইসলাম শিক্ষা'],
            'প্রথম শ্রেণি':['বাংলা','ইংরেজি','গণিত','আরবি লিখা','ইসলাম শিক্ষা','কায়দা'],
            'দ্বিতীয় শ্রেণি':['বাংলা','ইংরেজি','গণিত','আরবি লিখা','ইসলাম শিক্ষা','কুরআন মাজীদ','উর্দু ও সাধারণ জ্ঞান'],
            'তৃতীয় শ্রেণি':['বাংলা','ইংরেজি','গণিত','আরবি লিখা ও শিক্ষা','ইসলাম শিক্ষা','কুরআন মাজীদ ও তাজবীদ','উর্দু ও সাধারণ জ্ঞান']
        };
        const resultClassCodes = {'শিশু শ্রেণি':'c0','প্রথম শ্রেণি':'c1','দ্বিতীয় শ্রেণি':'c2','তৃতীয় শ্রেণি':'c3'};
        const resultClassOrder = ['শিশু শ্রেণি','প্রথম শ্রেণি','দ্বিতীয় শ্রেণি','তৃতীয় শ্রেণি'];
        const resultBn = n => String(n ?? '').replace(/[0-9]/g,d=>'০১২৩৪৫৬৭৮৯'[d]);
        const resultEsc = s => String(s ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
        function resultGrade(avg){return avg>=80?'A+':avg>=70?'A':avg>=60?'A-':avg>=50?'B':avg>=40?'C':avg>=33?'D':'F';}
        function resultMsg(t,ok=true,id='resultAdminMsg'){const e=document.getElementById(id);if(e){e.textContent=t;e.style.color=ok?'#14733c':'#b42318';}}
        function resultGroupKey(){const y=document.getElementById('resultYear').value, ex=document.getElementById('resultExam').value, cl=document.getElementById('resultClass').value;return y&&cl?`${y}_${encodeURIComponent(ex)}_${resultClassCodes[cl]}`:'';}
        function resultRecordId(group,roll){return `${group}_${encodeURIComponent(String(roll))}`;}
        async function resultDb(){const db=await waitForFirebase();if(!db||!window.firebaseFns)throw Error('Firebase সংযোগ পাওয়া যায়নি। আবার লগইন করে চেষ্টা করুন।');return db;}
        async function resultGet(path){const db=await resultDb();const snap=await window.firebaseFns.get(window.firebaseFns.ref(db,path));return snap.exists()?snap.val():null;}
        async function resultSet(path,value){const db=await resultDb();return window.firebaseFns.set(window.firebaseFns.ref(db,path),value);}
        function resultSortRoll(a,b){const x=String(a.roll),y=String(b.roll);const nx=Number(x),ny=Number(y);return Number.isFinite(nx)&&Number.isFinite(ny)?nx-ny:x.localeCompare(y,'bn');}
        let editingResultId = null;
        let editingResultWasPublished = false;
        /* ===================== RB-CORE-START =====================
           Result Builder V2 — core logic (no DOM here, so it can be tested)
           New data lives only under studentPromotionHistory/v2/...
           (that node is already admin-only in your current Firebase Rules).
           Current students stay in madrasaData/student:<code>:<roll> as JSON strings.
        ========================================================= */
        const RB_HIST = 'studentPromotionHistory/v2';
        const RB_ANNUAL = 'বার্ষিক পরীক্ষা';
        const RB_CLASS_LABEL = {c0:'শিশু শ্রেণি',c1:'প্রথম শ্রেণি',c2:'দ্বিতীয় শ্রেণি',c3:'তৃতীয় শ্রেণি'};
        const RB_NEXT = {c0:'c1',c1:'c2',c2:'c3',c3:null};
        const rbKey = s => encodeURIComponent(String(s)).replace(/\./g,'%2E');
        function rbNewId(prefix){
            const a = new Uint8Array(10);
            (window.crypto || window.msCrypto).getRandomValues(a);
            return prefix + Date.now().toString(36) + Array.from(a, b => b.toString(16).padStart(2,'0')).join('');
        }

        /* ---------- Pass / Fail (Automatic + Admin override) ---------- */
        function rbStatusLabel(s){ return s === 'pass' ? 'উত্তীর্ণ' : s === 'fail' ? 'অনুত্তীর্ণ' : 'অনুপস্থিত'; }
        function rbAutoStatus(rec){
            const marks = Array.isArray(rec.marks) ? rec.marks : [];
            const isAbs = m => !m || m.absent === true || m.mark === null || m.mark === undefined || m.mark === '';
            if (rec.status === 'অনুপস্থিত' || (marks.length && marks.every(isAbs))) return 'absent';
            if (rec.average === undefined || rec.average === null) {
                if (rec.grade) return rec.grade === 'F' ? 'fail' : 'pass';
                const sum = marks.reduce((a,m) => a + (isAbs(m) ? 0 : Number(m.mark) || 0), 0);
                return (marks.length ? sum / marks.length : 0) >= 33 ? 'pass' : 'fail';
            }
            return Number(rec.average) >= 33 ? 'pass' : 'fail';
        }
        function rbFinalStatus(rec){
            const m = rec && rec.statusMode;
            return (m === 'pass' || m === 'fail') ? m : rbAutoStatus(rec || {});
        }

        /* ---------- Firebase helpers (admin session) ---------- */
        async function rbUpdate(paths){
            const db = await resultDb();
            const r = await window.firebaseFns.update(window.firebaseFns.ref(db), paths);
            rbSyncCache(paths);
            return r;
        }
        function rbSyncCache(paths){
            Object.keys(paths).forEach(p => {
                if (!p.startsWith('madrasaData/')) return;
                const k = p.slice('madrasaData/'.length), v = paths[p];
                recentWrites.set(k, Date.now());
                if (v === null) {
                    delete memStore[k]; if (firebaseDataCache) delete firebaseDataCache[k];
                    if (hasRealStorage) window.storage.delete(k, SHARED);
                } else {
                    memStore[k] = v; if (firebaseDataCache) firebaseDataCache[k] = v;
                    mirrorToLocal(k, v);
                }
            });
        }
        function rbParse(raw){
            if (raw === null || raw === undefined) return null;
            if (typeof raw === 'object') return raw;
            try { return JSON.parse(raw); } catch (_) { return null; }
        }
        async function rbReadStudent(code, roll){ return rbParse(await resultGet(`madrasaData/student:${code}:${roll}`)); }
        function rbFeeSummary(raw){
            const list = rbParse(raw);
            if (!Array.isArray(list)) return {count:0,totalPaid:0};
            return {count:list.length, totalPaid:list.reduce((a,x) => a + (Number(x && x.amount) || 0), 0)};
        }
        function rbIsEmptyFee(raw){
            if (raw === null || raw === undefined || raw === '') return true;
            const l = rbParse(raw);
            return Array.isArray(l) && l.length === 0;
        }

        /* ---------- every current student is scanned once for duplicates ---------- */
        async function rbListCurrentStudents(){
            const keys = await storeListKeys('student:');
            const out = [];
            for (const key of keys) {
                const s = rbParse(await storeGet(key));
                if (s && s.name) out.push({key, code: key.split(':')[1], student: s});
            }
            return out;
        }
        async function rbFindDuplicateCurrent(){
            const all = await rbListCurrentStudents(), by = {};
            all.forEach(x => { if (x.student.studentUid) (by[x.student.studentUid] = by[x.student.studentUid] || []).push(x); });
            return Object.entries(by).filter(([,l]) => l.length > 1).map(([uid,l]) => ({uid, items:l}));
        }

        /* উন্নীত/Undo-র আগে: Pending Sync করা ও ডিভাইসের কপি হালনাগাদ করা */
        async function rbPrepareClassChange(){
            if (navigator.onLine === false) throw Error('শ্রেণি পরিবর্তন করতে ইন্টারনেট লাগবে।');
            await flushPendingCloud(false);
            if (pendingCloudLoad().some(x => isMirroredKey(x.key))) throw Error('অফলাইনে জমা Pending তথ্য এখনো Sync হয়নি। আগে Sync করুন, তারপর আবার চেষ্টা করুন।');
            await refreshFromCloud();
        }

        /* ---------- Move one student: promote / graduate (atomic multi-path update) ---------- */
        async function rbMoveStudent(opt){
            const {fromCode, toCode, roll, newRoll, kind, year, batchId, resultRec, resultId, expectedName} = opt;
            const isGrad = kind === 'graduate';
            if (!RB_CLASS_LABEL[fromCode]) throw Error('অজানা শ্রেণি।');
            if (isGrad && fromCode !== 'c3') throw Error('শুধু তৃতীয় শ্রেণির শিক্ষার্থী সমাপনী (Graduated) হতে পারে।');
            if (!isGrad && fromCode === 'c3') throw Error('তৃতীয় শ্রেণি চূড়ান্ত শ্রেণি; এখান থেকে অন্য শ্রেণিতে পাঠানো যায় না।');
            if (!isGrad && RB_NEXT[fromCode] !== toCode) throw Error('শ্রেণি ক্রম ভুল: ' + fromCode + ' → ' + toCode);

            const srcKey = `student:${fromCode}:${roll}`, feeSrcKey = `fee:${fromCode}:${roll}`;
            const source = await rbReadStudent(fromCode, roll);
            if (!source) throw Error('রোল ' + roll + ': বর্তমান শিক্ষার্থী পাওয়া যায়নি (আগেই সরানো হয়েছে?)।');
            if (expectedName && String(source.name).trim() !== String(expectedName).trim())
                throw Error('রোল ' + roll + ': ফলাফলের নাম ও শিক্ষার্থীর নাম মেলেনি।');
            if (source.status === 'graduated') throw Error('রোল ' + roll + ': শিক্ষার্থী আগেই সমাপনী হয়েছে।');

            const uid = source.studentUid || rbNewId('stu_');
            const annualKey = `annual_${year}_${fromCode}`;
            const claimPath = `${RB_HIST}/promoted/${annualKey}/${uid}`;

            // 1) duplicate protection: claim (uid, annual exam) atomically
            const db = await resultDb(), f = window.firebaseFns;
            const claim = await f.runTransaction(f.ref(db, claimPath), cur => cur === null || cur === undefined ? {batchId, at: Date.now(), kind} : undefined);
            if (!claim.committed) throw Error('রোল ' + roll + ': এই বার্ষিক পরীক্ষার ভিত্তিতে ইতিমধ্যে ' + (isGrad ? 'সমাপনী' : 'উন্নীত') + ' করা হয়েছে।');

            try {
                // 2) checks on the target class
                let newKey = null, newFeeKey = null;
                if (!isGrad) {
                    if (newRoll === undefined || newRoll === null || String(newRoll).trim() === '') throw Error('রোল ' + roll + ': নতুন রোল দিন।');
                    if (!/^[0-9A-Za-z\u0980-\u09FF]+$/.test(String(newRoll).trim())) throw Error('রোল ' + roll + ': নতুন রোলে শুধু অক্ষর/সংখ্যা ব্যবহার করুন।');
                    newKey = `student:${toCode}:${String(newRoll).trim()}`;
                    newFeeKey = `fee:${toCode}:${String(newRoll).trim()}`;
                    if (await resultGet('madrasaData/' + newKey)) throw Error('রোল ' + roll + ': পরের শ্রেণিতে রোল ' + newRoll + ' আগে থেকেই আছে।');
                    if (!rbIsEmptyFee(await resultGet('madrasaData/' + newFeeKey))) throw Error('রোল ' + roll + ': পরের শ্রেণির রোল ' + newRoll + '-এর নামে পুরোনো ফি রেকর্ড আছে।');
                }
                const dupe = (await rbListCurrentStudents()).filter(x => x.student.studentUid === uid && x.key !== srcKey);
                if (dupe.length) throw Error('রোল ' + roll + ': এই শিক্ষার্থী ইতিমধ্যে আরেকটি শ্রেণিতে Current হিসেবে আছে (' + dupe.map(d => d.key).join(', ') + ')।');

                // 3) build records
                const now = Date.now(), nowIso = new Date(now).toISOString();
                const oldEnrId = source.enrollmentId || rbNewId('enr_');
                const feeRaw = await resultGet('madrasaData/' + feeSrcKey);
                const oldSnapshot = {...source, studentUid: uid, enrollmentId: oldEnrId};
                const profile = await resultGet(`${RB_HIST}/students/${uid}/profile`);
                const paths = {};
                paths[`${RB_HIST}/students/${uid}/profile`] = {
                    uid, name: source.name, createdAt: (profile && profile.createdAt) || now, updatedAt: now
                };
                const oldEnr = {
                    enrollmentId: oldEnrId, classCode: fromCode, className: RB_CLASS_LABEL[fromCode], roll: String(source.roll),
                    studentName: source.name, admissionDate: source.admissionDate || '',
                    studentSnapshotRaw: JSON.stringify(oldSnapshot),
                    feeKey: feeSrcKey, feeSnapshotRaw: (feeRaw === null || feeRaw === undefined) ? null : (typeof feeRaw === 'string' ? feeRaw : JSON.stringify(feeRaw)),
                    feeSummary: rbFeeSummary(feeRaw),
                    status: isGrad ? 'graduated' : 'promoted',
                    leftAt: now, batchId, year: Number(year),
                    annualResult: resultRec ? {
                        id: resultId || null, exam: resultRec.exam, year: resultRec.year, total: resultRec.total, fullMarks: resultRec.fullMarks,
                        average: resultRec.average, grade: resultRec.grade, position: resultRec.position || null,
                        statusMode: resultRec.statusMode || 'auto', finalStatus: rbFinalStatus(resultRec)
                    } : null
                };
                let newEnrId = null, newStudent = null;
                if (!isGrad) {
                    newEnrId = rbNewId('enr_');
                    oldEnr.toClassCode = toCode; oldEnr.toRoll = String(newRoll).trim(); oldEnr.nextEnrollmentId = newEnrId;
                    newStudent = {...source, className: RB_CLASS_LABEL[toCode], roll: String(newRoll).trim(),
                        studentUid: uid, enrollmentId: newEnrId, status: 'current',
                        previousClass: RB_CLASS_LABEL[fromCode], previousRoll: String(source.roll),
                        promotedFromYear: Number(year), promotedAt: now, promotionBatchId: batchId, updatedAt: nowIso};
                    paths[`${RB_HIST}/students/${uid}/enrollments/${newEnrId}`] = {
                        enrollmentId: newEnrId, classCode: toCode, className: RB_CLASS_LABEL[toCode], roll: String(newRoll).trim(),
                        studentName: source.name, status: 'current', startedAt: now, batchId, fromEnrollmentId: oldEnrId
                    };
                    paths[`${RB_HIST}/students/${uid}/current`] = {status: 'current', classCode: toCode, roll: String(newRoll).trim(), enrollmentId: newEnrId, updatedAt: now};
                } else {
                    paths[`${RB_HIST}/students/${uid}/current`] = {status: 'graduated', lastClassCode: 'c3', lastRoll: String(source.roll), lastEnrollmentId: oldEnrId, graduatedAt: now, year: Number(year), updatedAt: now};
                }
                paths[`${RB_HIST}/students/${uid}/enrollments/${oldEnrId}`] = oldEnr;
                paths[`${RB_HIST}/batches/${batchId}/items/${uid}`] = {
                    uid, name: source.name, kind, year: Number(year), fromCode, fromRoll: String(source.roll),
                    toCode: isGrad ? null : toCode, toRoll: isGrad ? null : String(newRoll).trim(),
                    oldEnrollmentId: oldEnrId, newEnrollmentId: newEnrId, at: now, undone: false
                };
                // current-student side (madrasaData keeps JSON strings)
                paths['madrasaData/' + srcKey] = null;
                if (feeRaw !== null && feeRaw !== undefined) paths['madrasaData/' + feeSrcKey] = null;
                if (!isGrad) {
                    paths['madrasaData/' + newKey] = JSON.stringify(newStudent);
                    paths['madrasaData/' + newFeeKey] = '[]';
                }
                await rbUpdate(paths);   // one atomic write: old class out, new class in, history saved

                // 4) verify
                const checkEnr = await resultGet(`${RB_HIST}/students/${uid}/enrollments/${oldEnrId}`);
                const stillOld = await resultGet('madrasaData/' + srcKey);
                if (!checkEnr || stillOld) throw Error('রোল ' + roll + ': সংরক্ষণ যাচাই ব্যর্থ — অনুগ্রহ করে হিস্ট্রি দেখুন।');
                return {uid, newRoll: isGrad ? null : String(newRoll).trim(), oldEnrId, newEnrId};
            } catch (e) {
                // release the claim only if nothing was written for this student
                try {
                    const still = await resultGet('madrasaData/' + srcKey);
                    if (still) await f.remove(f.ref(db, claimPath));
                } catch (_) {}
                throw e;
            }
        }

        /* ---------- Undo (one student of a batch) ---------- */
        async function rbUndoItem(batchId, uid){
            const itemPath = `${RB_HIST}/batches/${batchId}/items/${uid}`;
            const item = await resultGet(itemPath);
            if (!item) throw Error('উন্নীতকরণ রেকর্ড পাওয়া যায়নি।');
            if (item.undone) throw Error(item.name + ': আগেই Undo করা হয়েছে।');
            const oldEnr = await resultGet(`${RB_HIST}/students/${uid}/enrollments/${item.oldEnrollmentId}`);
            if (!oldEnr || !oldEnr.studentSnapshotRaw) throw Error(item.name + ': পুরোনো ক্লাসের সংরক্ষিত রেকর্ড পাওয়া যায়নি।');
            const srcKey = `student:${item.fromCode}:${item.fromRoll}`, feeSrcKey = `fee:${item.fromCode}:${item.fromRoll}`;
            if (await resultGet('madrasaData/' + srcKey)) throw Error(item.name + ': পুরোনো শ্রেণিতে রোল ' + item.fromRoll + ' এখন অন্য কারও দখলে।');
            if (!rbIsEmptyFee(await resultGet('madrasaData/' + feeSrcKey))) throw Error(item.name + ': পুরোনো শ্রেণির ফি রেকর্ডের জায়গা খালি নেই।');

            const paths = {};
            const snap = rbParse(oldEnr.studentSnapshotRaw);
            const now = Date.now();
            if (item.kind === 'graduate') {
                const cur = await resultGet(`${RB_HIST}/students/${uid}/current`);
                if (!cur || cur.status !== 'graduated') throw Error(item.name + ': শিক্ষার্থীর অবস্থা আর সমাপনী নয়।');
            } else {
                const newKey = `student:${item.toCode}:${item.toRoll}`, newFeeKey = `fee:${item.toCode}:${item.toRoll}`;
                const tgt = await rbReadStudent(item.toCode, item.toRoll);
                if (!tgt || tgt.studentUid !== uid || tgt.enrollmentId !== item.newEnrollmentId)
                    throw Error(item.name + ': নতুন শ্রেণির রেকর্ড পরে পরিবর্তিত হয়েছে (যেমন আবার উন্নীত/মুছে ফেলা), তাই Undo নিরাপদ নয়।');
                if (!rbIsEmptyFee(await resultGet('madrasaData/' + newFeeKey))) throw Error(item.name + ': নতুন শ্রেণিতে ফি এন্ট্রি আছে। আগে সেগুলো ঠিক করুন, তারপর Undo করুন।');
                paths['madrasaData/' + newKey] = null;
                if (await resultGet('madrasaData/' + newFeeKey) !== null) paths['madrasaData/' + newFeeKey] = null;
                paths[`${RB_HIST}/students/${uid}/enrollments/${item.newEnrollmentId}/status`] = 'reverted';
                paths[`${RB_HIST}/students/${uid}/enrollments/${item.newEnrollmentId}/revertedAt`] = now;
            }
            paths['madrasaData/' + srcKey] = JSON.stringify(snap);
            if (oldEnr.feeSnapshotRaw !== null && oldEnr.feeSnapshotRaw !== undefined) paths['madrasaData/' + feeSrcKey] = oldEnr.feeSnapshotRaw;
            paths[`${RB_HIST}/students/${uid}/enrollments/${item.oldEnrollmentId}/status`] = 'current';
            paths[`${RB_HIST}/students/${uid}/enrollments/${item.oldEnrollmentId}/reopenedAt`] = now;
            paths[`${RB_HIST}/students/${uid}/current`] = {status: 'current', classCode: item.fromCode, roll: String(item.fromRoll), enrollmentId: item.oldEnrollmentId, updatedAt: now};
            paths[`${RB_HIST}/promoted/annual_${item.year}_${item.fromCode}/${uid}`] = null;
            paths[`${itemPath}/undone`] = true;
            paths[`${itemPath}/undoneAt`] = now;
            await rbUpdate(paths);
            return true;
        }

        /* ---------- Safe identity migration: add permanent IDs, never match by name/roll ---------- */
        async function rbAssignMissingUids(){
            const all = await rbListCurrentStudents();
            const paths = {}; let n = 0;
            for (const x of all) {
                if (x.student.studentUid) continue;
                const s = {...x.student, studentUid: rbNewId('stu_'), enrollmentId: x.student.enrollmentId || rbNewId('enr_'), status: x.student.status || 'current'};
                paths['madrasaData/' + x.key] = JSON.stringify(s);
                n++;
            }
            if (n) await rbUpdate(paths);
            return n;
        }
        /* Pairs created by the OLD "add to next class" button: found ONLY through the explicit
           records in studentPromotionHistory/<year>/..., never by guessing from name or roll. */
        async function rbFindLegacyPairs(){
            const hist = await resultGet('studentPromotionHistory') || {};
            const pairs = [];
            for (const year of Object.keys(hist)) {
                if (!/^\d{4}$/.test(year)) continue;
                for (const [hk, h] of Object.entries(hist[year] || {})) {
                    if (!h || !h.roll || !h.fromClass || !h.toClass) continue;
                    const fromCode = resultClassCodes[h.fromClass], toCode = resultClassCodes[h.toClass];
                    if (!fromCode || !toCode) continue;
                    const oldS = await rbReadStudent(fromCode, h.roll), newS = await rbReadStudent(toCode, h.roll);
                    if (!oldS || !newS) continue;
                    if (newS.previousClass !== h.fromClass || String(newS.promotedFromYear) !== String(year)) continue;
                    if (String(oldS.name).trim() !== String(newS.name).trim()) continue;
                    pairs.push({year, historyKey: hk, fromCode, toCode, roll: String(h.roll), name: oldS.name});
                }
            }
            return pairs;
        }
        async function rbArchiveLegacyOld(pair){
            const {fromCode, toCode, roll, year} = pair;
            const oldS = await rbReadStudent(fromCode, roll), newS = await rbReadStudent(toCode, roll);
            if (!oldS || !newS) throw Error('জোড়াটি আর পাওয়া যায়নি।');
            if (newS.previousClass !== RB_CLASS_LABEL[fromCode] || String(oldS.name).trim() !== String(newS.name).trim()) throw Error('পুরোনো ও নতুন রেকর্ড মিলছে না — হাতে যাচাই করুন।');
            const uid = oldS.studentUid || newS.studentUid || rbNewId('stu_');
            const oldEnrId = oldS.enrollmentId || rbNewId('enr_'), newEnrId = newS.enrollmentId || rbNewId('enr_');
            const feeSrcKey = `fee:${fromCode}:${roll}`, feeRaw = await resultGet('madrasaData/' + feeSrcKey);
            const now = Date.now(), paths = {};
            const profile = await resultGet(`${RB_HIST}/students/${uid}/profile`);
            paths[`${RB_HIST}/students/${uid}/profile`] = {uid, name: oldS.name, createdAt: (profile && profile.createdAt) || now, updatedAt: now};
            paths[`${RB_HIST}/students/${uid}/enrollments/${oldEnrId}`] = {
                enrollmentId: oldEnrId, classCode: fromCode, className: RB_CLASS_LABEL[fromCode], roll: String(roll), studentName: oldS.name,
                admissionDate: oldS.admissionDate || '', studentSnapshotRaw: JSON.stringify({...oldS, studentUid: uid, enrollmentId: oldEnrId}),
                feeKey: feeSrcKey, feeSnapshotRaw: feeRaw === null || feeRaw === undefined ? null : (typeof feeRaw === 'string' ? feeRaw : JSON.stringify(feeRaw)),
                feeSummary: rbFeeSummary(feeRaw), status: 'promoted', leftAt: now, year: Number(year),
                toClassCode: toCode, toRoll: String(roll), nextEnrollmentId: newEnrId, legacyMigration: true
            };
            paths[`${RB_HIST}/students/${uid}/enrollments/${newEnrId}`] = {enrollmentId: newEnrId, classCode: toCode, className: RB_CLASS_LABEL[toCode], roll: String(roll), studentName: newS.name, status: 'current', startedAt: newS.promotedAt || now, fromEnrollmentId: oldEnrId, legacyMigration: true};
            paths[`${RB_HIST}/students/${uid}/current`] = {status: 'current', classCode: toCode, roll: String(roll), enrollmentId: newEnrId, updatedAt: now};
            paths[`${RB_HIST}/legacyCleanups/${uid}`] = {uid, name: oldS.name, year: Number(year), fromCode, toCode, roll: String(roll), at: now};
            paths['madrasaData/student:' + toCode + ':' + roll] = JSON.stringify({...newS, studentUid: uid, enrollmentId: newEnrId, status: 'current'});
            paths['madrasaData/student:' + fromCode + ':' + roll] = null;
            if (feeRaw !== null && feeRaw !== undefined) paths['madrasaData/' + feeSrcKey] = null;
            await rbUpdate(paths);
            return uid;
        }
        /* ===================== RB-CORE-END ===================== */

        /* ===================== RB-UI-START ===================== */
        const rbEl = id => document.getElementById(id);
        const rbTaka = n => resultBn(Number(n || 0).toLocaleString('en-US'));
        function rbDate(ts){ try { return resultBn(new Date(ts).toLocaleString('en-GB',{dateStyle:'medium',timeStyle:'short'})); } catch (_) { return ''; } }
        function rbBadge(st){ return `<span class="rb-badge rb-st-${resultEsc(st)}">${resultEsc(rbStatusLabel(st))}</span>`; }
        function rbModeSelect(mode, attrs){
            mode = mode || 'auto';
            return `<select class="rb-select" ${attrs || ''}>
                <option value="auto"${mode==='auto'?' selected':''}>অটোমেটিক</option>
                <option value="pass"${mode==='pass'?' selected':''}>উত্তীর্ণ</option>
                <option value="fail"${mode==='fail'?' selected':''}>অনুত্তীর্ণ</option></select>`;
        }
        function rbMsg(t, ok, id){ resultMsg(t, ok !== false, id || 'resultAdminMsg'); }

        /* ---------- modal (confirmation popup) ---------- */
        function rbConfirm({title, html, okText, danger}){
            return new Promise(resolve => {
                const ov = rbEl('rbModal'), box = rbEl('rbModalBody');
                box.innerHTML = `<h3>${resultEsc(title)}</h3><div class="rb-modal-content">${html}</div>
                    <div class="rb-modal-actions"><button type="button" class="btn btn-ghost" id="rbModalNo">বাতিল</button>
                    <button type="button" class="btn ${danger ? 'btn-alert' : 'btn-primary'}" id="rbModalYes">${resultEsc(okText || 'নিশ্চিত করুন')}</button></div>`;
                ov.classList.add('show');
                const done = v => { ov.classList.remove('show'); box.innerHTML = ''; resolve(v); };
                rbEl('rbModalNo').onclick = () => done(false);
                rbEl('rbModalYes').onclick = () => done(true);
                ov.onclick = e => { if (e.target === ov) done(false); };
            });
        }
        function rbInfoModal(title, html){
            const ov = rbEl('rbModal'), box = rbEl('rbModalBody');
            box.innerHTML = `<h3>${resultEsc(title)}</h3><div class="rb-modal-content">${html}</div>
                <div class="rb-modal-actions"><button type="button" class="btn btn-primary" id="rbModalOk">বন্ধ করুন</button></div>`;
            ov.classList.add('show');
            const close = () => { ov.classList.remove('show'); box.innerHTML = ''; };
            rbEl('rbModalOk').onclick = close;
            ov.onclick = e => { if (e.target === ov) close(); };
        }

        /* ---------- sub tabs ---------- */
        function rbShowTab(name){
            document.querySelectorAll('.rb-tab').forEach(b => b.classList.toggle('active', b.dataset.rbTab === name));
            document.querySelectorAll('.rb-pane').forEach(p => p.classList.toggle('active', p.id === 'rb-pane-' + name));
            if (name === 'list') loadAdminSavedResults();
            if (name === 'promote') { loadPromotionList(); loadPromotionBatches(); }
        }

        /* ---------- entry form ---------- */
        function resetResultEditor(){
            editingResultId = null; editingResultWasPublished = false;
            const b = rbEl('saveResultBtn'); b.textContent = 'ফলাফল সংরক্ষণ করুন';
            rbEl('resultStudent').disabled = false;
            const m = rbEl('resultStatusMode'); if (m) m.value = 'auto';
            rbEl('resultAdminMsg').textContent = '';
            /* সেভ/রিসেটের পর মার্ক ইনপুট ফাঁকা (বছর/পরীক্ষা/শ্রেণী অপরিবর্তিত থাকে) */
            document.querySelectorAll('.result-mark-row').forEach(row => {
                const input = row.querySelector('.result-mark'), absent = row.querySelector('.result-absent');
                if (input) { input.disabled = false; input.value = ''; }
                if (absent) absent.checked = false;
            });
        }
        async function buildResultMarkInputs(){
            const cls = rbEl('resultClass').value, box = rbEl('resultMarksFields'); box.innerHTML = '';
            (resultSubjectsByClass[cls] || []).forEach(subject => {
                const d = document.createElement('div'); d.className = 'rb-mark-card result-mark-row'; d.dataset.subject = subject;
                d.innerHTML = `<label class="rb-mark-label">${resultEsc(subject)} <small>(১০০)</small></label>
                    <input class="result-mark" data-subject="${resultEsc(subject)}" type="number" inputmode="decimal" min="0" max="100" step="0.5" value="0">
                    <label class="rb-absent"><input class="result-absent" type="checkbox"> অনুপস্থিত</label>`;
                const absent = d.querySelector('.result-absent'), mark = d.querySelector('.result-mark');
                absent.addEventListener('change', () => { mark.disabled = absent.checked; mark.value = absent.checked ? '' : '0'; });
                box.appendChild(d);
            });
        }
        async function loadResultStudents(){
            const cls = rbEl('resultClass').value, sel = rbEl('resultStudent');
            sel.innerHTML = '<option value="">শিক্ষার্থী বাছাই করুন</option>';
            if (!cls) return;
            try {
                const group = resultGroupKey(), drafts = await resultGet('examResultDrafts') || {}, published = await resultGet('publicResults') || {},
                    done = new Set([...Object.keys(drafts), ...Object.keys(published)]), code = resultClassCodes[cls],
                    keys = await storeListKeys('student:' + code + ':'), students = [];
                for (const key of keys) {
                    const st = rbParse(await storeGet(key));
                    if (!st || !st.name) continue;
                    const roll = String(st.roll ?? key.split(':').pop()), id = group ? resultRecordId(group, roll) : '';
                    if (id && done.has(id) && id !== editingResultId) continue;
                    students.push({roll, name: st.name, uid: st.studentUid || ''});
                }
                students.sort(resultSortRoll);
                students.forEach(st => {
                    const op = document.createElement('option'); op.value = st.roll; op.textContent = `রোল ${st.roll} — ${st.name}`;
                    op.dataset.name = st.name; op.dataset.uid = st.uid; sel.appendChild(op);
                });
                if (!students.length) sel.innerHTML = '<option value="">এই পরীক্ষায় বাকি শিক্ষার্থীর ফলাফল তৈরি হয়ে গেছে</option>';
            } catch (e) { rbMsg(e.message, false); }
        }
        async function editExamResult(id){
            try {
                const draft = await resultGet('examResultDrafts/' + id), pub = await resultGet('publicResults/' + id), rec = draft || pub;
                if (!rec) throw Error('ফলাফলটি পাওয়া যায়নি।');
                rbShowTab('entry');
                editingResultId = id; editingResultWasPublished = !!pub;
                rbEl('resultYear').value = rec.year; rbEl('resultExam').value = rec.exam; rbEl('resultClass').value = rec.className;
                await buildResultMarkInputs(); await loadResultStudents();
                const sel = rbEl('resultStudent'); sel.value = String(rec.roll); sel.disabled = true;
                rbEl('resultStatusMode').value = rec.statusMode || 'auto';
                document.querySelectorAll('.result-mark-row').forEach(row => {
                    const m = (rec.marks || []).find(x => x.subject === row.dataset.subject);
                    const input = row.querySelector('.result-mark'), absent = row.querySelector('.result-absent');
                    if (m && m.absent) { absent.checked = true; input.disabled = true; input.value = ''; } else { input.value = m && m.mark !== undefined && m.mark !== null ? m.mark : 0; }
                });
                rbEl('saveResultBtn').textContent = 'পরিবর্তন সংরক্ষণ করুন';
                rbEl('resultMarksFields').scrollIntoView({behavior: 'smooth', block: 'center'});
                rbMsg(`রোল ${rec.roll}-এর ফলাফল সম্পাদনার জন্য খোলা হয়েছে।`);
            } catch (e) { rbMsg('সম্পাদনা করা যায়নি: ' + e.message, false); }
        }
        function rbRank(list){
            return list.sort((a, b) => (a.status === 'অনুপস্থিত') - (b.status === 'অনুপস্থিত') || Number(b.total || 0) - Number(a.total || 0) || resultSortRoll(a, b));
        }
        async function saveExamResultToFirebase(){
            const btn = rbEl('saveResultBtn');
            try {
                const year = rbEl('resultYear').value, exam = rbEl('resultExam').value, cls = rbEl('resultClass').value, sel = rbEl('resultStudent'),
                    roll = sel.value, name = sel.selectedOptions[0]?.dataset.name, uid = sel.selectedOptions[0]?.dataset.uid || '';
                if (!year || !cls || !roll || !name) throw Error('বছর, শ্রেণি ও শিক্ষার্থী নির্বাচন করুন।');
                const wasPublished = editingResultWasPublished, group = resultGroupKey(), id = editingResultId || resultRecordId(group, roll);
                if (!editingResultId) {
                    if (await resultGet('examResultDrafts/' + id) || await resultGet('publicResults/' + id))
                        throw Error(`রোল ${roll}-এর ফলাফল আগে থেকেই তৈরি আছে। তালিকা থেকে সম্পাদনা করুন।`);
                }
                const marks = [...document.querySelectorAll('.result-mark-row')].map(row => {
                    const absent = row.querySelector('.result-absent').checked;
                    return {subject: row.dataset.subject, mark: absent ? null : Number(row.querySelector('.result-mark').value), absent};
                });
                if (!marks.length || marks.some(x => !x.absent && (!Number.isFinite(x.mark) || x.mark < 0 || x.mark > 100)))
                    throw Error('প্রতিটি বিষয়ের নম্বর ০ থেকে ১০০-এর মধ্যে দিন অথবা অনুপস্থিত নির্বাচন করুন।');
                const total = marks.reduce((a, b) => a + (b.absent ? 0 : b.mark), 0), full = marks.length * 100, average = total / marks.length,
                    allAbsent = marks.every(x => x.absent),
                    previous = editingResultId ? (await resultGet('examResultDrafts/' + id) || await resultGet('publicResults/' + id)) : null;
                const record = {
                    year: Number(year), exam, className: cls, classCode: resultClassCodes[cls], roll: String(roll), studentName: name, studentUid: uid || previous?.studentUid || '',
                    marks, total, fullMarks: full, average: Number(average.toFixed(2)),
                    grade: allAbsent ? 'অনুপস্থিত' : resultGrade(average), status: allAbsent ? 'অনুপস্থিত' : 'উপস্থিত',
                    createdAt: previous?.createdAt || Date.now(), updatedAt: Date.now(), published: wasPublished
                };
                record.statusMode = rbEl('resultStatusMode').value || 'auto';
                record.autoStatus = rbAutoStatus(record);
                record.finalStatus = rbFinalStatus(record);
                await resultSet('examResultDrafts/' + id, record);
                if (wasPublished) await rbRepublishGroup(group);
                resetResultEditor();
                rbMsg(wasPublished ? 'প্রকাশিত ফলাফল সংশোধন করে পাবলিক পেজেও আপডেট করা হয়েছে।' : `রোল ${roll}-এর ফলাফল খসড়া হিসেবে সংরক্ষিত হয়েছে।`);
                await loadResultStudents(); await loadAdminSavedResults();
            } catch (e) { console.error(e); rbMsg('সংরক্ষণ হয়নি: ' + e.message, false); }
            finally { btn.disabled = false; btn.textContent = editingResultId ? 'পরিবর্তন সংরক্ষণ করুন' : 'ফলাফল সংরক্ষণ করুন'; }
        }
        async function rbRepublishGroup(group){
            const drafts = await resultGet('examResultDrafts') || {}, prefix = group + '_';
            const ranked = rbRank(Object.entries(drafts).filter(([k]) => k.startsWith(prefix)).map(([k, r]) => ({id: k, ...r})));
            const now = Date.now(), paths = {};
            ranked.forEach((r, i) => {
                const {id, ...data} = r; data.position = i + 1; data.published = true; data.publishedAt = now; data.finalStatus = rbFinalStatus(data);
                paths['publicResults/' + id] = data;
            });
            const meta = await resultGet('publicResultsMeta/' + group);
            if (meta) paths['publicResultsMeta/' + group] = {...meta, totalStudents: ranked.length, updatedAt: now};
            await rbUpdate(paths);
        }
        async function deleteExamResult(id){
            const ok = await rbConfirm({title: 'ফলাফল মুছবেন?', html: 'এই শিক্ষার্থীর ফলাফল খসড়া ও পাবলিক তালিকা—দুই জায়গা থেকেই মুছে যাবে।', okText: 'হ্যাঁ, মুছুন', danger: true});
            if (!ok) return;
            try {
                const draft = await resultGet('examResultDrafts/' + id), pub = await resultGet('publicResults/' + id);
                if (!draft && !pub) throw Error('ফলাফলটি আর পাওয়া যাচ্ছে না।');
                const rec = draft || pub, group = `${rec.year}_${encodeURIComponent(rec.exam)}_${rec.classCode}`;
                const remaining = Object.keys(await resultGet('publicResults') || {})
                    .filter(k => k.startsWith(group + '_') && k !== id);
                const meta = await resultGet('publicResultsMeta/' + group);
                const paths = { ['examResultDrafts/' + id]: null, ['publicResults/' + id]: null };
                if (meta) {
                    paths['publicResultsMeta/' + group] = remaining.length
                        ? {...meta, totalStudents: remaining.length, updatedAt: Date.now()}
                        : null;
                }
                await rbUpdate(paths);
                await loadResultStudents(); await loadAdminSavedResults();
                rbMsg(`রোল ${rec.roll}-এর ফলাফল মুছে ফেলা হয়েছে।`);
            } catch (e) { rbMsg('মুছতে পারা যায়নি: ' + e.message, false); }
        }

        /* ---------- Admin: change Pass/Fail mode of one student at any time ---------- */
        async function rbSetStatusMode(id, mode){
            const draft = await resultGet('examResultDrafts/' + id), pub = await resultGet('publicResults/' + id);
            if (!draft && !pub) throw Error('ফলাফলটি পাওয়া যায়নি।');
            const base = draft || pub, finalStatus = rbFinalStatus({...base, statusMode: mode}), autoStatus = rbAutoStatus(base), now = Date.now(), upd = {};
            [['examResultDrafts', draft], ['publicResults', pub]].forEach(([node, ex]) => {
                if (!ex) return;
                upd[`${node}/${id}/statusMode`] = mode; upd[`${node}/${id}/autoStatus`] = autoStatus;
                upd[`${node}/${id}/finalStatus`] = finalStatus; upd[`${node}/${id}/updatedAt`] = now;
            });
            await rbUpdate(upd);
            return finalStatus;
        }

        /* ---------- list + publish ---------- */
        let rbMarksheetData = {};
        function rbShowMarksheet(id){
            const d = rbMarksheetData[id]; if (!d) return;
            const r = d.record, fin = rbFinalStatus(r), isAbs = r.status === 'অনুপস্থিত';
            const rows = (r.marks || []).map(m => `<tr><td>${resultEsc(m.subject)}</td><td class="rb-ms-num">${m.absent ? '<span class="rb-subj-abs">অনুপস্থিত</span>' : resultEsc(resultBn(m.mark))}</td></tr>`).join('');
            rbInfoModal('📄 মার্কশিট', `<div class="rb-ms-head"><strong>${resultEsc(r.studentName)}</strong><span>রোল: ${resultEsc(resultBn(r.roll))} • ${resultEsc(r.className || '')}</span><span>${resultEsc(r.exam || '')} ${resultEsc(resultBn(r.year || ''))}</span></div>
                <table class="rb-ms-table"><thead><tr><th>বিষয়</th><th>প্রাপ্ত নম্বর</th></tr></thead><tbody>${rows}</tbody>
                <tfoot><tr><td>মোট</td><td class="rb-ms-num">${isAbs ? '—' : resultEsc(resultBn(r.total)) + ' / ' + resultEsc(resultBn(r.fullMarks))}</td></tr>
                <tr><td>গ্রেড</td><td class="rb-ms-num">${resultEsc(r.grade || '')}</td></tr>
                <tr><td>মেধাস্থান</td><td class="rb-ms-num">${resultEsc(resultBn(d.position || ''))}</td></tr>
                <tr><td>ফলাফল</td><td class="rb-ms-num">${rbBadge(fin)}</td></tr></tfoot></table>`);
        }

        /* ---------- তালিকায় মার্কে ক্লিক করে সরাসরি এডিট ----------
           মার্ক সেলে ক্লিক (অথবা সম্পাদনা) করলে ওই সারির সব বিষয়ের নম্বর
           ইনপুট হয়ে যায় আর সম্পাদনা বাটন "সংরক্ষণ" হয়ে যায়।
           সংরক্ষণ করলে মোট/গ্রেড/মেধাস্থান নতুন করে হিসাব হয়ে তালিকা রিফ্রেশ হয়। */
        let rbInlineEditId = null;
        let rbInlineOriginal = null;
        function rbFindSavedRow(id){
            const box = rbEl('adminSavedResults'); if (!box) return null;
            return [...box.querySelectorAll('tr[data-row-id]')].find(tr => tr.dataset.rowId === id) || null;
        }
        function rbBnToNum(v){
            const en = String(v ?? '').replace(/[০-৯]/g, d => '০১২৩৪৫৬৭৮৯'.indexOf(d)).trim();
            return en === '' ? null : Number(en);
        }
        function rbStartInlineEdit(id, focusSubject){
            if (rbInlineEditId && rbInlineEditId !== id) rbCancelInlineEdit();
            const d = rbMarksheetData[id]; if (!d || !d.record) return;
            const rec = d.record, row = rbFindSavedRow(id); if (!row) return;
            if (rbInlineEditId === id) {
                const inp = [...row.querySelectorAll('.rb-mark-input')].find(x => !focusSubject || x.dataset.subject === focusSubject) || row.querySelector('.rb-mark-input');
                if (inp) { inp.focus(); inp.select(); }
                return;
            }
            rbInlineEditId = id;
            rbInlineOriginal = JSON.parse(JSON.stringify(rec));
            row.classList.add('rb-editing');
            row.querySelectorAll('td.rb-subj-td[data-editable-mark]').forEach(td => {
                const sub = td.dataset.subject;
                const m = (rec.marks || []).find(k => k.subject === sub);
                td.dataset.originalHtml = td.innerHTML;
                const val = (!m || m.absent || m.mark === null || m.mark === undefined) ? '' : String(m.mark);
                const inp = document.createElement('input');
                inp.type = 'text'; inp.inputMode = 'decimal'; inp.className = 'rb-mark-input';
                inp.dataset.subject = sub; inp.value = val;
                inp.placeholder = (m && m.absent) ? 'অনুপস্থিত' : '';
                inp.setAttribute('aria-label', sub + ' নম্বর');
                inp.addEventListener('keydown', ev => {
                    if (ev.key === 'Enter') { ev.preventDefault(); rbSaveInlineEdit(id); }
                    else if (ev.key === 'Escape') { ev.preventDefault(); rbCancelInlineEdit(); }
                });
                inp.addEventListener('click', ev => ev.stopPropagation());
                td.innerHTML = '';
                td.appendChild(inp);
            });
            const editBtn = row.querySelector('[data-edit-result]');
            if (editBtn) {
                editBtn.textContent = 'সংরক্ষণ';
                editBtn.classList.add('rb-save-btn');
                if (!row.querySelector('[data-cancel-result]')) {
                    const cancelBtn = document.createElement('button');
                    cancelBtn.type = 'button';
                    cancelBtn.className = 'btn btn-sm btn-ghost';
                    cancelBtn.textContent = 'বাতিল';
                    cancelBtn.dataset.cancelResult = id;
                    cancelBtn.addEventListener('click', () => rbCancelInlineEdit());
                    editBtn.after(cancelBtn);
                }
            }
            const target = [...row.querySelectorAll('.rb-mark-input')].find(x => x.dataset.subject === focusSubject) || row.querySelector('.rb-mark-input');
            if (target) { target.focus(); target.select(); }
        }
        function rbCancelInlineEdit(){
            if (!rbInlineEditId) return;
            const row = rbFindSavedRow(rbInlineEditId);
            if (row) {
                row.classList.remove('rb-editing');
                row.querySelectorAll('td.rb-subj-td[data-editable-mark]').forEach(td => {
                    if (td.dataset.originalHtml !== undefined) td.innerHTML = td.dataset.originalHtml;
                });
                const editBtn = row.querySelector('[data-edit-result]');
                if (editBtn) { editBtn.textContent = 'সম্পাদনা'; editBtn.classList.remove('rb-save-btn'); }
                const cancelBtn = row.querySelector('[data-cancel-result]');
                if (cancelBtn) cancelBtn.remove();
            }
            rbInlineEditId = null; rbInlineOriginal = null;
        }
        async function rbSaveInlineEdit(id){
            const rec0 = rbInlineOriginal, row = rbFindSavedRow(id);
            if (!rec0 || !row || rbInlineEditId !== id) return;
            const inputBySubject = {};
            row.querySelectorAll('.rb-mark-input').forEach(inp => { inputBySubject[inp.dataset.subject] = inp.value; });
            const marks = (rec0.marks || []).map(m0 => {
                const raw = inputBySubject[m0.subject];
                if (raw === undefined) return {...m0};
                const num = rbBnToNum(raw);
                if (num === null) return {subject: m0.subject, mark: null, absent: true};
                return {subject: m0.subject, mark: num, absent: false};
            });
            if (!marks.length || marks.some(x => !x.absent && (!Number.isFinite(x.mark) || x.mark < 0 || x.mark > 100))) {
                rbMsg('প্রতিটি বিষয়ের নম্বর ০ থেকে ১০০-এর মধ্যে দিন অথবা ঘর খালি রাখুন (অনুপস্থিত)।', false, 'publishResultMsg');
                return;
            }
            const editBtn = row.querySelector('[data-edit-result]');
            if (editBtn) { editBtn.disabled = true; editBtn.textContent = 'সংরক্ষণ হচ্ছে...'; }
            try {
                const total = marks.reduce((a, b) => a + (b.absent ? 0 : b.mark), 0),
                    full = marks.length * 100, average = total / marks.length,
                    allAbsent = marks.every(x => x.absent);
                const rec = {...rec0, marks, total, fullMarks: full, average: Number(average.toFixed(2)),
                    grade: allAbsent ? 'অনুপস্থিত' : resultGrade(average), status: allAbsent ? 'অনুপস্থিত' : 'উপস্থিত',
                    updatedAt: Date.now()};
                rec.autoStatus = rbAutoStatus(rec);
                rec.finalStatus = rbFinalStatus(rec);
                const pub = await resultGet('publicResults/' + id);
                await resultSet('examResultDrafts/' + id, rec);
                if (pub) {
                    const group = `${rec.year}_${encodeURIComponent(rec.exam)}_${rec.classCode}`;
                    await rbRepublishGroup(group);
                }
                rbInlineEditId = null; rbInlineOriginal = null;
                rbMsg(`রোল ${rec.roll}-এর নম্বর আপডেট হয়েছে।`, true, 'publishResultMsg');
                await loadAdminSavedResults();
            } catch (e) {
                console.error(e);
                rbMsg('সংরক্ষণ হয়নি: ' + e.message, false, 'publishResultMsg');
                const b2 = rbFindSavedRow(id)?.querySelector('[data-edit-result]');
                if (b2) { b2.disabled = false; b2.textContent = 'সংরক্ষণ'; }
            }
        }
        async function loadAdminSavedResults(){
            if (typeof rbSyncClassBar === 'function') rbSyncClassBar();
            const box = rbEl('adminSavedResults'); if (!box) return;
            const group = resultGroupKey();
            if (!group) { box.textContent = 'বছর, শ্রেণি ও পরীক্ষা নির্বাচন করুন।'; return; }
            try {
                const drafts = await resultGet('examResultDrafts') || {}, published = await resultGet('publicResults') || {}, prefix = group + '_',
                    ids = new Set([...Object.keys(drafts).filter(i => i.startsWith(prefix)), ...Object.keys(published).filter(i => i.startsWith(prefix))]),
                    students = [...ids].map(id => ({id, record: drafts[id] || published[id], isPublished: !!published[id]})).sort((a, b) => resultSortRoll(a.record, b.record)),
                    ranked = rbRank([...students].map(x => x.record)); 
                const pos = new Map(ranked.map((r, i) => [String(r.roll), i + 1]));
                const subjects = [];
                students.forEach(x => (x.record.marks || []).forEach(m => { if (m && m.subject && !subjects.includes(m.subject)) subjects.push(m.subject); }));
                rbMarksheetData = {};
                students.forEach(x => { rbMarksheetData[x.id] = {record: x.record, position: pos.get(String(x.record.roll))}; });
                box.innerHTML = students.length ? `<div class="rb-table-wrap rb-sticky-wrap"><table class="rb-table rb-marks-table"><thead><tr><th class="rb-c-roll">রোল</th><th class="rb-c-name">নাম</th>${subjects.map(sub => `<th class="rb-subj rb-subj-th">${resultEsc(sub)}</th>`).join('')}<th>মোট</th><th>গ্রেড</th><th>মেধাস্থান</th><th>ফলাফল</th><th>স্ট্যাটাস নিয়ন্ত্রণ</th><th>অবস্থা</th><th>কাজ</th></tr></thead><tbody>${students.map(x => {
                    const r = x.record, fin = rbFinalStatus(r), manual = r.statusMode === 'pass' || r.statusMode === 'fail';
                    return `<tr data-row-id="${resultEsc(x.id)}"><td data-label="রোল" class="rb-c-roll">${resultEsc(resultBn(r.roll))}</td><td data-label="নাম" class="rb-name rb-c-name">${resultEsc(r.studentName)}</td>
                        ${subjects.map(sub => { const m = (r.marks || []).find(k => k.subject === sub); return `<td class="rb-subj rb-subj-td" data-label="${resultEsc(sub)}" data-editable-mark="${resultEsc(x.id)}" data-subject="${resultEsc(sub)}" title="নম্বর বদলাতে ক্লিক করুন">${!m ? '—' : m.absent ? '<span class="rb-subj-abs">অনুপস্থিত</span>' : resultEsc(resultBn(m.mark))}</td>`; }).join('')}
                        <td class="rb-ms-cell" data-label="মার্কশিট"><button type="button" class="btn btn-sm btn-ghost rb-ms-btn" data-marksheet="${resultEsc(x.id)}">📄 মার্কশিট দেখুন</button></td>
                        <td data-label="মোট">${r.status === 'অনুপস্থিত' ? '—' : `${resultEsc(resultBn(r.total))}/${resultEsc(resultBn(r.fullMarks))}`}</td><td data-label="গ্রেড">${resultEsc(r.grade)}</td>
                        <td data-label="মেধাস্থান">${resultEsc(resultBn(pos.get(String(r.roll))))}</td>
                        <td data-label="ফলাফল">${rbBadge(fin)}${manual ? '<small class="rb-manual">(ম্যানুয়াল)</small>' : ''}</td>
                        <td data-label="স্ট্যাটাস">${rbModeSelect(r.statusMode, `data-status-id="${resultEsc(x.id)}"`)}</td>
                        <td data-label="অবস্থা">${x.isPublished ? '<span class="rb-badge rb-pub">প্রকাশিত</span>' : '<span class="rb-badge rb-draft">খসড়া</span>'}</td>
                        <td data-label="কাজ" class="rb-actions"><button type="button" class="btn btn-sm btn-ghost" data-edit-result="${resultEsc(x.id)}">সম্পাদনা</button> <button type="button" class="btn btn-sm btn-alert" data-remove-result="${resultEsc(x.id)}">মুছুন</button></td></tr>`;
                }).join('')}</tbody></table></div><p class="rb-count">সংরক্ষিত: ${resultBn(students.length)} জন</p>` : 'এখনো কোনো ফলাফল তৈরি হয়নি।';
                box.querySelectorAll('[data-marksheet]').forEach(b => b.addEventListener('click', () => rbShowMarksheet(b.dataset.marksheet)));
                box.querySelectorAll('[data-edit-result]').forEach(b => b.addEventListener('click', () => {
                    const id = b.dataset.editResult;
                    if (rbInlineEditId === id) { rbSaveInlineEdit(id); return; }
                    if (rbInlineEditId) rbCancelInlineEdit();
                    rbStartInlineEdit(id);
                }));
                box.querySelectorAll('[data-editable-mark]').forEach(td => td.addEventListener('click', e => {
                    if (e.target && e.target.classList && e.target.classList.contains('rb-mark-input')) return;
                    const id = td.dataset.editableMark;
                    if (rbInlineEditId) rbCancelInlineEdit();
                    rbStartInlineEdit(id, td.dataset.subject);
                }));
                box.querySelectorAll('[data-remove-result]').forEach(b => b.addEventListener('click', () => deleteExamResult(b.dataset.removeResult)));
                box.querySelectorAll('[data-status-id]').forEach(s => s.addEventListener('change', async () => {
                    s.disabled = true;
                    try { const fin = await rbSetStatusMode(s.dataset.statusId, s.value); rbMsg('স্ট্যাটাস আপডেট হয়েছে: ' + rbStatusLabel(fin) + (published[s.dataset.statusId] ? ' (পাবলিক পেজেও আপডেট হয়েছে)' : ''), true, 'publishResultMsg'); }
                    catch (e) { rbMsg('স্ট্যাটাস বদলানো যায়নি: ' + e.message, false, 'publishResultMsg'); }
                    await loadAdminSavedResults();
                }));
                const publishedCount = students.filter(x => x.isPublished).length, btn = rbEl('publishResultsBtn');
                btn.textContent = publishedCount ? 'প্রকাশ বন্ধ করুন' : 'সব ফলাফল প্রকাশ করুন';
                btn.dataset.action = publishedCount ? 'unpublish' : 'publish'; btn.disabled = !students.length;
                rbMsg(publishedCount ? 'ফলাফল বর্তমানে প্রকাশিত আছে। চাইলে প্রকাশ বন্ধ করতে পারেন।' : 'প্রকাশের আগে সব শিক্ষার্থীর ফলাফল তৈরি ও যাচাই করুন।', true, 'publishResultMsg');
            } catch (e) { box.textContent = 'ফলাফল লোড হয়নি: ' + e.message; }
        }
        async function publishAllExamResults(){
            const btn = rbEl('publishResultsBtn');
            try {
                const group = resultGroupKey(), cls = rbEl('resultClass').value;
                if (!group || !cls) throw Error('বছর, শ্রেণি ও পরীক্ষা নির্বাচন করুন।');
                const drafts = await resultGet('examResultDrafts') || {}, published = await resultGet('publicResults') || {}, prefix = group + '_',
                    records = Object.entries(drafts).filter(([id]) => id.startsWith(prefix));
                if (btn.dataset.action === 'unpublish') {
                    if (!await rbConfirm({title: 'প্রকাশ বন্ধ করবেন?', html: 'প্রকাশিত ফলাফল পাবলিক পেজ থেকে সরবে। খসড়া ফলাফল মুছে যাবে না।', okText: 'প্রকাশ বন্ধ করুন', danger: true})) return;
                    const paths = { ['publicResultsMeta/' + group]: null };
                    Object.keys(published).filter(i => i.startsWith(prefix))
                        .forEach(id => { paths['publicResults/' + id] = null; });
                    await rbUpdate(paths);
                    await loadAdminSavedResults();
                    rbMsg('ফলাফল প্রকাশ বন্ধ করা হয়েছে। খসড়া ফলাফল সংরক্ষিত আছে।', true, 'publishResultMsg'); return;
                }
                const keys = await storeListKeys('student:' + resultClassCodes[cls] + ':');
                if (!keys.length) throw Error('এই শ্রেণিতে শিক্ষার্থী নেই।');
                if (records.length !== keys.length) throw Error(`সব শিক্ষার্থীর ফলাফল তৈরি হয়নি। মোট শিক্ষার্থী ${keys.length} জন, ফলাফল তৈরি ${records.length} জন।`);
                const ranked = rbRank(records.map(([id, r]) => ({id, ...r}))), now = Date.now(), paths = {};
                ranked.forEach((r, i) => { const {id, ...rec} = r; rec.position = i + 1; rec.published = true; rec.publishedAt = now; rec.finalStatus = rbFinalStatus(rec); paths['publicResults/' + id] = rec; });
                paths['publicResultsMeta/' + group] = {year: Number(rbEl('resultYear').value), exam: rbEl('resultExam').value, className: cls, totalStudents: ranked.length, published: true, publishedAt: now};
                await rbUpdate(paths);
                rbMsg('সফলভাবে সব শিক্ষার্থীর ফলাফল পাবলিক করা হয়েছে।', true, 'publishResultMsg');
                await loadAdminSavedResults();
            } catch (e) { console.error(e); rbMsg(e.message, false, 'publishResultMsg'); }
            finally { btn.disabled = false; }
        }


        /* ---------- সবার ফলাফল A4 PDF (মেরিট লিস্ট) ---------- */
        async function downloadResultPdf(){
            const btn = rbEl('downloadResultPdfBtn');
            try {
                const group = resultGroupKey(), cls = rbEl('resultClass').value,
                    year = rbEl('resultYear').value, exam = rbEl('resultExam').value;
                if (!group || !cls) throw Error('আগে বছর, পরীক্ষা ও শ্রেণি নির্বাচন করুন।');
                if (btn) { btn.disabled = true; btn.textContent = 'PDF তৈরি হচ্ছে...'; }
                const drafts = await resultGet('examResultDrafts') || {}, published = await resultGet('publicResults') || {}, prefix = group + '_',
                    ids = new Set([...Object.keys(drafts).filter(i => i.startsWith(prefix)), ...Object.keys(published).filter(i => i.startsWith(prefix))]),
                    students = [...ids].map(id => ({ id, record: drafts[id] || published[id] })).filter(x => x.record);
                if (!students.length) throw Error('এই পরীক্ষার কোনো ফলাফল পাওয়া যায়নি।');
                const subjects = [];
                students.forEach(x => (x.record.marks || []).forEach(m => { if (m && m.subject && !subjects.includes(m.subject)) subjects.push(m.subject); }));
                (resultSubjectsByClass[cls] || []).forEach(s => { if (!subjects.includes(s)) subjects.push(s); });
                const ranked = rbRank(students.map(x => x.record));
                const fullMarks = ranked.length && Number(ranked[0].fullMarks) ? Number(ranked[0].fullMarks) : subjects.length * 100;
                const passCount = ranked.filter(r => rbFinalStatus(r) === 'pass').length;
                const failCount = ranked.filter(r => rbFinalStatus(r) === 'fail').length;
                const absCount = ranked.filter(r => rbFinalStatus(r) === 'absent').length;
                const rows = ranked.map((r, i) => {
                    const absent = r.status === 'অনুপস্থিত', fin = rbFinalStatus(r);
                    const subjCells = subjects.map(sub => {
                        const m = (r.marks || []).find(k => k.subject === sub);
                        if (!m) return '<td>—</td>';
                        if (m.absent || m.mark === null || m.mark === undefined || m.mark === '') return '<td class="abs">অনুপ.</td>';
                        return '<td>' + resultEsc(resultBn(m.mark)) + '</td>';
                    }).join('');
                    const avgTxt = (r.average === undefined || r.average === null) ? '—' : resultBn(Number(r.average).toFixed(2));
                    return '<tr><td>' + (absent ? '—' : resultBn(i + 1)) + '</td><td>' + resultEsc(resultBn(r.roll)) + '</td><td class="nm">' + resultEsc(r.studentName || '') + '</td>' +
                        subjCells +
                        '<td class="b">' + (absent ? '—' : resultEsc(resultBn(r.total))) + '</td><td>' + (absent ? '—' : avgTxt) + '</td>' +
                        '<td>' + (absent ? 'অনুপস্থিত' : resultEsc(r.grade || '')) + '</td>' +
                        '<td class="' + (fin === 'pass' ? 'pass' : fin === 'fail' ? 'fail' : 'abs') + '">' + rbStatusLabel(fin) + '</td></tr>';
                }).join('');
                const logo = new URL('madrasa.jpeg', location.href).href;
                const colCount = subjects.length + 7;
                const fs = colCount >= 14 ? '2.9mm' : colCount >= 12 ? '3.2mm' : '3.6mm';
                const css =
                    '@page{size:A4 portrait;margin:9mm}' +
                    '*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
                    'html,body{margin:0;padding:0;background:#fff;color:#111;font-family:"Hind Siliguri","Noto Sans Bengali","Kalpurush",sans-serif}' +
                    '.bar{position:sticky;top:0;background:#0f3d2e;color:#fff;padding:10px;text-align:center;font-size:14px;z-index:5}' +
                    '.bar button{font:inherit;font-weight:700;background:#c9a227;color:#0f3d2e;border:0;border-radius:8px;padding:8px 16px;margin-left:8px;cursor:pointer}' +
                    '.sheet{width:192mm;margin:0 auto;padding:2mm 0}' +
                    '.hd{display:flex;align-items:center;gap:4mm;border-bottom:.6mm solid #0f3d2e;padding-bottom:2mm;margin-bottom:2mm}' +
                    '.hd img{width:15mm;height:15mm;object-fit:cover;border-radius:50%;border:.4mm solid #c9a227}' +
                    '.hd .t{flex:1;text-align:center}.hd .m{font-size:5.6mm;font-weight:700;color:#0f3d2e;line-height:1.2}' +
                    '.hd .s{font-size:3.8mm;font-weight:600;margin-top:.8mm}' +
                    '.hd .r{font-size:3mm;text-align:right;line-height:1.6;min-width:40mm}' +
                    'table{border-collapse:collapse;width:100%;table-layout:fixed;font-size:' + fs + '}' +
                    'th,td{border:.25mm solid #444;text-align:center;padding:.9mm .5mm;line-height:1.25;overflow:hidden}' +
                    'thead th{background:#0f3d2e;color:#fff;font-weight:700}' +
                    'thead{display:table-header-group}tbody tr{page-break-inside:avoid}' +
                    'tbody tr:nth-child(even) td{background:#f4f6f2}' +
                    'td.nm{text-align:left;font-weight:600;white-space:nowrap}' +
                    'td.b{font-weight:700}.pass{color:#0b6b3a;font-weight:700}.fail{color:#b3201a;font-weight:700}.abs{color:#8a6d1a;font-weight:700}' +
                    '.ft{display:flex;justify-content:space-between;align-items:flex-end;margin-top:5mm;font-size:3.2mm}' +
                    '.sg{display:flex;gap:18mm}.sg div{border-top:.3mm solid #222;padding-top:1mm;min-width:34mm;text-align:center}' +
                    '@media print{.bar{display:none}.sheet{margin:0}}';
                const html = '<!doctype html><html lang="bn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
                    '<title>ফলাফল — ' + resultEsc(cls) + ' — ' + resultEsc(exam) + ' ' + resultEsc(resultBn(year)) + '</title>' +
                    '<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Hind+Siliguri:wght@400;600;700&display=swap" rel="stylesheet">' +
                    '<style>' + css + '</style></head><body>' +
                    '<div class="bar">PDF করতে নিচের বাটনে চাপুন → প্রিন্ট ডায়ালগে "Save as PDF" বেছে নিন (কাগজ: A4) <button onclick="window.print()">🖨️ PDF ডাউনলোড / প্রিন্ট</button></div>' +
                    '<div class="sheet"><div class="hd"><img src="' + logo + '" alt="" onerror="this.style.display=\'none\'">' +
                    '<div class="t"><div class="m">আল হামরা নূরানী মাদ্রাসা</div><div class="s">' + resultEsc(exam) + ' — ' + resultEsc(resultBn(year)) + ' · ' + resultEsc(cls) + ' — মেধা তালিকা</div></div>' +
                    '<div class="r">মোট শিক্ষার্থী: <b>' + resultBn(ranked.length) + '</b> জন<br>উত্তীর্ণ: <b>' + resultBn(passCount) + '</b> · অনুত্তীর্ণ: <b>' + resultBn(failCount) + '</b>' + (absCount ? '<br>অনুপস্থিত: <b>' + resultBn(absCount) + '</b> জন' : '') + '</div></div>' +
                    '<table><thead><tr><th style="width:11mm">মেধাস্থান</th><th style="width:10mm">রোল</th><th style="width:44mm">নাম</th>' +
                    subjects.map(s => '<th>' + resultEsc(s) + '</th>').join('') +
                    '<th style="width:15mm">মোট<br>' + resultEsc(resultBn(fullMarks)) + '</th><th style="width:11mm">গড়</th><th style="width:13mm">গ্রেড</th><th style="width:19mm">ফলাফল</th></tr></thead><tbody>' + rows + '</tbody></table>' +
                    '<div class="ft"><div>বি.দ্র.: অনুপস্থিত শিক্ষার্থী তালিকার শেষে দেওয়া হয়েছে।</div><div class="sg"><div>শ্রেণি শিক্ষক</div><div>প্রধান শিক্ষক</div></div></div></div>' +
                    '</body></html>';
                let w = null;
                try { w = window.open('', '_blank'); } catch (e) { w = null; }
                if (w && w.document) {
                    w.document.open(); w.document.write(html); w.document.close();
                    try {
                        var sc = w.document.createElement('script');
                        sc.textContent = 'window.addEventListener("load",function(){var go=function(){setTimeout(function(){window.print()},350)};if(document.fonts&&document.fonts.ready){Promise.race([document.fonts.ready,new Promise(function(r){setTimeout(r,2500)})]).then(go)}else{go()}});';
                        (w.document.body || w.document.documentElement).appendChild(sc);
                    } catch (e) {}
                }
                else alert('পপআপ বন্ধ আছে — ব্রাউজারে এই সাইটের জন্য পপআপ চালু করে আবার চাপুন।');
                rbMsg('PDF প্রিন্ট উইন্ডো খোলা হয়েছে — সেখানে "Save as PDF" বেছে নিলেই ডাউনলোড হবে।', true, 'publishResultMsg');
            } catch (e) {
                console.error(e);
                rbMsg('PDF তৈরি হয়নি: ' + e.message, false, 'publishResultMsg');
            } finally {
                if (btn) { btn.disabled = false; btn.textContent = '📄 সবার ফলাফল PDF ডাউনলোড (A4)'; }
            }
        }

        /* ---------- Promotion ---------- */
        let rbPromoRows = [], rbPromoBusy = false;
        async function loadPromotionList(){
            const box = rbEl('promotionList'), cls = rbEl('promotionClass').value, year = rbEl('promotionYear').value;
            rbPromoRows = []; box.innerHTML = ''; rbEl('promotionActions').style.display = 'none';
            if (!cls || !year) { box.innerHTML = '<p class="rb-hint">বছর ও শ্রেণি নির্বাচন করলে বার্ষিক পরীক্ষার তালিকা আসবে।</p>'; return; }
            box.textContent = 'লোড হচ্ছে...';
            try {
                const code = resultClassCodes[cls], group = `${year}_${encodeURIComponent(RB_ANNUAL)}_${code}`, meta = await resultGet('publicResultsMeta/' + group);
                if (!meta || !meta.published) throw Error('এই বছরের বার্ষিক ফলাফল এখনো প্রকাশ করা হয়নি। আগে "ফলাফল তালিকা ও প্রকাশ" থেকে প্রকাশ করুন।');
                const data = await resultGet('publicResults') || {}, claims = await resultGet(`${RB_HIST}/promoted/annual_${year}_${code}`) || {};
                const recs = Object.entries(data).filter(([id, r]) => id.startsWith(group + '_') && r.published).map(([id, r]) => ({id, ...r})).sort(resultSortRoll);
                await refreshFromCloud();
                const nextCode = RB_NEXT[code], existingTarget = nextCode ? await storeListKeys('student:' + nextCode + ':') : [];
                const taken = new Set(existingTarget.map(k => k.split(':')[2]));
                for (const r of recs) {
                    const st = await rbReadStudent(code, r.roll); let note = '', disabled = false;
                    if (!st) { note = 'বর্তমান শ্রেণিতে নেই (আগেই সরানো/মোছা)'; disabled = true; }
                    else if (String(st.name).trim() !== String(r.studentName).trim()) { note = 'নাম মেলেনি — হাতে যাচাই করুন'; disabled = true; }
                    else if (st.studentUid && claims[st.studentUid]) { note = 'এই পরীক্ষার ভিত্তিতে ইতিমধ্যে ' + (code === 'c3' ? 'সমাপনী' : 'উন্নীত'); disabled = true; }
                    rbPromoRows.push({rec: r, student: st, finalStatus: rbFinalStatus(r), note, disabled});
                }
                rbRenderPromotion(code, year, taken);
            } catch (e) { box.innerHTML = `<p class="rb-error">${resultEsc(e.message)}</p>`; }
        }
        function rbSuggestRolls(code){
            if (!RB_NEXT[code]) return;
            const used = new Set(rbPromoRows.__taken || []);
            rbPromoRows.filter(r => r.checked && r.manualRoll && r.newRoll).forEach(r => used.add(String(r.newRoll)));
            const nums = () => [...used].map(x => parseInt(x)).filter(Number.isFinite);
            rbPromoRows.filter(r => !r.disabled && r.checked && !r.manualRoll).forEach(r => {
                let n = (nums().length ? Math.max(...nums()) : 0) + 1;
                while (used.has(String(n))) n++;
                r.newRoll = String(n); used.add(String(n));
            });
            rbPromoRows.forEach(r => {
                const inp = document.querySelector(`[data-newroll="${CSS.escape(r.rec.id)}"]`);
                if (inp && !r.manualRoll) inp.value = r.checked ? (r.newRoll || '') : '';
            });
        }
        function rbRenderPromotion(code, year, taken){
            const box = rbEl('promotionList'), nextCode = RB_NEXT[code], isGrad = !nextCode;
            rbPromoRows.__taken = [...taken];
            const pass = rbPromoRows.filter(r => r.finalStatus === 'pass').length, fail = rbPromoRows.filter(r => r.finalStatus === 'fail').length, abs = rbPromoRows.filter(r => r.finalStatus === 'absent').length;
            box.innerHTML = `<p class="rb-summary">মোট ${resultBn(rbPromoRows.length)} জন • উত্তীর্ণ ${resultBn(pass)} • অনুত্তীর্ণ ${resultBn(fail)}${abs ? ' • অনুপস্থিত ' + resultBn(abs) : ''} • নির্বাচিত <b id="rbSelCount">০</b></p>
              <label class="rb-selectall"><input type="checkbox" id="rbSelectAll"> সব নির্বাচন/বাতিল (শুধু আপনার নিজের সিদ্ধান্তে)</label>
              <div class="rb-table-wrap"><table class="rb-table rb-promo"><thead><tr><th>নির্বাচন</th><th>নাম</th><th>বর্তমান শ্রেণি</th><th>রোল</th><th>ফলাফল</th><th>স্ট্যাটাস</th><th>পরবর্তী শ্রেণি</th>${isGrad ? '' : '<th>নতুন রোল</th>'}</tr></thead><tbody>
              ${rbPromoRows.map(r => `<tr class="${r.disabled ? 'rb-disabled' : ''}"><td data-label="নির্বাচন"><input type="checkbox" class="rb-check" data-pid="${resultEsc(r.rec.id)}" ${r.disabled ? 'disabled' : ''}></td>
                <td data-label="নাম" class="rb-name">${resultEsc(r.rec.studentName)}${r.note ? `<small class="rb-note">${resultEsc(r.note)}</small>` : ''}</td>
                <td data-label="বর্তমান শ্রেণি">${resultEsc(RB_CLASS_LABEL[code])}</td><td data-label="রোল">${resultEsc(resultBn(r.rec.roll))}</td>
                <td data-label="ফলাফল">${r.rec.status === 'অনুপস্থিত' ? '—' : resultEsc(resultBn(r.rec.total)) + '/' + resultEsc(resultBn(r.rec.fullMarks)) + ' (' + resultEsc(r.rec.grade) + ')'}</td>
                <td data-label="স্ট্যাটাস">${rbBadge(r.finalStatus)}</td>
                <td data-label="পরবর্তী শ্রেণি">${isGrad ? '<span class="rb-badge rb-grad">সমাপনী (Graduated)</span>' : resultEsc(RB_CLASS_LABEL[nextCode])}</td>
                ${isGrad ? '' : `<td data-label="নতুন রোল"><input class="rb-roll" data-newroll="${resultEsc(r.rec.id)}" inputmode="numeric" placeholder="নতুন রোল" disabled></td>`}</tr>`).join('')}</tbody></table></div>`;
            const upd = () => { rbEl('rbSelCount').textContent = resultBn(rbPromoRows.filter(r => r.checked).length); };
            box.querySelectorAll('.rb-check').forEach(c => c.addEventListener('change', () => {
                const r = rbPromoRows.find(x => x.rec.id === c.dataset.pid); r.checked = c.checked;
                const inp = box.querySelector(`[data-newroll="${CSS.escape(r.rec.id)}"]`); if (inp) inp.disabled = !c.checked;
                rbSuggestRolls(code); upd();
            }));
            box.querySelectorAll('.rb-roll').forEach(inp => inp.addEventListener('input', () => {
                const r = rbPromoRows.find(x => x.rec.id === inp.dataset.newroll); r.manualRoll = true; r.newRoll = inp.value.trim();
            }));
            rbEl('rbSelectAll').addEventListener('change', e => box.querySelectorAll('.rb-check:not(:disabled)').forEach(c => { c.checked = e.target.checked; c.dispatchEvent(new Event('change')); }));
            const act = rbEl('promotionActions'); act.style.display = 'block';
            rbEl('promoteStudentsBtn').textContent = isGrad ? 'নির্বাচিত শিক্ষার্থীদের সমাপনী (Graduated) করুন' : 'নির্বাচিত শিক্ষার্থীদের পরবর্তী শ্রেণিতে পাঠান';
        }
        async function promoteSelectedStudents(){
            if (rbPromoBusy) return;
            const btn = rbEl('promoteStudentsBtn');
            try {
                const cls = rbEl('promotionClass').value, year = rbEl('promotionYear').value, code = resultClassCodes[cls], nextCode = RB_NEXT[code], isGrad = !nextCode;
                const sel = rbPromoRows.filter(r => r.checked && !r.disabled);
                if (!sel.length) throw Error('কোনো শিক্ষার্থী নির্বাচন করা হয়নি।');
                await rbPrepareClassChange();
                if (!isGrad) {
                    rbPromoRows.__taken = (await storeListKeys('student:' + nextCode + ':')).map(k => k.split(':')[2]);
                    const seen = new Set();
                    for (const r of sel) {
                        const v = String(r.newRoll || '').trim();
                        if (!v) throw Error(`${r.rec.studentName}-এর নতুন রোল দিন।`);
                        if (seen.has(v)) throw Error(`নতুন রোল ${v} একাধিক শিক্ষার্থীর জন্য দেওয়া হয়েছে।`);
                        if ((rbPromoRows.__taken || []).includes(v)) throw Error(`পরের শ্রেণিতে রোল ${v} আগে থেকেই আছে।`);
                        seen.add(v);
                    }
                }
                const failN = sel.filter(r => r.finalStatus !== 'pass').length;
                const html = `<p><b>${resultBn(sel.length)} জন</b> শিক্ষার্থীকে <b>${resultEsc(RB_CLASS_LABEL[code])}</b> থেকে <b>${isGrad ? 'সমাপনী (Graduated)' : resultEsc(RB_CLASS_LABEL[nextCode])}</b> করা হবে।</p>
                    ${failN ? `<p class="rb-warn">⚠️ এদের মধ্যে ${resultBn(failN)} জন উত্তীর্ণ নন। আপনার সিদ্ধান্ত অনুযায়ী তবুও যাবে।</p>` : ''}
                    <ul class="rb-modal-list">${sel.map(r => `<li>${resultEsc(r.rec.studentName)} — রোল ${resultEsc(resultBn(r.rec.roll))}${isGrad ? '' : ' → নতুন রোল ' + resultEsc(resultBn(r.newRoll))}</li>`).join('')}</ul>
                    <p class="rb-hint">পুরোনো শ্রেণির রোল, ফলাফল, মার্কশিট ও ফি হিসাব ইতিহাসে সংরক্ষিত থাকবে। নির্বাচন না করা শিক্ষার্থীরা আগের শ্রেণিতেই থাকবে। প্রয়োজনে পরে Undo করা যাবে।</p>`;
                if (!await rbConfirm({title: isGrad ? 'সমাপনী নিশ্চিত করুন' : 'শ্রেণি উন্নীতকরণ নিশ্চিত করুন', html, okText: isGrad ? 'হ্যাঁ, সমাপনী করুন' : 'হ্যাঁ, পাঠান'})) return;
                rbPromoBusy = true; btn.disabled = true;
                const batchId = rbNewId('batch_'), ok = [], bad = [];
                await resultSet(`${RB_HIST}/batches/${batchId}/meta`, {batchId, year: Number(year), fromCode: code, toCode: nextCode, kind: isGrad ? 'graduate' : 'promote', count: sel.length, createdAt: Date.now()});
                let i = 0;
                for (const r of sel) {
                    i++; rbMsg(`প্রক্রিয়া চলছে... ${resultBn(i)}/${resultBn(sel.length)}`, true, 'promotionMsg');
                    try {
                        await rbMoveStudent({fromCode: code, toCode: nextCode, roll: r.rec.roll, newRoll: r.newRoll, kind: isGrad ? 'graduate' : 'promote', year, batchId, resultRec: r.rec, resultId: r.rec.id, expectedName: r.rec.studentName});
                        ok.push(r.rec.studentName);
                    } catch (e) { console.error(e); bad.push(`${r.rec.studentName}: ${e.message}`); }
                }
                await rbRefreshApp();
                rbMsg(`${resultBn(ok.length)} জন সফল।` + (bad.length ? ` ব্যর্থ ${resultBn(bad.length)} জন — ` + bad.join(' | ') : ''), bad.length === 0, 'promotionMsg');
                await loadPromotionList(); await loadPromotionBatches();
            } catch (e) { console.error(e); rbMsg(e.message, false, 'promotionMsg'); }
            finally { rbPromoBusy = false; btn.disabled = false; }
        }
        async function rbRefreshApp(){
            try { smsPanelDirty = true; await Promise.all([renderStudentsTable(), Promise.resolve(refreshFeesTabData())]); } catch (e) { console.warn(e); }
        }

        /* ---------- Undo list ---------- */
        async function loadPromotionBatches(){
            const box = rbEl('promotionBatches'); if (!box) return;
            try {
                const all = await resultGet(RB_HIST + '/batches') || {};
                const list = Object.entries(all).filter(([,b]) => b && b.meta).sort((a, b) => b[1].meta.createdAt - a[1].meta.createdAt).slice(0, 15);
                box.innerHTML = list.length ? list.map(([bid, b]) => {
                    const items = Object.values(b.items || {}), active = items.filter(x => !x.undone);
                    return `<details class="rb-batch"><summary><span class="rb-batch-title">${resultEsc(rbDate(b.meta.createdAt))} — ${resultEsc(RB_CLASS_LABEL[b.meta.fromCode])} ${b.meta.kind === 'graduate' ? '→ সমাপনী' : '→ ' + resultEsc(RB_CLASS_LABEL[b.meta.toCode])} (${resultEsc(resultBn(b.meta.year))}) • ${resultBn(active.length)}/${resultBn(items.length)} জন সক্রিয়</span><button type="button" class="rb-batch-del" data-del-batch="${resultEsc(bid)}">ডিলিট</button></summary>
                        <div class="rb-table-wrap"><table class="rb-table"><thead><tr><th>নাম</th><th>পুরোনো রোল</th><th>নতুন রোল</th><th>অবস্থা</th><th>কাজ</th></tr></thead><tbody>${items.map(x => `<tr><td data-label="নাম" class="rb-name">${resultEsc(x.name)}</td><td data-label="পুরোনো রোল">${resultEsc(resultBn(x.fromRoll))}</td><td data-label="নতুন রোল">${x.toRoll ? resultEsc(resultBn(x.toRoll)) : '—'}</td><td data-label="অবস্থা">${x.undone ? '<span class="rb-badge rb-draft">Undo হয়েছে</span>' : '<span class="rb-badge rb-pub">সক্রিয়</span>'}</td><td data-label="কাজ">${x.undone ? '' : `<button type="button" class="btn btn-sm btn-alert" data-undo-batch="${resultEsc(bid)}" data-undo-uid="${resultEsc(x.uid)}">Undo</button>`}</td></tr>`).join('')}</tbody></table></div></details>`;
                }).join('') : '<p class="rb-hint">এখনো কোনো উন্নীতকরণ হয়নি।</p>';
                box.querySelectorAll('[data-del-batch]').forEach(b => b.addEventListener('click', e => {
                    e.preventDefault(); e.stopPropagation(); /* বাটনে চাপলে বিস্তারিত যেন না খোলে */
                    rbDoDeleteBatch(b.dataset.delBatch, all[b.dataset.delBatch]);
                }));
                box.querySelectorAll('[data-undo-uid]').forEach(b => b.addEventListener('click', () => rbDoUndo(b.dataset.undoBatch, b.dataset.undoUid)));
            } catch (e) { box.textContent = 'লোড হয়নি: ' + e.message; }
        }
        /* তালিকা থেকে শুধু উন্নীতকরণের রেকর্ড মোছা — শিক্ষার্থী/ফি/ইতিহাসে হাত দেওয়া হয় না */
        async function rbDoDeleteBatch(batchId, batch){
            const active = Object.values((batch && batch.items) || {}).filter(x => !x.undone).length;
            const ok = await rbConfirm({title: 'রেকর্ড ডিলিট করবেন?', danger: true, okText: 'হ্যাঁ, ডিলিট করুন',
                html: `<p>তালিকা থেকে এই উন্নীতকরণ রেকর্ডটি মুছে যাবে। শিক্ষার্থীরা এখন যে অবস্থায় আছে সেখানেই থাকবে, তাদের ফি ও ইতিহাস মুছবে না।</p>
                    ${active ? `<p class="rb-warn">⚠️ ডিলিট করলে এই ${resultBn(active)} জনকে আর Undo করা যাবে না।</p>` : ''}`});
            if (!ok) return;
            try {
                if (navigator.onLine === false) throw Error('ডিলিট করতে ইন্টারনেট লাগবে।');
                await rbUpdate({[`${RB_HIST}/batches/${batchId}`]: null});
                rbMsg('রেকর্ডটি ডিলিট হয়েছে।', true, 'promotionMsg');
            } catch (e) { rbMsg(e.message, false, 'promotionMsg'); }
            await loadPromotionBatches();
        }
        async function rbDoUndo(batchId, uid){
            const item = await resultGet(`${RB_HIST}/batches/${batchId}/items/${uid}`);
            if (!item) return;
            const ok = await rbConfirm({title: 'Undo নিশ্চিত করুন', danger: true, okText: 'হ্যাঁ, ফিরিয়ে আনুন',
                html: `<p><b>${resultEsc(item.name)}</b>-কে ${item.toCode ? resultEsc(RB_CLASS_LABEL[item.toCode]) + '-এর রোল ' + resultEsc(resultBn(item.toRoll)) + ' থেকে' : 'সমাপনী অবস্থা থেকে'} <b>${resultEsc(RB_CLASS_LABEL[item.fromCode])}-এর রোল ${resultEsc(resultBn(item.fromRoll))}</b>-এ ফিরিয়ে আনা হবে।</p><p class="rb-hint">পুরোনো শ্রেণির তথ্য ও ফি হিসাব যেমন ছিল তেমন ফিরবে। নতুন শ্রেণিতে করা কোনো পরিবর্তন (থাকলে) বাতিল হবে। নতুন শ্রেণিতে ফি এন্ট্রি থাকলে Undo আটকে যাবে।</p>`});
            if (!ok) return;
            try { await rbPrepareClassChange(); await rbUndoItem(batchId, uid); await rbRefreshApp(); rbMsg(item.name + '-কে আগের শ্রেণিতে ফিরিয়ে আনা হয়েছে।', true, 'promotionMsg'); }
            catch (e) { rbMsg(e.message, false, 'promotionMsg'); }
            await loadPromotionBatches(); await loadPromotionList();
        }

        /* ---------- Student history viewer + safe migration tools ---------- */
        let rbHistCache = {};
        async function loadHistoryList(){
            const box = rbEl('historyList'); if (!box) return;
            box.textContent = 'লোড হচ্ছে...';
            try {
                rbHistCache = await resultGet(RB_HIST + '/students') || {};
                rbRenderHistoryList();
            } catch (e) { box.textContent = 'লোড হয়নি: ' + e.message; }
        }
        function rbRenderHistoryList(){
            const box = rbEl('historyList'); if (!box) return;
            const q = ((rbEl('historySearch') || {}).value || '').trim().toLowerCase();
            const list = Object.values(rbHistCache).filter(s => s && s.profile).filter(s => !q || String(s.profile.name).toLowerCase().includes(q) || String(s.profile.uid).toLowerCase().includes(q));
            box.innerHTML = list.length ? `<div class="rb-table-wrap"><table class="rb-table"><thead><tr><th>নাম</th><th>বর্তমান অবস্থা</th><th>শ্রেণি-ইতিহাস</th><th>কাজ</th></tr></thead><tbody>${list.map(s => {
                const enr = Object.values(s.enrollments || {}), cur = s.current || {};
                const curTxt = cur.status === 'graduated' ? 'সমাপনী (Graduated)' : cur.classCode ? resultEsc(RB_CLASS_LABEL[cur.classCode]) + ', রোল ' + resultEsc(resultBn(cur.roll)) : '—';
                return `<tr><td data-label="নাম" class="rb-name">${resultEsc(s.profile.name)}</td><td data-label="অবস্থা">${curTxt}</td><td data-label="ইতিহাস">${resultBn(enr.length)} টি শ্রেণি-রেকর্ড</td><td data-label="কাজ"><button type="button" class="btn btn-sm btn-ghost" data-hist-uid="${resultEsc(s.profile.uid)}">বিস্তারিত দেখুন</button></td></tr>`;
            }).join('')}</tbody></table></div>` : '<p class="rb-hint">এখনো কোনো শিক্ষার্থীর শ্রেণি-ইতিহাস তৈরি হয়নি। প্রথম উন্নীতকরণের পর এখানে দেখা যাবে।</p>';
            box.querySelectorAll('[data-hist-uid]').forEach(b => b.addEventListener('click', () => rbShowStudentHistory(b.dataset.histUid)));
        }
        async function rbShowStudentHistory(uid){
            const s = rbHistCache[uid]; if (!s) return;
            const enr = Object.values(s.enrollments || {}).sort((a, b) => (a.leftAt || a.startedAt || 0) - (b.leftAt || b.startedAt || 0));
            const [drafts, pubs] = [await resultGet('examResultDrafts') || {}, await resultGet('publicResults') || {}];
            const results = Object.values({...drafts, ...pubs}).filter(r => r && (r.studentUid === uid));
            const statusTxt = {current: 'বর্তমান', promoted: 'উন্নীত হয়েছে', graduated: 'সমাপনী', reverted: 'Undo হয়েছে'};
            const html = enr.map(e => {
                const snap = rbParse(e.studentSnapshotRaw) || {}, fees = rbParse(e.feeSnapshotRaw);
                const rs = results.concat(Object.values(drafts).concat(Object.values(pubs)).filter(r => r && !r.studentUid && r.classCode === e.classCode && String(r.roll) === String(e.roll) && r.studentName === e.studentName))
                    .filter((r, i, arr) => r.classCode === e.classCode && String(r.roll) === String(e.roll) && arr.findIndex(x => x.exam === r.exam && x.year === r.year && x.classCode === r.classCode && String(x.roll) === String(r.roll)) === i);
                return `<div class="rb-hist-card"><h4>${resultEsc(e.className)} — রোল ${resultEsc(resultBn(e.roll))} <span class="rb-badge ${e.status === 'current' ? 'rb-pub' : 'rb-draft'}">${resultEsc(statusTxt[e.status] || e.status)}</span></h4>
                  <p>ভর্তির তারিখ: ${resultEsc(resultBn(snap.admissionDate || e.admissionDate || '—'))} • মাসিক ফি: ${rbTaka(snap.monthlyFee)} টাকা${e.leftAt ? ' • ছেড়েছে: ' + resultEsc(rbDate(e.leftAt)) : ''}${e.toRoll ? ' • পরের শ্রেণিতে রোল: ' + resultEsc(resultBn(e.toRoll)) : ''}</p>
                  ${e.annualResult ? `<p>বার্ষিক ফলাফল (${resultEsc(resultBn(e.annualResult.year))}): ${resultEsc(resultBn(e.annualResult.total))}/${resultEsc(resultBn(e.annualResult.fullMarks))}, গ্রেড ${resultEsc(e.annualResult.grade)}, স্ট্যাটাস ${resultEsc(rbStatusLabel(e.annualResult.finalStatus))}</p>` : ''}
                  ${rs.length ? `<p>সংরক্ষিত পরীক্ষার ফলাফল: ${rs.map(r => resultEsc(r.exam) + ' ' + resultEsc(resultBn(r.year)) + ' (' + resultEsc(resultBn(r.total)) + '/' + resultEsc(resultBn(r.fullMarks)) + ')').join('، ')}</p>` : ''}
                  ${Array.isArray(fees) ? `<p>ফি হিসাব: ${resultBn(fees.length)} টি এন্ট্রি, মোট পরিশোধ ${rbTaka(e.feeSummary && e.feeSummary.totalPaid)} টাকা</p>
                    ${fees.length ? `<div class="rb-table-wrap"><table class="rb-table rb-mini"><thead><tr><th>মাস</th><th>বছর</th><th>টাকা</th><th>তারিখ</th></tr></thead><tbody>${fees.map(f => `<tr><td data-label="মাস">${resultEsc(f.month)}</td><td data-label="বছর">${resultEsc(resultBn(f.year))}</td><td data-label="টাকা">${rbTaka(f.amount)}</td><td data-label="তারিখ">${resultEsc(resultBn(f.date))}</td></tr>`).join('')}</tbody></table></div>` : ''}` : '<p>ফি রেকর্ড নেই।</p>'}</div>`;
            }).join('');
            rbInfoModal(s.profile.name + ' — শ্রেণি ইতিহাস', html || '<p>কোনো রেকর্ড নেই।</p>');
        }
        async function rbRunAudit(){
            const box = rbEl('historyAudit'); box.textContent = 'পরীক্ষা চলছে...';
            try {
                const all = await rbListCurrentStudents(), noUid = all.filter(x => !x.student.studentUid), dups = await rbFindDuplicateCurrent(), pairs = await rbFindLegacyPairs();
                box.innerHTML = `<ul class="rb-audit">
                    <li>মোট বর্তমান শিক্ষার্থী: <b>${resultBn(all.length)}</b></li>
                    <li>স্থায়ী ID নেই: <b class="${noUid.length ? 'rb-error' : ''}">${resultBn(noUid.length)}</b> ${noUid.length ? '<button type="button" class="btn btn-sm btn-primary" id="rbAssignUidBtn">ID যুক্ত করুন (নিরাপদ)</button>' : '✅'}</li>
                    <li>একসঙ্গে একাধিক শ্রেণিতে Current (একই ID): <b class="${dups.length ? 'rb-error' : ''}">${resultBn(dups.length)}</b> ${dups.length ? '— ' + dups.map(d => resultEsc(d.items[0].student.name)).join('، ') : '✅'}</li>
                    <li>পুরোনো "পরের শ্রেণিতে যুক্ত" পদ্ধতিতে তৈরি জোড়া: <b class="${pairs.length ? 'rb-error' : ''}">${resultBn(pairs.length)}</b></li></ul>
                    ${pairs.length ? `<p class="rb-hint">নিচের শিক্ষার্থীরা ভুলবশত দুই শ্রেণিতেই আছে (আপনার পুরোনো উন্নীতকরণের রেকর্ড থেকে নিশ্চিত)। "পুরোনো শ্রেণি আর্কাইভ করুন" চাপলে পুরোনো শ্রেণির রেকর্ড ও ফি ইতিহাসে সংরক্ষিত হয়ে শুধু নতুন শ্রেণিতে Current থাকবে।</p>
                    <div class="rb-table-wrap"><table class="rb-table"><thead><tr><th>নাম</th><th>পুরোনো শ্রেণি</th><th>নতুন শ্রেণি</th><th>রোল</th><th>কাজ</th></tr></thead><tbody>${pairs.map((p, i) => `<tr><td data-label="নাম" class="rb-name">${resultEsc(p.name)}</td><td data-label="পুরোনো">${resultEsc(RB_CLASS_LABEL[p.fromCode])}</td><td data-label="নতুন">${resultEsc(RB_CLASS_LABEL[p.toCode])}</td><td data-label="রোল">${resultEsc(resultBn(p.roll))}</td><td data-label="কাজ"><button type="button" class="btn btn-sm btn-alert" data-legacy="${i}">পুরোনো শ্রেণি আর্কাইভ করুন</button></td></tr>`).join('')}</tbody></table></div>` : ''}`;
                const ab = rbEl('rbAssignUidBtn');
                if (ab) ab.addEventListener('click', async () => {
                    if (!await rbConfirm({title: 'স্থায়ী ID যুক্ত করবেন?', html: `${resultBn(noUid.length)} জন শিক্ষার্থীর রেকর্ডে শুধু নতুন ফিল্ড (<code>studentUid</code>) যোগ হবে। বাকি কোনো তথ্য বদলাবে না।`, okText: 'হ্যাঁ, যুক্ত করুন'})) return;
                    ab.disabled = true; try { const n = await rbAssignMissingUids(); await rbRefreshApp(); rbMsg(resultBn(n) + ' জনের ID যুক্ত হয়েছে।', true, 'historyMsg'); } catch (e) { rbMsg(e.message, false, 'historyMsg'); }
                    rbRunAudit();
                });
                box.querySelectorAll('[data-legacy]').forEach(b => b.addEventListener('click', async () => {
                    const p = pairs[Number(b.dataset.legacy)];
                    if (!await rbConfirm({title: 'পুরোনো শ্রেণি আর্কাইভ?', danger: true, okText: 'হ্যাঁ, আর্কাইভ করুন', html: `<b>${resultEsc(p.name)}</b>: ${resultEsc(RB_CLASS_LABEL[p.fromCode])}-এর রোল ${resultEsc(resultBn(p.roll))} রেকর্ড ও ফি হিসাব ইতিহাসে সংরক্ষিত হবে এবং ওই শ্রেণির বর্তমান তালিকা থেকে সরবে। ${resultEsc(RB_CLASS_LABEL[p.toCode])}-এর রেকর্ড অপরিবর্তিত থাকবে।`})) return;
                    b.disabled = true; try { await rbArchiveLegacyOld(p); await rbRefreshApp(); rbMsg(p.name + ': আর্কাইভ সম্পন্ন।', true, 'historyMsg'); } catch (e) { rbMsg(e.message, false, 'historyMsg'); }
                    rbRunAudit(); loadHistoryList();
                }));
            } catch (e) { box.textContent = 'পরীক্ষা ব্যর্থ: ' + e.message; }
        }

        /* ---------- wiring ---------- */
        document.querySelectorAll('.rb-tab').forEach(b => b.addEventListener('click', () => {
            /* শিক্ষার্থীর ইতিহাস এখন আলাদা পেইজে (student-history.html) */
            if (b.dataset.rbTab === 'history') { window.location.href = 'student-history.html'; return; }
            rbShowTab(b.dataset.rbTab);
        }));
        rbEl('resultClass')?.addEventListener('change', async () => { resetResultEditor(); await buildResultMarkInputs(); await loadResultStudents(); await loadAdminSavedResults(); });
        /* তালিকা পেইজের ছোট ক্লাস বাটন — ক্লিক করলেই ওই ক্লাসের ফলাফল ওপেন */
        function rbSyncClassBar(){
            const cur = rbEl('resultClass')?.value || '';
            document.querySelectorAll('#rbClassBar [data-rb-class]').forEach(b => b.classList.toggle('active', b.dataset.rbClass === cur));
        }
        document.querySelectorAll('#rbClassBar [data-rb-class]').forEach(b => b.addEventListener('click', () => {
            const sel = rbEl('resultClass'); if (!sel) return;
            if (sel.value === b.dataset.rbClass) { rbSyncClassBar(); loadAdminSavedResults(); return; }
            sel.value = b.dataset.rbClass;
            sel.dispatchEvent(new Event('change', {bubbles: true}));
        }));
        rbEl('resultClass')?.addEventListener('change', rbSyncClassBar);
        rbSyncClassBar();
        rbEl('downloadResultPdfBtn')?.addEventListener('click', downloadResultPdf);
        ['resultYear', 'resultExam'].forEach(id => rbEl(id)?.addEventListener('change', () => { resetResultEditor(); loadResultStudents(); loadAdminSavedResults(); }));
        rbEl('saveResultBtn')?.addEventListener('click', function(){ this.disabled = true; this.textContent = 'সংরক্ষণ হচ্ছে...'; saveExamResultToFirebase(); });
        rbEl('publishResultsBtn')?.addEventListener('click', function(){ this.disabled = true; this.textContent = this.dataset.action === 'unpublish' ? 'বন্ধ হচ্ছে...' : 'প্রকাশ হচ্ছে...'; publishAllExamResults(); });
        rbEl('promotionClass')?.addEventListener('change', loadPromotionList);
        rbEl('promotionYear')?.addEventListener('change', loadPromotionList);
        rbEl('promoteStudentsBtn')?.addEventListener('click', promoteSelectedStudents);
        rbEl('historySearch')?.addEventListener('input', rbRenderHistoryList);
        rbEl('historyAuditBtn')?.addEventListener('click', rbRunAudit);
        document.querySelector('.tab-btn[data-tab="results"]')?.addEventListener('click', () => { rbShowTab(document.querySelector('.rb-tab.active')?.dataset.rbTab || 'entry'); });
        rbEl('resultYear').value = new Date().getFullYear();
        rbEl('promotionYear').value = new Date().getFullYear();
        /* ===================== RB-UI-END ===================== */

    
        /* =========================================================
           ONLINE PAYMENT REGISTER — অনলাইন পেমেন্ট খাতা (নতুন)
           নিয়ম (বদলানো যাবে না):
           ১. অনুমোদন করলেই মূল বেতন খাতায় কিছু লেখা হয় না।
           ২. মূল খাতায় টাকা জমা অ্যাডমিন নিজে পুরোনো নিয়মে করেন।
           ৩. তারপর এখানে “মূল খাতায় জমা সম্পূর্ণ” করা হয়।
           ৪. অনুমোদন/সম্পূর্ণ — দুটোই runTransaction দিয়ে হয়,
              যাতে একই আবেদন দুবার অনুমোদন/সম্পূর্ণ না হয়।
           ৫. SMS ব্যর্থ হলেও অনুমোদন/সম্পূর্ণ রেকর্ড বদলায় না;
              SMS-এর অবস্থা আলাদা সংরক্ষণ করা হয়, আবার পাঠানো যায়।
        ========================================================= */
        const OP_PATH = 'onlinePayments';
        const OP_SETTINGS_PATH = 'onlinePaymentSettings';
        let opListCache = [];
        let opFilter = 'pending';
        let opBusy = false;
        let opSettingsBound = false;

        function opAdminIdentity() {
            try {
                var u = window.firebaseAuth && window.firebaseAuth.currentUser;
                return (u && (u.email || u.uid)) || 'admin';
            } catch (e) { return 'admin'; }
        }
        function opToEnDigits(s) {
            return String(s || '').replace(/[০-৯]/g, function (d) { return String('০১২৩৪৫৬৭৮৯'.indexOf(d)); });
        }
        function opFmtDate(ts) {
            var d = new Date(Number(ts) || 0);
            if (isNaN(d.getTime())) return '-';
            try { return d.toLocaleString('bn-BD', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); }
            catch (e) { return d.toLocaleString(); }
        }
        function opStatusLabel(status) {
            if (status === 'pending') return 'যাচাই বাকি';
            if (status === 'approved') return 'যাচাই সম্পন্ন, মূল খাতায় জমা বাকি';
            if (status === 'completed') return 'মূল খাতায় জমা সম্পূর্ণ';
            if (status === 'rejected') return 'বাতিল';
            return String(status || '-');
        }
        function buildOnlineApprovedSmsMessage(req) {
            return MADRASA_NAME + '\nশিক্ষার্থী: ' + req.studentName + '\nপিতা: ' + req.fatherName + '\nশ্রেণি: ' + req.className + ' (রোল ' + toBn(req.roll) + ')\nআপনার পাঠানো টাকার তথ্য সঠিক পাওয়া গেছে। কিছুক্ষণের মধ্যে মাদ্রাসার মূল বেতন খাতায় আপনার সন্তানের বেতন জমা সম্পন্ন করে SMS পাঠানো হবে।\nপরিমাণ: ' + fmtAmountPlain(req.amount) + ' টাকা\nবিস্তারিত জানতেঃ https://mubarakhosen285-afk.github.io/All-Hamra-Noorani-Madrasa/';
        }
        function buildOnlineCompletedSmsMessage(req, remainingDue) {
            return MADRASA_NAME + '\nশিক্ষার্থী: ' + req.studentName + '\nপিতা: ' + req.fatherName + '\nআপনার সন্তানের বেতন খাতায় ' + fmtAmountPlain(req.amount) + ' টাকা জমা হয়েছে। বর্তমানে বকেয়া রয়েছে ' + fmtAmountPlain(remainingDue) + ' টাকা।\nবিস্তারিত জানতেঃ https://mubarakhosen285-afk.github.io/All-Hamra-Noorani-Madrasa/';
        }
        async function opLoadSettings() {
            try {
                var db = await resultDb();
                var f = window.firebaseFns;
                var snap = await f.get(f.ref(db, OP_SETTINGS_PATH));
                return snap.exists() ? (snap.val() || {}) : {};
            } catch (e) { console.warn('Online payment settings load failed:', e); return {}; }
        }
        async function opSaveSettings() {
            var msgEl = document.getElementById('opSettingsMsg');
            var num = opToEnDigits(document.getElementById('opBkashNumber').value || '').replace(/[^0-9]/g, '');
            var enabled = !!document.getElementById('opEnabled').checked;
            if (!/^01[3-9][0-9]{8}$/.test(num)) { showMsg(msgEl, 'সঠিক বিকাশ নম্বর লিখুন (১১ সংখ্যা, যেমন 01XXXXXXXXX)।', false); return; }
            try {
                var db = await resultDb();
                var f = window.firebaseFns;
                await f.set(f.ref(db, OP_SETTINGS_PATH), { bkashNumber: num, enabled: enabled, updatedAt: Date.now(), updatedBy: opAdminIdentity() });
                showMsg(msgEl, 'সেটিংস সংরক্ষণ হয়েছে।', true);
            } catch (e) { showMsg(msgEl, 'সংরক্ষণ করা যায়নি: ' + (e.message || 'ত্রুটি'), false); }
        }
        async function opLoadRequests() {
            var listEl = document.getElementById('opList');
            try {
                var db = await resultDb();
                var f = window.firebaseFns;
                var snap = await f.get(f.ref(db, OP_PATH));
                var val = snap.exists() ? (snap.val() || {}) : {};
                opListCache = Object.keys(val).map(function (k) { var r = val[k] || {}; r.id = k; return r; })
                    .sort(function (a, b) { return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0); });
            } catch (e) {
                console.error('Online payments load failed:', e);
                if (listEl) listEl.innerHTML = '<div class="loading">খাতা লোড করা যায়নি। লগইন করে আবার চেষ্টা করুন।</div>';
                return;
            }
            opRenderRequests();
        }
        function opRenderRequests() {
            var listEl = document.getElementById('opList');
            if (!listEl) return;
            var counts = { all: opListCache.length, pending: 0, approved: 0, completed: 0, rejected: 0 };
            opListCache.forEach(function (r) { if (counts[r.status] !== undefined) counts[r.status]++; });
            ['all', 'pending', 'approved', 'completed', 'rejected'].forEach(function (k) {
                var el = document.getElementById('opCount' + k.charAt(0).toUpperCase() + k.slice(1));
                if (el) el.textContent = toBn(counts[k]);
            });
            var items = opFilter === 'all' ? opListCache : opListCache.filter(function (r) { return r.status === opFilter; });
            if (!items.length) {
                listEl.innerHTML = '<div class="loading">এই তালিকায় কোনো আবেদন নেই।</div>';
                return;
            }
            listEl.innerHTML = items.map(function (r) {
                var safeId = escapeHtml(JSON.stringify(String(r.id ?? '')));
                var sms1 = r.sms1Status ? ('১ম SMS: ' + (r.sms1Status === 'sent' ? 'পাঠানো হয়েছে' : r.sms1Status === 'failed' ? 'পাঠানো যায়নি' : 'বাকি')) : '';
                var sms2 = r.sms2Status ? ('২য় SMS: ' + (r.sms2Status === 'sent' ? 'পাঠানো হয়েছে' : r.sms2Status === 'failed' ? 'পাঠানো যায়নি' : 'বাকি')) : '';
                var hist = [];
                if (r.approvedAt) hist.push('অনুমোদন: ' + opFmtDate(r.approvedAt) + (r.approvedBy ? ' (' + escapeHtml(r.approvedBy) + ')' : ''));
                if (r.completedAt) hist.push('সম্পূর্ণ: ' + opFmtDate(r.completedAt) + (r.completedBy ? ' (' + escapeHtml(r.completedBy) + ')' : ''));
                if (r.rejectedAt) hist.push('বাতিল: ' + opFmtDate(r.rejectedAt) + (r.rejectedReason ? ' — কারণ: ' + r.rejectedReason : ''));
                var actions = '';
                if (r.status === 'pending') {
                    actions += '<button type="button" class="btn btn-primary btn-sm" onclick="opApprove(' + safeId + ')" ' + (opBusy ? 'disabled' : '') + '>অনুমোদন করুন</button> ';
                    actions += '<button type="button" class="btn btn-alert btn-sm" onclick="opReject(' + safeId + ')" ' + (opBusy ? 'disabled' : '') + '>বাতিল করুন</button> ';
                }
                if (r.status === 'approved') {
                    actions += '<button type="button" class="btn btn-ghost btn-sm" disabled>মূল খাতায় জমা বাকি</button> ';
                    actions += '<button type="button" class="btn btn-primary btn-sm" style="background:var(--green,#1B5E42);border-color:var(--green,#1B5E42)" onclick="opComplete(' + safeId + ')" ' + (opBusy ? 'disabled' : '') + '>মূল খাতায় জমা সম্পূর্ণ</button> ';
                    if (r.sms1Status === 'failed') actions += '<button type="button" class="btn btn-ghost btn-sm" onclick="opResendSms(' + safeId + ',1)">১ম SMS আবার পাঠান</button> ';
                }
                if (r.status === 'completed') {
                    actions += '<button type="button" class="btn btn-ghost btn-sm" disabled>মূল খাতায় জমা বাকি</button> ';
                    actions += '<button type="button" class="btn btn-primary btn-sm" style="background:var(--green,#1B5E42);border-color:var(--green,#1B5E42)" disabled>✓ মূল খাতায় জমা সম্পূর্ণ</button> ';
                    if (r.sms2Status === 'failed') actions += '<button type="button" class="btn btn-ghost btn-sm" onclick="opResendSms(' + safeId + ',2)">২য় SMS আবার পাঠান</button> ';
                }
                actions += '<button type="button" class="btn btn-ghost btn-sm" onclick="opOpenLedger(' + safeId + ')">মূল খাতা দেখুন</button>';
                actions += ' <button type="button" class="btn btn-ghost btn-sm" style="color:#b3261e;border-color:#d33" onclick="opDeleteRequest(' + safeId + ')" ' + (opBusy ? 'disabled' : '') + '>🗑 মুছুন</button>';
                return '<div class="card" style="margin:12px 0">'
                    + '<div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap"><b>' + escapeHtml(r.studentName) + '</b><span>' + escapeHtml(opStatusLabel(r.status)) + '</span></div>'
                    + '<p class="sub">পিতা: ' + escapeHtml(r.fatherName) + ' • ' + escapeHtml(r.className) + ' • রোল ' + escapeHtml(r.roll) + '</p>'
                    + '<p>পরিমাণ: <b>' + fmtTaka(r.amount) + '</b> • বিকাশ নম্বরের শেষ ২ সংখ্যা: <b>••' + escapeHtml(r.bkashLast2) + '</b></p>'
                    + '<p class="sub">আবেদনের তারিখ: ' + opFmtDate(r.createdAt) + (typeof r.dueAtSubmit === 'number' ? ' • আবেদনের সময় বকেয়া ছিল: ' + fmtTaka(r.dueAtSubmit) : '') + '</p>'
                    + (r.status === 'completed' && typeof r.remainingDueAfterDeposit === 'number' ? '<p class="sub">জমা: ' + fmtTaka(r.depositedAmount) + ' • জমার পর বকেয়া: ' + fmtTaka(r.remainingDueAfterDeposit) + '</p>' : '')
                    + (hist.length ? '<p class="sub">' + hist.map(escapeHtml).join('<br>') + '</p>' : '')
                    + ((sms1 || sms2) ? '<p class="sub">' + escapeHtml([sms1, sms2].filter(Boolean).join(' • ')) + '</p>' : '')
                    + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">' + actions + '</div>'
                    + '</div>';
            }).join('');
        }
        /* BUG FIX (2026-12-06): runTransaction-এর callback প্রথমে
           স্থানীয় ক্যাশ থেকে null পেতে পারে, যদিও সার্ভারে আবেদন
           আছে। আগের কোডে null পেলেই undefined ফিরিয়ে transaction
           বাতিল করা হতো — তাই অনুমোদন সবসময় “ইতিমধ্যে পরিবর্তন
           করা হয়েছে” দেখাত। এখন প্রথমে সার্ভার থেকে তাজা তথ্য
           get() করে নেওয়া হয়, আর callback-এ null এলে সেই তাজা
           তথ্যকেই ভিত্তি ধরা হয়। */
        async function opTransactStatus(id, fromStatus, toStatus, extra) {
            var db = await resultDb();
            var f = window.firebaseFns;
            var freshSnap;
            try {
                freshSnap = await f.get(f.ref(db, OP_PATH + '/' + id));
            } catch (e) {
                console.error('opTransactStatus: fresh read failed:', e);
                throw e;
            }
            if (!freshSnap.exists()) return { ok: false, reason: 'not-found' };
            var fresh = freshSnap.val() || {};
            if (fresh.status !== fromStatus) return { ok: false, reason: 'already-changed', currentStatus: fresh.status };
            var res;
            try {
                res = await f.runTransaction(f.ref(db, OP_PATH + '/' + id), function (txCur) {
                    var base = txCur || fresh;
                    if (!base || base.status !== fromStatus) return undefined;
                    var next = {};
                    Object.keys(base).forEach(function (k) { next[k] = base[k]; });
                    next.status = toStatus;
                    Object.keys(extra || {}).forEach(function (k) { next[k] = extra[k]; });
                    return next;
                });
            } catch (e) {
                console.error('opTransactStatus: transaction failed:', e);
                throw e;
            }
            if (res && res.committed) return { ok: true };
            /* Transaction commit হয়নি — সার্ভারে এখন কী অবস্থা, দেখে নিন */
            try {
                var afterSnap = await f.get(f.ref(db, OP_PATH + '/' + id));
                var after = afterSnap.exists() ? (afterSnap.val() || {}) : null;
                if (after && after.status === toStatus) return { ok: true };
                if (after && after.status !== fromStatus) return { ok: false, reason: 'already-changed', currentStatus: after.status };
            } catch (e) { console.warn('opTransactStatus: after-check failed:', e); }
            return { ok: false, reason: 'not-committed' };
        }
        function opTransactErrorText(e) {
            var msg = (e && (e.code || e.message)) || '';
            if (/permission/i.test(String(msg))) return 'অনুমতি পাওয়া যায়নি। নতুন Rules কি Firebase Console-এ Publish করা হয়েছে? আর এই অ্যাডমিন অ্যাকাউন্ট দিয়েই কি লগইন করা হয়েছে?';
            if (/validate|validation/i.test(String(msg))) return 'Firebase Rules-এর যাচাইয়ে আটকে গেছে। Rules ফাইলটি আবার Publish করুন।';
            return 'ত্রুটি: ' + String(msg || 'অজানা ত্রুটি');
        }
        async function opUpdateSmsStatus(id, which, res) {
            try {
                var db = await resultDb();
                var f = window.firebaseFns;
                var patch = {};
                patch['sms' + which + 'Status'] = res.success ? 'sent' : 'failed';
                patch['sms' + which + 'At'] = Date.now();
                patch['sms' + which + 'Error'] = res.success ? '' : String(res.error || 'SMS পাঠানো যায়নি').slice(0, 500);
                await f.update(f.ref(db, OP_PATH + '/' + id), patch);
            } catch (e) { console.warn('SMS status update failed:', e); }
        }
        async function opComputeRemainingDue(student) {
            var fees = await getFees(student.roll, student.className);
            var now = new Date();
            var y = now.getFullYear();
            var mi = now.getMonth();
            var start = dueStartPoint(student, fees, y, mi);
            if (!start) return 0;
            var total = 0;
            var monthlyFee = Number(student.monthlyFee) || 0;
            for (var yy = start.year; yy <= y; yy++) {
                var from = (yy === start.year) ? start.month : 0;
                var to = (yy === y) ? mi : 11;
                for (var mm = from; mm <= to; mm++) {
                    var due = monthlyFee - monthPaidFor(fees, mm, yy);
                    if (due > 0) total += due;
                }
            }
            return total;
        }
        window.opApprove = async function (id) {
            var req = opListCache.find(function (r) { return r.id === id; });
            if (!req || req.status !== 'pending' || opBusy) return;
            if (!confirm('এই আবেদনটি অনুমোদন করবেন?\n\nশিক্ষার্থী: ' + req.studentName + '\nপরিমাণ: ' + fmtTaka(req.amount) + '\n\nমনে রাখবেন: অনুমোদন করলেই মূল বেতন খাতায় টাকা জমা হবে না।')) return;
            opBusy = true;
            var msgEl = document.getElementById('opMsg');
            try {
                var tr = await opTransactStatus(id, 'pending', 'approved', { approvedAt: Date.now(), approvedBy: opAdminIdentity(), sms1Status: 'pending' });
                if (!tr.ok) {
                    if (tr.reason === 'not-found') showMsg(msgEl, 'আবেদনটি Firebase-এ পাওয়া যায়নি। Rules Publish হয়েছে কি না দেখুন, তারপর রিফ্রেশ করুন।', false);
                    else if (tr.reason === 'already-changed') showMsg(msgEl, 'আবেদনটি ইতিমধ্যে পরিবর্তন করা হয়েছে (এখন অবস্থা: ' + opStatusLabel(tr.currentStatus) + ')। তালিকা রিফ্রেশ করুন।', false);
                    else showMsg(msgEl, 'অনুমোদন করা যায়নি — transaction হয়নি। ব্রাউজারে F12 চেপে Console-এর লাল লেখাটা দেখুন, অথবা পেজ রিফ্রেশ করে আবার চেষ্টা করুন।', false);
                    await opLoadRequests(); return;
                }
                var smsRes = { success: false, error: 'মোবাইল নম্বর পাওয়া যায়নি।' };
                try {
                    var student = await getStudent(req.roll, req.className);
                    if (student && student.mobile) smsRes = await sendSms(student.mobile, buildOnlineApprovedSmsMessage(req));
                } catch (e) { smsRes = { success: false, error: (e && e.message) || 'SMS ত্রুটি' }; }
                await opUpdateSmsStatus(id, 1, smsRes);
                showMsg(msgEl, smsRes.success ? 'অনুমোদন হয়েছে। প্রথম SMS পাঠানো হয়েছে।' : 'অনুমোদন হয়েছে, কিন্তু প্রথম SMS পাঠানো যায়নি: ' + smsRes.error + ' — “১ম SMS আবার পাঠান” বাটনে ক্লিক করে আবার পাঠাতে পারবেন।', smsRes.success);
                await opLoadRequests();
            } catch (e) { console.error('opApprove failed:', e); showMsg(msgEl, opTransactErrorText(e), false); }
            finally { opBusy = false; opRenderRequests(); }
        };
window.opDeleteRequest = async function (id) {
            var req = opListCache.find(function (r) { return r.id === id; });
            if (!req || opBusy) return;
            var warn = 'এই আবেদনটি স্থায়ীভাবে মুছে ফেলবেন?\n\nশিক্ষার্থী: ' + req.studentName + '\nপরিমাণ: ' + fmtTaka(req.amount) + '\nঅবস্থা: ' + opStatusLabel(req.status) + '\n\nমূল বেতন খাতার জমা মুছবে না — শুধু অনলাইন আবেদনের রেকর্ড মুছবে।';
            if (req.status === 'pending' || req.status === 'approved') warn += '\n\nএই আবেদনটি এখনো চলমান — মুছে ফেললে অভিভাবক আর এর স্ট্যাটাস দেখতে পাবেন না।';
            if (!confirm(warn)) return;
            opBusy = true;
            var msgEl = document.getElementById('opMsg');
            try {
                /* বাগ ঠিক: আগে এখানে f ও db define করা হয়নি — "f is not defined" হতো */
                var db = await resultDb();
                var f = window.firebaseFns;
                await f.remove(f.ref(db, OP_PATH + '/' + id));
                showMsg(msgEl, 'আবেদনটি মুছে ফেলা হয়েছে।', true);
                await opLoadRequests();
            } catch (e) { console.error('opDeleteRequest failed:', e); showMsg(msgEl, opTransactErrorText(e), false); }
            finally { opBusy = false; opRenderRequests(); }
        };
        window.opReject = async function (id) {
            var req = opListCache.find(function (r) { return r.id === id; });
            if (!req || req.status !== 'pending' || opBusy) return;
            var reason = prompt('এই আবেদনটি বাতিল করবেন?\n\nশিক্ষার্থী: ' + req.studentName + '\nপরিমাণ: ' + fmtTaka(req.amount) + '\n\nবাতিলের কারণ লিখুন (অভিভাবক পেমেন্ট ইতিহাসে দেখতে পাবেন):', 'তথ্য মেলেনি');
            if (reason === null) return;
            reason = String(reason).trim().slice(0, 200);
            if (!reason) { alert('বাতিলের কারণ লিখুন।'); return; }
            opBusy = true;
            var msgEl = document.getElementById('opMsg');
            try {
                var tr = await opTransactStatus(id, 'pending', 'rejected', { rejectedAt: Date.now(), rejectedBy: opAdminIdentity(), rejectedReason: reason });
                showMsg(msgEl, tr.ok ? 'আবেদনটি বাতিল করা হয়েছে।' : (tr.reason === 'not-found' ? 'আবেদনটি Firebase-এ পাওয়া যায়নি।' : tr.reason === 'already-changed' ? 'আবেদনটি ইতিমধ্যে পরিবর্তন করা হয়েছে। তালিকা রিফ্রেশ করুন।' : 'বাতিল করা যায়নি — transaction হয়নি। পেজ রিফ্রেশ করে আবার চেষ্টা করুন।'), tr.ok);
                await opLoadRequests();
            } catch (e) { console.error('opReject failed:', e); showMsg(msgEl, opTransactErrorText(e), false); }
            finally { opBusy = false; opRenderRequests(); }
        };
        window.opComplete = async function (id) {
            var req = opListCache.find(function (r) { return r.id === id; });
            if (!req || req.status !== 'approved' || opBusy) return;
            var student = null;
            var remainingDue = 0;
            try { student = await getStudent(req.roll, req.className); if (student) remainingDue = await opComputeRemainingDue(student); } catch (e) { console.warn('Remaining due compute failed:', e); }
            var expectedDue = Math.max(0, (Number(req.dueAtSubmit) || 0) - (Number(req.amount) || 0));
            var warnText = '';
            if (student && remainingDue !== expectedDue) { warnText = '\n\n⚠ সতর্কতা: আবেদনের সময় বকেয়া ছিল ' + fmtTaka(req.dueAtSubmit) + ', পরিমাণ ' + fmtTaka(req.amount) + ' — আশা করা বকেয়া ' + fmtTaka(expectedDue) + ', কিন্তু মূল খাতায় এখন বকেয়া ' + fmtTaka(remainingDue) + '। কোন মাসে জমা দিয়েছেন, দেখে নিন।'; }
            if (!confirm('আপনি কি নিশ্চিত যে এই পেমেন্টের টাকা শিক্ষার্থীর মূল বেতন খাতায় জমা দিয়েছেন?\n\nশিক্ষার্থী: ' + req.studentName + '\nপরিমাণ: ' + fmtTaka(req.amount) + warnText + '\n\nমূল খাতায় জমা না দিয়ে থাকলে এখনই সম্পূর্ণ করবেন না।')) return;
            opBusy = true;
            var msgEl = document.getElementById('opMsg');
            try {
                var tr = await opTransactStatus(id, 'approved', 'completed', { completedAt: Date.now(), completedBy: opAdminIdentity(), depositedAmount: Number(req.amount) || 0, remainingDueAfterDeposit: remainingDue, sms2Status: 'pending' });
                if (!tr.ok) {
                    if (tr.reason === 'not-found') showMsg(msgEl, 'আবেদনটি Firebase-এ পাওয়া যায়নি।', false);
                    else if (tr.reason === 'already-changed') showMsg(msgEl, 'আবেদনটি ইতিমধ্যে পরিবর্তন করা হয়েছে। তালিকা রিফ্রেশ করুন।', false);
                    else showMsg(msgEl, 'সম্পূর্ণ করা যায়নি — transaction হয়নি। পেজ রিফ্রেশ করে আবার চেষ্টা করুন।', false);
                    await opLoadRequests(); return;
                }
                var smsRes = { success: false, error: 'মোবাইল নম্বর পাওয়া যায়নি।' };
                try {
                    if (student && student.mobile) smsRes = await sendSms(student.mobile, buildOnlineCompletedSmsMessage(req, remainingDue));
                } catch (e) { smsRes = { success: false, error: (e && e.message) || 'SMS ত্রুটি' }; }
                await opUpdateSmsStatus(id, 2, smsRes);
                showMsg(msgEl, smsRes.success ? 'মূল খাতায় জমা সম্পূর্ণ হয়েছে। দ্বিতীয় SMS পাঠানো হয়েছে।' : 'মূল খাতায় জমা সম্পূর্ণ হয়েছে, কিন্তু দ্বিতীয় SMS পাঠানো যায়নি: ' + smsRes.error + ' — “২য় SMS আবার পাঠান” বাটনে ক্লিক করে আবার পাঠাতে পারবেন।', smsRes.success);
                await opLoadRequests();
            } catch (e) { console.error('opComplete failed:', e); showMsg(msgEl, opTransactErrorText(e), false); }
            finally { opBusy = false; opRenderRequests(); }
        };
        window.opResendSms = async function (id, which) {
            var req = opListCache.find(function (r) { return r.id === id; });
            if (!req || opBusy) return;
            opBusy = true;
            var msgEl = document.getElementById('opMsg');
            try {
                var student = await getStudent(req.roll, req.className);
                if (!student || !student.mobile) { showMsg(msgEl, 'মোবাইল নম্বর পাওয়া যায়নি।', false); return; }
                var msg = which === 2 ? buildOnlineCompletedSmsMessage(req, Number(req.remainingDueAfterDeposit) || 0) : buildOnlineApprovedSmsMessage(req);
                var res = await sendSms(student.mobile, msg);
                await opUpdateSmsStatus(id, which, res);
                showMsg(msgEl, res.success ? 'SMS আবার পাঠানো হয়েছে।' : 'SMS পাঠানো যায়নি: ' + res.error, res.success);
                await opLoadRequests();
            } catch (e) { showMsg(msgEl, 'SMS পাঠানো যায়নি: ' + (e.message || 'ত্রুটি'), false); }
            finally { opBusy = false; opRenderRequests(); }
        };
        window.opOpenLedger = function (id) {
            var req = opListCache.find(function (r) { return r.id === id; });
            if (!req) return;
            if (window.openClassLedgerPage) window.openClassLedgerPage(req.className);
        };
        async function initOnlinePayments() {
            if (!opSettingsBound) {
                opSettingsBound = true;
                var saveBtn = document.getElementById('opSaveSettingsBtn');
                if (saveBtn) saveBtn.addEventListener('click', opSaveSettings);
                var refreshBtn = document.getElementById('opRefreshBtn');
                if (refreshBtn) refreshBtn.addEventListener('click', function () { opLoadRequests(); });
                document.querySelectorAll('[data-op-filter]').forEach(function (b) {
                    b.addEventListener('click', function () { opFilter = b.getAttribute('data-op-filter'); opRenderRequests(); });
                });
            }
            var settings = await opLoadSettings();
            var numEl = document.getElementById('opBkashNumber');
            var enEl = document.getElementById('opEnabled');
            if (numEl) numEl.value = settings.bkashNumber || '';
            if (enEl) enEl.checked = settings.enabled === true;
            await opLoadRequests();
        }


        /* =========================================================
           ভর্তি আবেদন (পাবলিক সাইটের অনলাইন ফরম থেকে)
           - আবেদন জমা থাকে admissionApplications/<id>-এ (ছবি admissionPhotos/<id>-এ)।
           - "ভর্তি করুন" চাপলে তথ্য বর্তমান ভর্তি ফরমে ভরে দেওয়া হয়;
             অ্যাডমিন রোল/বেতন/তারিখ দেখে আগের নিয়মেই সংরক্ষণ করেন।
           - সফলভাবে ভর্তি হলে আবেদনটি "admitted" মার্ক হয়।
           - এখানে মূল শিক্ষার্থী ডেটায় (madrasaData) কিছুই সরাসরি লেখা হয় না।
        ========================================================= */
        const ADMAPP_PATH = 'admissionApplications';
        const ADMAPP_PHOTO_PATH = 'admissionPhotos';
        const ADMAPP_SITE_PATH = 'publicSite/admission';
        let admAppCache = [];
        let admAppFilter = 'pending';
        let admAppSearch = '';
        let admAppBusy = false;
        let admAppBound = false;
        let admAppSite = {};
        const admAppPhotoCache = {};
        window.currentApplicationId = '';

        function admAppStatusLabel(st) {
            if (st === 'pending') return 'নতুন (ভর্তি বাকি)';
            if (st === 'admitted') return 'ভর্তি হয়েছে';
            if (st === 'rejected') return 'বাতিল';
            return String(st || '-');
        }
        function admAppRef(id) { return String(id || '').slice(-6).toUpperCase(); }

        async function admAppLoad(quiet) {
            const listEl = document.getElementById('admAppList');
            try {
                const db = await resultDb();
                const f = window.firebaseFns;
                const snap = await f.get(f.ref(db, ADMAPP_PATH));
                const val = snap.exists() ? (snap.val() || {}) : {};
                admAppCache = Object.keys(val).map(function (k) { const r = val[k] || {}; r.id = k; return r; })
                    .sort(function (a, b) { return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0); });
            } catch (e) {
                if (!quiet) {
                    console.error('Admission applications load failed:', e);
                    if (listEl) listEl.innerHTML = '<div class="loading">আবেদন লোড করা যায়নি। লগইন আছে কি না ও Firebase Rules Publish হয়েছে কি না দেখুন, তারপর রিফ্রেশ করুন।</div>';
                }
                return false;
            }
            admAppUpdateBadge();
            if (!quiet) admAppRender();
            return true;
        }

        function admAppUpdateBadge() {
            const n = admAppCache.filter(function (r) { return r.status === 'pending'; }).length;
            const b = document.getElementById('admAppBadge');
            if (b) { b.textContent = n ? toBn(n) : ''; b.style.display = n ? 'inline-block' : 'none'; }
        }

        function admAppRender() {
            const listEl = document.getElementById('admAppList');
            if (!listEl) return;
            const counts = { all: admAppCache.length, pending: 0, admitted: 0, rejected: 0 };
            admAppCache.forEach(function (r) { if (counts[r.status] !== undefined) counts[r.status]++; });
            ['all', 'pending', 'admitted', 'rejected'].forEach(function (k) {
                const el = document.getElementById('admAppCount' + k.charAt(0).toUpperCase() + k.slice(1));
                if (el) el.textContent = toBn(counts[k]);
            });
            document.querySelectorAll('[data-admapp-filter]').forEach(function (b) {
                b.style.outline = b.getAttribute('data-admapp-filter') === admAppFilter ? '2px solid var(--gold,#c9a227)' : '';
            });
            /* একই নাম+মোবাইলে একাধিক আবেদন থাকলে চিহ্নিত করা */
            const sigCount = {};
            admAppCache.forEach(function (r) {
                if (r.status === 'rejected') return;
                const sig = String(r.name || '').trim() + '|' + String(r.mobile || '');
                sigCount[sig] = (sigCount[sig] || 0) + 1;
            });
            const q = admAppSearch.trim().toLowerCase();
            const items = admAppCache.filter(function (r) {
                if (admAppFilter !== 'all' && r.status !== admAppFilter) return false;
                if (!q) return true;
                return [r.name, r.father, r.guardian, r.mobile, r.village, r.className, admAppRef(r.id)].join(' ').toLowerCase().indexOf(q) !== -1;
            });
            if (!items.length) { listEl.innerHTML = '<div class="loading">এই তালিকায় কোনো আবেদন নেই।</div>'; return; }
            listEl.innerHTML = items.map(function (r) {
                const id = escapeHtml(r.id);
                const jsId = escapeHtml(JSON.stringify(String(r.id ?? '')));
                const sig = String(r.name || '').trim() + '|' + String(r.mobile || '');
                const dup = r.status !== 'rejected' && sigCount[sig] > 1;
                let actions = '';
                if (r.status === 'pending') {
                    actions += '<button type="button" class="btn btn-primary btn-sm" onclick="admAppAdmit(' + jsId + ')" ' + (admAppBusy ? 'disabled' : '') + '>✅ ভর্তি করুন</button> ';
                    actions += '<button type="button" class="btn btn-alert btn-sm" onclick="admAppReject(' + jsId + ')" ' + (admAppBusy ? 'disabled' : '') + '>বাতিল করুন</button> ';
                }
                if (r.status === 'rejected') {
                    actions += '<button type="button" class="btn btn-ghost btn-sm" onclick="admAppRestore(' + jsId + ')" ' + (admAppBusy ? 'disabled' : '') + '>↩ আবার নতুন করুন</button> ';
                }
                actions += '<button type="button" class="btn btn-ghost btn-sm" style="color:#b3261e;border-color:#d33" onclick="admAppDelete(' + jsId + ')" ' + (admAppBusy ? 'disabled' : '') + '>🗑 মুছুন</button>';
                const hist = [];
                if (r.status === 'admitted') hist.push('ভর্তি: ' + opFmtDate(r.admittedAt) + (r.admittedRoll ? ' — রোল ' + toBn(r.admittedRoll) : '') + (r.admittedClass ? ' (' + r.admittedClass + ')' : ''));
                if (r.status === 'rejected') hist.push('বাতিল: ' + opFmtDate(r.rejectedAt) + (r.rejectedReason ? ' — কারণ: ' + r.rejectedReason : ''));
                if (r.editedAt) hist.push('✏️ আবেদনকারী তথ্য সম্পাদনা করেছেন: ' + opFmtDate(r.editedAt));
                const photoBox = r.hasPhoto
                    ? '<div id="admAppPh_' + id + '" style="width:64px;height:64px;border-radius:10px;border:1px solid #ccc;display:flex;align-items:center;justify-content:center;cursor:pointer;font-size:12px;text-align:center;flex:none;overflow:hidden" onclick="admAppShowPhoto(' + jsId + ')">📷<br>ছবি দেখুন</div>'
                    : '<div style="width:64px;height:64px;border-radius:10px;border:1px dashed #ccc;display:flex;align-items:center;justify-content:center;font-size:12px;color:#888;flex:none">ছবি নেই</div>';
                return '<div class="card" style="margin:12px 0">'
                    + '<div style="display:flex;gap:12px;align-items:flex-start">' + photoBox
                    + '<div style="flex:1;min-width:0"><div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap"><b>' + escapeHtml(r.name) + '</b><span>' + escapeHtml(admAppStatusLabel(r.status)) + '</span></div>'
                    + '<p class="sub" style="margin:2px 0">পিতা: ' + escapeHtml(r.father) + ' • ' + escapeHtml(r.className) + ' • আবেদন নম্বর <b>' + escapeHtml(admAppRef(r.id)) + '</b></p>'
                    + '</div></div>'
                    + '<p style="margin:8px 0 2px">ঠিকানা: ' + escapeHtml([r.village, r.upazila, r.district].filter(Boolean).join(', ')) + '</p>'
                    + '<p style="margin:2px 0">অভিভাবক: ' + escapeHtml(r.guardian) + ' • মোবাইল: <b>' + escapeHtml(r.mobile) + '</b></p>'
                    + (r.note ? '<p style="margin:2px 0">📝 ' + escapeHtml(r.note) + '</p>' : '')
                    + '<p class="sub" style="margin:2px 0">আবেদনের সময়: ' + opFmtDate(r.createdAt) + '</p>'
                    + (dup ? '<p style="margin:4px 0;color:#b3261e">⚠ একই নাম ও মোবাইলে একাধিক আবেদন আছে — দুটোই দেখে নিন।</p>' : '')
                    + (hist.length ? '<p class="sub" style="margin:2px 0">' + hist.map(escapeHtml).join('<br>') + '</p>' : '')
                    + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">' + actions + '</div>'
                    + '</div>';
            }).join('');
        }

        async function admAppFetchPhoto(id) {
            if (admAppPhotoCache[id] !== undefined) return admAppPhotoCache[id];
            const db = await resultDb();
            const f = window.firebaseFns;
            const snap = await f.get(f.ref(db, ADMAPP_PHOTO_PATH + '/' + id));
            const v = snap.exists() ? snap.val() : '';
            const ok = (typeof v === 'string' && v.indexOf('data:image/') === 0) ? v : '';
            admAppPhotoCache[id] = ok;
            return ok;
        }
        window.admAppShowPhoto = async function (id) {
            const box = document.getElementById('admAppPh_' + id);
            if (!box) return;
            box.textContent = '…';
            try {
                const p = await admAppFetchPhoto(id);
                if (p) { box.innerHTML = ''; const img = document.createElement('img'); img.src = p; img.alt = 'ছবি'; img.style.cssText = 'width:100%;height:100%;object-fit:cover'; box.appendChild(img); box.onclick = null; }
                else box.textContent = 'ছবি নেই';
            } catch (e) { box.textContent = 'ছবি আনা যায়নি'; }
        };

        async function admAppSuggestRoll(className) {
            try {
                const all = await listStudents();
                let max = 0;
                all.forEach(function (s) {
                    if (s && s.className === className) { const n = parseInt(s.roll, 10); if (Number.isFinite(n) && n > max) max = n; }
                });
                return max + 1;
            } catch (e) { return ''; }
        }
        function admAppFeeFor(className) {
            try {
                const arr = Array.isArray(admAppSite.classFees) ? admAppSite.classFees : Object.values(admAppSite.classFees || {});
                const row = arr.find(function (x) { return x && x.cls === className; });
                if (!row || !row.monthlyFee) return '';
                const en = String(row.monthlyFee).replace(/[০-৯]/g, function (d) { return '০১২৩৪৫৬৭৮৯'.indexOf(d); }).replace(/[^0-9]/g, '');
                return en ? Number(en) : '';
            } catch (e) { return ''; }
        }

        /* "ভর্তি করুন" — তথ্য ভর্তি ফরমে ভরে দেয়; সংরক্ষণ অ্যাডমিন নিজে করেন */
        window.admAppAdmit = async function (id) {
            const r = admAppCache.find(function (x) { return x.id === id; });
            if (!r || r.status !== 'pending' || admAppBusy) return;
            const hasDraft = ['f_name', 'f_father', 'f_roll'].some(function (k) { return document.getElementById(k).value.trim(); }) && !document.getElementById('editingRoll').value;
            if (hasDraft && !confirm('ভর্তি ফরমে আগের লেখা তথ্য আছে। সেটি মুছে এই আবেদনের তথ্য ভরবেন?')) return;
            admAppBusy = true;
            const msgEl = document.getElementById('admAppMsg');
            try {
                let photo = '';
                if (r.hasPhoto) { try { photo = await admAppFetchPhoto(id); } catch (e) { photo = ''; } }
                const roll = await admAppSuggestRoll(r.className);
                clearAdmissionForm();
                document.getElementById('f_name').value = r.name || '';
                document.getElementById('f_father').value = r.father || '';
                document.getElementById('f_class').value = r.className || '';
                document.getElementById('f_village').value = r.village || '';
                document.getElementById('f_upazila').value = r.upazila || '';
                document.getElementById('f_district').value = r.district || '';
                document.getElementById('f_guardian').value = r.guardian || '';
                document.getElementById('f_mobile').value = r.mobile || '';
                document.getElementById('f_roll').value = roll === '' ? '' : String(roll);
                const fee = admAppFeeFor(r.className);
                document.getElementById('f_fee').value = fee === '' ? '' : String(fee);
                window.currentStudentPhoto = photo || '';
                updateStudentPhotoPreview(window.currentStudentPhoto);
                window.currentApplicationId = id;
                document.querySelector('.tab-btn[data-tab="admission"]').click();
                showMsg(document.getElementById('admMsg'),
                    '📨 আবেদন নম্বর ' + admAppRef(id) + '-এর তথ্য ভরা হয়েছে। রোল (প্রস্তাবিত: ' + toBn(roll) + '), মাসিক বেতন ও ভর্তির তারিখ দেখে ঠিক করে "ভর্তি ফরম সংরক্ষণ করুন" চাপুন — তখনই ভর্তি সম্পন্ন হবে ও আবেদনটি "ভর্তি হয়েছে" চিহ্নিত হবে।', true);
                window.scrollTo({ top: 0, behavior: 'smooth' });
            } catch (e) {
                console.error('admAppAdmit failed:', e);
                showMsg(msgEl, 'ফরমে তথ্য ভরা যায়নি: ' + ((e && e.message) || 'ত্রুটি'), false);
            } finally { admAppBusy = false; }
        };

        /* ভর্তি ফরম সফলভাবে সংরক্ষণের পর (অনলাইনে বা অফলাইন Queue Sync-এ) ডাকা হয় */
        async function admAppMarkAdmitted(id, student) {
            if (!id) return;
            try {
                const db = await resultDb();
                const f = window.firebaseFns;
                await f.update(f.ref(db, ADMAPP_PATH + '/' + id), {
                    status: 'admitted', admittedAt: Date.now(), admittedBy: opAdminIdentity(),
                    admittedRoll: String(student.roll || ''), admittedClass: String(student.className || ''),
                    studentUid: String(student.studentUid || '')
                });
                const hit = admAppCache.find(function (x) { return x.id === id; });
                if (hit) { hit.status = 'admitted'; hit.admittedAt = Date.now(); hit.admittedRoll = String(student.roll || ''); hit.admittedClass = String(student.className || ''); }
                admAppUpdateBadge();
                admAppRender();
            } catch (e) {
                console.warn('Application mark-admitted failed:', e);
                showMsg(document.getElementById('admMsg'), 'ভর্তি সংরক্ষণ হয়েছে, কিন্তু আবেদনটি "ভর্তি হয়েছে" চিহ্নিত করা যায়নি — "ভর্তি আবেদন" ট্যাবে গিয়ে রিফ্রেশ করে দেখুন।', false);
            }
        }

        window.admAppReject = async function (id) {
            const r = admAppCache.find(function (x) { return x.id === id; });
            if (!r || r.status !== 'pending' || admAppBusy) return;
            const reason = prompt('বাতিলের কারণ লিখুন (ঐচ্ছিক):\n\nশিক্ষার্থী: ' + r.name, '');
            if (reason === null) return;
            admAppBusy = true;
            const msgEl = document.getElementById('admAppMsg');
            try {
                const db = await resultDb();
                const f = window.firebaseFns;
                await f.update(f.ref(db, ADMAPP_PATH + '/' + id), { status: 'rejected', rejectedAt: Date.now(), rejectedBy: opAdminIdentity(), rejectedReason: String(reason).trim().slice(0, 200) });
                showMsg(msgEl, 'আবেদনটি বাতিল করা হয়েছে।', true);
                await admAppLoad();
            } catch (e) { showMsg(msgEl, opTransactErrorText(e), false); }
            finally { admAppBusy = false; admAppRender(); }
        };

        window.admAppRestore = async function (id) {
            const r = admAppCache.find(function (x) { return x.id === id; });
            if (!r || r.status !== 'rejected' || admAppBusy) return;
            admAppBusy = true;
            const msgEl = document.getElementById('admAppMsg');
            try {
                const db = await resultDb();
                const f = window.firebaseFns;
                await f.update(f.ref(db, ADMAPP_PATH + '/' + id), { status: 'pending', rejectedAt: null, rejectedBy: null, rejectedReason: null, cancelledByApplicant: null });
                showMsg(msgEl, 'আবেদনটি আবার নতুন তালিকায় আনা হয়েছে।', true);
                await admAppLoad();
            } catch (e) { showMsg(msgEl, opTransactErrorText(e), false); }
            finally { admAppBusy = false; admAppRender(); }
        };

        window.admAppDelete = async function (id) {
            const r = admAppCache.find(function (x) { return x.id === id; });
            if (!r || admAppBusy) return;
            let warn = 'এই আবেদনটি স্থায়ীভাবে মুছে ফেলবেন?\n\nশিক্ষার্থী: ' + r.name + '\nঅবস্থা: ' + admAppStatusLabel(r.status) + '\n\nভর্তি হয়ে যাওয়া শিক্ষার্থীর মূল তথ্য মুছবে না — শুধু আবেদনের রেকর্ড (ও ছবির কপি) মুছবে।';
            if (r.status === 'pending') warn += '\n\nএটি এখনো ভর্তি হয়নি — মুছলে আবেদন ফেরত আনা যাবে না।';
            if (!confirm(warn)) return;
            admAppBusy = true;
            const msgEl = document.getElementById('admAppMsg');
            try {
                const db = await resultDb();
                const f = window.firebaseFns;
                await f.remove(f.ref(db, ADMAPP_PATH + '/' + id));
                try { await f.remove(f.ref(db, ADMAPP_PHOTO_PATH + '/' + id)); } catch (e2) {}
                delete admAppPhotoCache[id];
                showMsg(msgEl, 'আবেদনটি মুছে ফেলা হয়েছে।', true);
                await admAppLoad();
            } catch (e) { showMsg(msgEl, opTransactErrorText(e), false); }
            finally { admAppBusy = false; admAppRender(); }
        };

        async function admAppLoadSite() {
            try {
                const db = await resultDb();
                const f = window.firebaseFns;
                const snap = await f.get(f.ref(db, ADMAPP_SITE_PATH));
                admAppSite = snap.exists() ? (snap.val() || {}) : {};
            } catch (e) { admAppSite = admAppSite || {}; }
            const en = document.getElementById('admAppOpen');
            const mm = document.getElementById('admAppMsgText');
            if (en) en.checked = admAppSite.applyOpen === true;
            if (mm) mm.value = admAppSite.applyMsg || '';
        }
        async function admAppSaveSettings() {
            const msgEl = document.getElementById('admAppSettingsMsg');
            try {
                const db = await resultDb();
                const f = window.firebaseFns;
                const open = !!document.getElementById('admAppOpen').checked;
                const text = String(document.getElementById('admAppMsgText').value || '').trim().slice(0, 300);
                await f.update(f.ref(db, ADMAPP_SITE_PATH), { applyOpen: open, applyMsg: text });
                admAppSite.applyOpen = open; admAppSite.applyMsg = text;
                showMsg(msgEl, open ? 'সংরক্ষণ হয়েছে — পাবলিক সাইটে অনলাইন আবেদন এখন চালু।' : 'সংরক্ষণ হয়েছে — পাবলিক সাইটে অনলাইন আবেদন এখন বন্ধ।', true);
            } catch (e) { showMsg(msgEl, opTransactErrorText(e), false); }
        }

        async function initAdmissionApps() {
            if (!admAppBound) {
                admAppBound = true;
                const sv = document.getElementById('admAppSaveSettingsBtn');
                if (sv) sv.addEventListener('click', admAppSaveSettings);
                const rf = document.getElementById('admAppRefreshBtn');
                if (rf) rf.addEventListener('click', function () { admAppLoad(); });
                document.querySelectorAll('[data-admapp-filter]').forEach(function (b) {
                    b.addEventListener('click', function () { admAppFilter = b.getAttribute('data-admapp-filter'); admAppRender(); });
                });
                const se = document.getElementById('admAppSearch');
                if (se) se.addEventListener('input', function () { admAppSearch = se.value || ''; admAppRender(); });
            }
            await admAppLoadSite();
            await admAppLoad();
        }

        /* নতুন আবেদনের সংখ্যা ট্যাবে দেখানো (লগইন থাকলে; না থাকলে চুপচাপ বাদ) */
        (function admAppBadgeWatcher() {
            const tick = function () { if (!document.hidden && admAppSearch === '') admAppLoad(true).catch(function () {}); };
            try { window.firebaseReady.then(function () { setTimeout(tick, 4000); }); } catch (e) {}
            document.addEventListener('visibilitychange', function () { if (!document.hidden) setTimeout(tick, 1500); });
        })();