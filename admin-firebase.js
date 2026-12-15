import {
            initializeApp
        }
        from
        "https://www.gstatic.com/firebasejs/12.17.1/firebase-app.js";

        import {
            getAuth,
            setPersistence,
            browserLocalPersistence,
            signInWithEmailAndPassword,
            onAuthStateChanged,
            signOut
        }
        from
        "https://www.gstatic.com/firebasejs/12.17.1/firebase-auth.js";


        import {
            getDatabase,
            ref,
            get,
            set,
            remove,
            update,
            runTransaction,
            onValue
        }
        from
        "https://www.gstatic.com/firebasejs/12.17.1/firebase-database.js";


        const firebaseConfig = {

            apiKey:
                "AIzaSyCIoSIq3Ci9wODl_OMk5XDMrAK7mVLQvzs",

            authDomain:
                "madrasa-admission-system.firebaseapp.com",

            databaseURL:
                "https://madrasa-admission-system-default-rtdb.firebaseio.com",

            projectId:
                "madrasa-admission-system",

            storageBucket:
                "madrasa-admission-system.firebasestorage.app",

            messagingSenderId:
                "722552487890",

            appId:
                "1:722552487890:web:7a8f6d8deb5da44c11520b"

        };


        try {

            const app = initializeApp(firebaseConfig);

            const db = getDatabase(app);
            const auth = getAuth(app);
            window.firebaseAuth = auth;

            // Set persistent login before observing auth state or accepting a login.
            try {
                await setPersistence(auth, browserLocalPersistence);
            } catch (persistenceError) {
                console.warn('Could not set login persistence:', persistenceError);
            }

            const loginForm = document.getElementById('admin-login-form');
            const loginButton = document.getElementById('admin-login-submit');
            const loginError = document.getElementById('login-error');

            function showLoginError(message) {
                if (!loginError) return;
                loginError.textContent = message;
                loginError.style.display = 'block';
            }

            if (loginForm) {
                loginForm.addEventListener('submit', async (event) => {
                    event.preventDefault();
                    if (loginButton) {
                        loginButton.disabled = true;
                        loginButton.textContent = 'লগইন হচ্ছে…';
                    }
                    if (loginError) {
                        loginError.textContent = '';
                        loginError.style.display = 'none';
                    }
                    const email = document.getElementById('admin-login-email').value.trim();
                    const password = document.getElementById('admin-login-password').value;
                    try {
                        await signInWithEmailAndPassword(auth, email, password);
                    } catch (error) {
                        console.error('Admin login failed:', error);
                        const code = error && error.code ? error.code : '';
                        let message = 'লগইন করা যায়নি। ইমেইল ও পাসওয়ার্ড পরীক্ষা করুন।';
                        if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
                            message = 'ইমেইল অথবা পাসওয়ার্ড সঠিক নয়।';
                        } else if (code === 'auth/too-many-requests') {
                            message = 'অনেকবার চেষ্টা করা হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।';
                        } else if (code === 'auth/network-request-failed') {
                            message = 'ইন্টারনেট সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।';
                        } else if (code === 'auth/operation-not-allowed') {
                            message = 'Firebase Authentication-এ Email/Password চালু করা হয়নি।';
                        } else if (code === 'auth/invalid-api-key') {
                            message = 'Firebase API key ঠিক নেই। Firebase config পরীক্ষা করুন।';
                        }
                        showLoginError(message);
                    } finally {
                        if (loginButton) {
                            loginButton.disabled = false;
                            loginButton.textContent = 'লগইন করুন';
                        }
                    }
                });
            }

            onAuthStateChanged(auth, async (user) => {
                document.body.classList.remove('auth-checking');
                if (user) {
                    document.body.classList.remove('auth-locked');
                    let logoutButton = document.getElementById('admin-logout-button');
                    if (!logoutButton) {
                        // স্বাভাবিকভাবে বাটনটি index.html-এর ৩-দাগ মেনুতেই থাকে; না থাকলে সেখানেই তৈরি হবে
                        logoutButton = document.createElement('button');
                        logoutButton.id = 'admin-logout-button';
                        logoutButton.type = 'button';
                        logoutButton.className = 'menu-logout-btn';
                        logoutButton.textContent = '🚪 লগআউট';
                        (document.getElementById('adminQuickMenu') || document.body).appendChild(logoutButton);
                    }
                    if (!logoutButton.dataset.bound) {
                        logoutButton.dataset.bound = '1';
                        logoutButton.addEventListener('click', async () => {
                            const ok = confirm('আপনি কি লগআউট করতে চান?');
                            if (!ok) return;
                            try {
                                await signOut(auth);
                            } catch (error) {
                                console.error('Logout failed:', error);
                                alert('লগআউট করা যায়নি। আবার চেষ্টা করুন।');
                            }
                        });
                    }
                    logoutButton.style.display = 'block';
                } else {
                    document.body.classList.add('auth-locked');
                    const logoutButton = document.getElementById('admin-logout-button');
                    if (logoutButton) logoutButton.style.display = 'none';
                }
            });

            window.firebaseApp = app;

            window.firebaseDb = db;

            window.firebaseFns = { ref, get, set, remove, update, runTransaction, onValue };

            // Load the public website visit count into the admin panel.
            async function loadSiteVisitCount() {
                const output = document.getElementById("siteVisitCount");
                if (!output) return;

                try {
                    const snapshot = await get(ref(db, "siteStats/totalVisits"));
                    const total = snapshot.exists() ? Number(snapshot.val()) || 0 : 0;
                    output.textContent = total.toLocaleString("bn-BD");
                } catch (error) {
                    console.error("Visit count load failed:", error);
                    output.textContent = "লোড করা যায়নি";
                    output.title = "Firebase Rules বা সংযোগ পরীক্ষা করুন";
                }
            }

            loadSiteVisitCount();


            // ভিজিটরদের বিস্তারিত তথ্য দেখানোর ব্যবস্থা
            const visitorModal = document.getElementById("visitorModal");
            const visitorList = document.getElementById("visitorList");
            const visitorSearchInput = document.getElementById("visitorSearchInput");
            let visitorRecordsCache = [];

            function visitorText(value, fallback = "-") {
                return value === undefined || value === null || String(value).trim() === "" ? fallback : String(value).trim();
            }

            function formatVisitorDate(record) {
                const raw = record.createdAt || record.date || "";
                if (!raw) return "তারিখ দেওয়া নেই";
                const date = new Date(raw);
                if (Number.isNaN(date.getTime())) return String(raw);
                return date.toLocaleString("bn-BD", {year:"numeric",month:"long",day:"numeric",hour:"numeric",minute:"2-digit"});
            }

            function renderVisitorRecords() {
                if (!visitorList) return;
                const query = (visitorSearchInput?.value || "").trim().toLocaleLowerCase();
                const filtered = visitorRecordsCache.filter(item => {
                    const r = item.data;
                    return [r.visitorName,r.relation,r.relationDetail,r.className,r.studentName,r.studentRoll,r.date,r.createdAt]
                        .map(v => String(v ?? "")).join(" ").toLocaleLowerCase().includes(query);
                });
                visitorList.replaceChildren();
                if (!filtered.length) {
                    const empty = document.createElement("div");
                    empty.className = "visitor-empty";
                    empty.textContent = visitorRecordsCache.length ? "আপনার খোঁজার সঙ্গে মেলে এমন কোনো তথ্য পাওয়া যায়নি।" : "এখনো কোনো ভিজিটর তথ্য পাওয়া যায়নি।";
                    visitorList.appendChild(empty);
                    return;
                }
                filtered.forEach(({key, data}, index) => {
                    const card = document.createElement("article");
                    card.className = "visitor-item";
                    const icon = document.createElement("div");
                    icon.className = "visitor-item-icon";
                    icon.textContent = "👤";
                    const main = document.createElement("div");
                    main.className = "visitor-item-main";
                    const title = document.createElement("div");
                    title.className = "visitor-item-title";
                    const name = document.createElement("span");
                    name.textContent = "অভিভাবক: " + visitorText(data.visitorName, "নাম দেওয়া হয়নি");
                    const serial = document.createElement("span");
                    serial.textContent = "ক্রমিক: " + (index + 1).toLocaleString("bn-BD");
                    title.append(name, serial);
                    const relation = visitorText(data.relation);
                    const detail = relation === "অন্যান্য" && data.relationDetail ? " (" + visitorText(data.relationDetail) + ")" : "";
                    const meta = document.createElement("div");
                    meta.className = "visitor-item-meta";
                    meta.textContent = "সম্পর্ক: " + relation + detail + "  •  শিক্ষার্থী: " + visitorText(data.studentName) + "  •  শ্রেণি: " + visitorText(data.className) + "  •  রোল: " + visitorText(data.studentRoll);
                    const date = document.createElement("div");
                    date.className = "visitor-item-date";
                    date.textContent = "সময়: " + formatVisitorDate(data);
                    const actions = document.createElement("div");
                    actions.className = "visitor-item-actions";
                    const deleteButton = document.createElement("button");
                    deleteButton.type = "button";
                    deleteButton.className = "visitor-delete-btn";
                    deleteButton.textContent = "তথ্য মুছুন";
                    deleteButton.addEventListener("click", async () => {
                        if (!confirm("এই ভিজিটরের তথ্য Firebase থেকে মুছে ফেলতে চান?")) return;
                        deleteButton.disabled = true;
                        deleteButton.textContent = "মুছছে...";
                        try {
                            await remove(ref(db, "visitorEntries/" + key));
                            visitorRecordsCache = visitorRecordsCache.filter(item => item.key !== key);
                            const summary = document.getElementById("visitorModalSummary");
                            if (summary) summary.textContent = "মোট " + visitorRecordsCache.length.toLocaleString("bn-BD") + " জনের ভিজিটর তথ্য পাওয়া গেছে।";
                            renderVisitorRecords();
                        } catch (error) {
                            console.error("Visitor record delete failed:", error);
                            alert("তথ্য মুছতে পারা যায়নি। Firebase Rules পরীক্ষা করুন।");
                            deleteButton.disabled = false;
                            deleteButton.textContent = "তথ্য মুছুন";
                        }
                    });
                    actions.appendChild(deleteButton);
                    main.append(title, meta, date, actions);
                    card.append(icon, main);
                    visitorList.appendChild(card);
                });
            }

            async function loadVisitorRecords() {
                if (!visitorList) return;
                visitorList.innerHTML = '<div class="visitor-empty">ভিজিটর তথ্য লোড হচ্ছে...</div>';
                try {
                    const snapshot = await get(ref(db, "visitorEntries"));
                    visitorRecordsCache = [];
                    if (snapshot.exists()) {
                        visitorRecordsCache = Object.entries(snapshot.val() || {})
                            .map(([key, data]) => ({key, data: data || {}}))
                            .sort((a,b) => {
                                const time = value => {
                                    const n = Number(value);
                                    return Number.isFinite(n) && n > 0 ? n : (new Date(value || 0).getTime() || 0);
                                };
                                return time(b.data.createdAt || b.data.date) - time(a.data.createdAt || a.data.date);
                            });
                    }
                    const summary = document.getElementById("visitorModalSummary");
                    if (summary) summary.textContent = "মোট " + visitorRecordsCache.length.toLocaleString("bn-BD") + " জনের ভিজিটর তথ্য পাওয়া গেছে।";
                    renderVisitorRecords();
                } catch (error) {
                    console.error("Visitor records load failed:", error);
                    visitorList.innerHTML = '<div class="visitor-empty">তথ্য লোড করা যায়নি। Firebase Database Rules অথবা visitorEntries পথের অনুমতি পরীক্ষা করুন।</div>';
                }
            }

            function openVisitorModal() {
                if (!visitorModal) return;
                visitorModal.classList.add("show");
                visitorModal.setAttribute("aria-hidden","false");
                document.body.style.overflow = "hidden";
                if (visitorSearchInput) visitorSearchInput.value = "";
                loadVisitorRecords();
            }
            function closeVisitorModal() {
                if (!visitorModal) return;
                visitorModal.classList.remove("show");
                visitorModal.setAttribute("aria-hidden","true");
                document.body.style.overflow = "";
            }
            const quickMenu = document.getElementById("adminQuickMenu");
            const quickMenuButton = document.getElementById("visitorMoreBtn");
            quickMenuButton?.addEventListener("click", event => {
                event.stopPropagation();
                quickMenu?.classList.toggle("show");
            });
            document.addEventListener("click", event => {
                if (quickMenu && !quickMenu.contains(event.target) && !quickMenuButton?.contains(event.target)) quickMenu.classList.remove("show");
            });
            document.getElementById("openSiteContentBtn")?.addEventListener("click", () => {
                quickMenu?.classList.remove("show");
                window.location.href = "site-content.html";
            });
            document.getElementById("openVisitorRecordsBtn")?.addEventListener("click", () => {
                quickMenu?.classList.remove("show");
                openVisitorModal();
            });
            document.getElementById("visitorRefreshBtn")?.addEventListener("click", loadVisitorRecords);
            visitorSearchInput?.addEventListener("input", renderVisitorRecords);
            visitorModal?.querySelectorAll("[data-visitor-close]").forEach(el => el.addEventListener("click", closeVisitorModal));

            // অভিভাবকদের মতামত Firebase feedbacks path থেকে লোড
            const feedbackAdminModal = document.getElementById("feedbackAdminModal");
            const feedbackAdminList = document.getElementById("feedbackAdminList");
            const feedbackAdminSearch = document.getElementById("feedbackAdminSearch");
            let feedbackRecordsCache = [];
            const feedbackSafeText = (value, fallback = "-") => value === undefined || value === null || String(value).trim() === "" ? fallback : String(value).trim();
            function renderFeedbackRecords() {
                if (!feedbackAdminList) return;
                const q = (feedbackAdminSearch?.value || "").trim().toLocaleLowerCase();
                const rows = feedbackRecordsCache.filter(({data}) => [data.message,data.visitorName,data.relation,data.relationDetail,data.className,data.studentName,data.studentRoll].map(v => String(v ?? "")).join(" ").toLocaleLowerCase().includes(q));
                feedbackAdminList.replaceChildren();
                if (!rows.length) {
                    const empty = document.createElement("div"); empty.className = "visitor-empty";
                    empty.textContent = feedbackRecordsCache.length ? "আপনার খোঁজার সঙ্গে মেলে এমন কোনো মতামত পাওয়া যায়নি।" : "এখনো কোনো মতামত জমা পড়েনি।";
                    feedbackAdminList.appendChild(empty); return;
                }
                rows.forEach(({key,data}) => {
                    const card = document.createElement("article"); card.className = "feedback-admin-item";
                    const message = document.createElement("div"); message.className = "feedback-admin-message"; message.textContent = feedbackSafeText(data.message,"মতামত ফাঁকা");
                    const relation = data.relation === "অন্যান্য" && data.relationDetail ? "অন্যান্য — " + data.relationDetail : feedbackSafeText(data.relation);
                    const meta = document.createElement("div"); meta.className = "feedback-admin-meta";
                    meta.textContent = "অভিভাবক: " + feedbackSafeText(data.visitorName) + " • সম্পর্ক: " + relation + " • শিক্ষার্থী: " + feedbackSafeText(data.studentName) + " • শ্রেণি: " + feedbackSafeText(data.className) + " • রোল: " + feedbackSafeText(data.studentRoll) + " • সময়: " + formatVisitorDate(data);
                    const actions = document.createElement("div"); actions.className = "feedback-admin-actions";
                    const del = document.createElement("button"); del.type = "button"; del.className = "feedback-admin-delete"; del.textContent = "মতামত মুছুন";
                    del.addEventListener("click", async () => {
                        if (!confirm("এই মতামতটি স্থায়ীভাবে মুছে ফেলতে চান?")) return;
                        del.disabled = true; del.textContent = "মুছছে...";
                        try { await remove(ref(db, "feedbacks/" + key)); feedbackRecordsCache = feedbackRecordsCache.filter(x => x.key !== key); updateFeedbackSummary(); renderFeedbackRecords(); }
                        catch (error) { console.error("Feedback delete failed:",error); alert("মতামত মুছতে পারা যায়নি। Firebase Rules পরীক্ষা করুন।"); del.disabled = false; del.textContent = "মতামত মুছুন"; }
                    });
                    actions.appendChild(del); card.append(message,meta,actions); feedbackAdminList.appendChild(card);
                });
            }
            function updateFeedbackSummary() { const el = document.getElementById("feedbackAdminSummary"); if (el) el.textContent = "মোট " + feedbackRecordsCache.length.toLocaleString("bn-BD") + "টি মতামত পাওয়া গেছে।"; }
            async function loadFeedbackRecords() {
                if (!feedbackAdminList) return;
                feedbackAdminList.innerHTML = '<div class="visitor-empty">মতামত লোড হচ্ছে...</div>';
                try {
                    const snapshot = await get(ref(db,"feedbacks"));
                    feedbackRecordsCache = snapshot.exists() ? Object.entries(snapshot.val() || {}).map(([key,data]) => ({key,data:data || {}})).sort((a,b) => Number(b.data.createdAt || 0) - Number(a.data.createdAt || 0)) : [];
                    updateFeedbackSummary(); renderFeedbackRecords();
                } catch (error) { console.error("Feedback load failed:",error); feedbackAdminList.innerHTML = '<div class="visitor-empty">মতামত লোড করা যায়নি। Firebase Rules-এ feedbacks read অনুমতি পরীক্ষা করুন।</div>'; }
            }
            function openFeedbackAdminModal() { if (!feedbackAdminModal) return; feedbackAdminModal.classList.add("show"); feedbackAdminModal.setAttribute("aria-hidden","false"); document.body.style.overflow="hidden"; if (feedbackAdminSearch) feedbackAdminSearch.value=""; loadFeedbackRecords(); }
            function closeFeedbackAdminModal() { if (!feedbackAdminModal) return; feedbackAdminModal.classList.remove("show"); feedbackAdminModal.setAttribute("aria-hidden","true"); document.body.style.overflow=""; }
            document.getElementById("openFeedbackRecordsBtn")?.addEventListener("click", () => { quickMenu?.classList.remove("show"); openFeedbackAdminModal(); });
            document.getElementById("feedbackAdminRefresh")?.addEventListener("click",loadFeedbackRecords);
            feedbackAdminSearch?.addEventListener("input",renderFeedbackRecords);
            feedbackAdminModal?.querySelectorAll("[data-feedback-admin-close]").forEach(el => el.addEventListener("click",closeFeedbackAdminModal));
            document.addEventListener("keydown", event => { if (event.key === "Escape") { closeVisitorModal(); closeFeedbackAdminModal(); quickMenu?.classList.remove("show"); } });

            if (window.__resolveFirebaseReady) {
                window.__resolveFirebaseReady(db);
            }

        } catch (error) {

            console.error('Firebase initialization failed:', error);
            const loginError = document.getElementById('login-error');
            if (loginError) {
                loginError.textContent = 'Firebase সংযোগ করা যায়নি। ইন্টারনেট ও Firebase config পরীক্ষা করুন।';
                loginError.style.display = 'block';
            }

            if (window.__resolveFirebaseReady) {
                window.__resolveFirebaseReady(null);
            }

        }