/* ==========================================================================
   SubTracker — notifications.js
   «Колокольчик» в шапке: напоминания об оплате, конец пробного периода,
   итоги месяца по использованию. Плюс системные уведомления браузера
   и регистрация service worker (PWA).

   Как это работает: уведомления считаются на клиенте из списка подписок
   (SubTracker.buildNotifications). Пока приложение/браузер открыты, всё
   работает. Уведомления при закрытом приложении потребуют сервера (Web Push)
   — это задача на этап стыковки с бэкендом.
   ========================================================================== */
(function () {
    'use strict';

    const ST = window.SubTracker;
    if (!ST) return;

    const { el, api, buildNotifications, parseUsage, DEFAULT_PREFS, CONFIG } = ST;

    const KEY_PREFS = 'subtracker.prefs';
    const KEY_SEEN = 'subtracker.seen';
    const KEY_SENT = 'st_sent';
    const KEY_CHECKIN = 'subtracker.checkinDone';   // месяц (YYYY-MM), за который уже ответили на опрос
    const REFRESH_MS = 5 * 60 * 1000;

    // ---- безопасная работа с localStorage ---------------------------------
    function readJSON(key, fallback) {
        try {
            const raw = window.localStorage.getItem(key);
            return raw ? JSON.parse(raw) : fallback;
        } catch (_) { return fallback; }
    }

    function writeJSON(key, value) {
        try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* приватный режим */ }
    }

    function getPrefs() {
        return Object.assign({}, DEFAULT_PREFS, readJSON(KEY_PREFS, {}));
    }

    function setPrefs(patch) {
        const next = Object.assign(getPrefs(), patch);
        writeJSON(KEY_PREFS, next);
        refresh();
        return next;
    }

    function getSeen() { return new Set(readJSON(KEY_SEEN, [])); }

    function markSeen(ids) {
        const seen = getSeen();
        ids.forEach((id) => seen.add(id));
        // храним не больше 200 последних, чтобы список не рос бесконечно
        writeJSON(KEY_SEEN, [...seen].slice(-200));
    }

    // ---- системные уведомления -------------------------------------------
    function systemSupported() {
        return typeof Notification !== 'undefined';
    }

    async function requestSystemPermission() {
        if (!systemSupported()) return 'unsupported';
        if (Notification.permission === 'granted') return 'granted';
        if (Notification.permission === 'denied') return 'denied';
        try { return await Notification.requestPermission(); } catch (_) { return 'denied'; }
    }

    async function showSystem(n) {
        const options = { body: n.text, tag: n.id, icon: '/static/icons/icon-192.png', data: { url: n.url || '/subscriptions' } };
        try {
            if ('serviceWorker' in navigator) {
                const reg = await navigator.serviceWorker.getRegistration();
                if (reg && reg.showNotification) { await reg.showNotification(n.title, options); return; }
            }
            new Notification(n.title, options);
        } catch (_) { /* не критично */ }
    }

    function pushSystem(unread) {
        if (!getPrefs().system || !systemSupported() || Notification.permission !== 'granted') return;
        const sent = new Set(readJSON(KEY_SENT, []));
        unread.filter((n) => !sent.has(n.id)).forEach((n) => {
            showSystem(n);
            sent.add(n.id);
        });
        writeJSON(KEY_SENT, [...sent].slice(-200));
    }

    // ---- колокольчик ------------------------------------------------------
    const bellBtn = document.getElementById('bellBtn');
    const bellBadge = document.getElementById('bellBadge');
    const bellList = document.getElementById('bellList');
    const bellRead = document.getElementById('bellReadBtn');

    let current = [];
    let subsCache = [];

    function icon(n) {
        return { digest: '📊', trial: '🎁', checkin: '📝' }[n.type] || '💳';
    }

    function renderBell() {
        if (!bellList) return;
        const seen = getSeen();
        const unread = current.filter((n) => n.fresh && !seen.has(n.id));

        bellBadge.textContent = String(unread.length);
        bellBadge.classList.toggle('d-none', unread.length === 0);
        bellBtn.setAttribute('aria-label', unread.length ? `Уведомления: ${unread.length} новых` : 'Уведомления');
        bellRead.disabled = unread.length === 0;

        bellList.replaceChildren();
        if (!current.length) {
            bellList.append(el('div', { class: 'p-3 text-muted small', id: 'bellEmpty' },
                'Пока нет уведомлений. Ближайшие оплаты и итоги месяца появятся здесь.'));
            return;
        }
        current.forEach((n) => {
            const isNew = n.fresh && !seen.has(n.id);
            bellList.append(el('div', {
                class: `notif-item notif-${n.level}${isNew ? ' notif-new' : ''}`,
                dataset: { id: n.id, type: n.type }
            },
                el('div', { class: 'notif-icon', 'aria-hidden': 'true' }, icon(n)),
                el('div', null,
                    el('div', { class: 'notif-title' }, n.title),
                    el('div', { class: 'notif-text' }, n.text),
                    n.type === 'checkin'
                        ? el('button', { type: 'button', class: 'btn btn-sm btn-primary mt-2', dataset: { action: 'checkin' } }, 'Ввести числа')
                        : null)));
        });
    }

    async function refresh() {
        if (!bellBtn) return;
        try {
            const list = await api.list();
            subsCache = list;
            current = buildNotifications(list, Object.assign(getPrefs(), { checkinDone: readJSON(KEY_CHECKIN, '') }), new Date());
        } catch (_) {
            current = [];
        }
        renderBell();
        const seen = getSeen();
        pushSystem(current.filter((n) => n.fresh && !seen.has(n.id)));
    }

    // ---- окно ввода числа использований -----------------------------------
    const checkinEl = document.getElementById('checkinModal');
    const checkinList = document.getElementById('checkinList');
    const checkinAlert = document.getElementById('checkinAlert');
    const checkinSave = document.getElementById('checkinSaveBtn');
    const checkinIntro = document.getElementById('checkinIntro');
    let checkinModal = null;
    let checkinMode = 'manual';   // 'monthly' — ответ на опрос, 'manual' — ручной ввод

    function currentYM() {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    }

    async function openCheckin(opts) {
        if (!checkinEl) return;
        opts = opts || {};
        checkinMode = opts.monthly ? 'monthly' : 'manual';
        let list = subsCache;
        try { list = await api.list(); subsCache = list; } catch (_) { /* берём то, что есть */ }
        const rows = list.map((x) => ST.enrich(x)).filter((s) => !s.trial);

        checkinAlert.className = 'alert d-none';
        checkinList.replaceChildren();
        checkinIntro.textContent = checkinMode === 'monthly'
            ? 'Месяц заканчивается. Укажите, сколько раз вы пользовались каждым сервисом. Пустое поле — оставить как есть.'
            : 'Введите число использований за этот месяц вместо нажатий на «Использовал». Пустое поле — оставить как есть.';
        if (!rows.length) {
            checkinList.append(el('p', { class: 'text-muted mb-0' }, 'Нет подписок с оплатой — пока нечего отмечать.'));
        }
        rows.forEach((s) => {
            checkinList.append(el('div', { class: 'row g-2 align-items-center mb-2', dataset: { id: s.id } },
                el('label', { class: 'col-7 col-form-label', for: `checkin-${s.id}` },
                    el('span', { class: 'fw-semibold' }, s.name),
                    el('span', { class: 'small text-muted d-block' }, `сейчас записано: ${s.usageCount}`)),
                el('div', { class: 'col-5' },
                    el('input', {
                        type: 'number', class: 'form-control checkin-input', id: `checkin-${s.id}`,
                        min: 0, max: CONFIG.maxUsageInput, step: 1, inputmode: 'numeric',
                        placeholder: String(s.usageCount), dataset: { id: s.id, current: s.usageCount }
                    }))));
        });
        checkinSave.disabled = !rows.length;
        checkinModal = checkinModal || bootstrap.Modal.getOrCreateInstance(checkinEl);
        checkinModal.show();
        if (opts.focusId) {
            const f = document.getElementById(`checkin-${opts.focusId}`);
            if (f) checkinEl.addEventListener('shown.bs.modal', () => f.focus(), { once: true });
        }
    }

    if (checkinEl) {
        document.getElementById('checkinForm').addEventListener('submit', async function (e) {
            e.preventDefault();
            checkinAlert.className = 'alert d-none';
            const changes = {};
            let bad = null;
            checkinList.querySelectorAll('.checkin-input').forEach((inp) => {
                inp.classList.remove('is-invalid');
                if (inp.value.trim() === '') return;
                const n = parseUsage(inp.value);
                if (n === null) { inp.classList.add('is-invalid'); bad = bad || inp; return; }
                if (n !== Number(inp.dataset.current)) changes[inp.dataset.id] = n;
            });
            if (bad) {
                checkinAlert.textContent = `Введите целое число от 0 до ${CONFIG.maxUsageInput}.`;
                checkinAlert.className = 'alert alert-danger';
                bad.focus();
                return;
            }
            checkinSave.disabled = true;
            try {
                if (Object.keys(changes).length) await api.setUsageMany(changes);
                if (checkinMode === 'monthly') {
                    writeJSON(KEY_CHECKIN, currentYM());
                    markSeen([`checkin:${currentYM()}`]);
                }
                checkinModal.hide();
                refresh();
            } catch (err) {
                checkinAlert.textContent = err.message || 'Не удалось сохранить.';
                checkinAlert.className = 'alert alert-danger';
            } finally {
                checkinSave.disabled = false;
            }
        });
    }

    if (bellBtn) {
        bellList.addEventListener('click', function (e) {
            if (!e.target.closest('[data-action="checkin"]')) return;
            const dd = bootstrap.Dropdown.getInstance(bellBtn);
            if (dd) dd.hide();
            openCheckin({ monthly: true });
        });
        // переход по системному уведомлению: /subscriptions?checkin=1
        if (/[?&]checkin=1\b/.test(window.location.search)) {
            try { window.history.replaceState(null, '', window.location.pathname); } catch (_) { /* не критично */ }
            window.addEventListener('load', () => openCheckin({ monthly: true }));
        }
        bellRead.addEventListener('click', function () {
            markSeen(current.filter((n) => n.fresh).map((n) => n.id));
            renderBell();
        });
        window.addEventListener('subtracker:changed', refresh);
        window.addEventListener('subtracker:prefs', refresh);
        window.setInterval(refresh, REFRESH_MS);
        document.addEventListener('DOMContentLoaded', refresh);
        if (document.readyState !== 'loading') refresh();
    }

    // ---- service worker (PWA) --------------------------------------------
    if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
        window.addEventListener('load', function () {
            navigator.serviceWorker.register('/sw.js').catch(function (err) {
                console.warn('[SubTracker] service worker не зарегистрирован:', err);
            });
        });
    }

    ST.notifications = { openCheckin, getPrefs, setPrefs, requestSystemPermission, systemSupported, refresh };
})();
