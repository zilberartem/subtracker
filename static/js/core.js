/* ==========================================================================
   SubTracker — core.js
   Общий код фронтенда: настройки, даты и периоды оплаты, форматирование,
   адаптер API, клиент API (с демо-режимом, если сервер недоступен),
   расчёт статистики и генератор уведомлений.

   ВАЖНО ДЛЯ СТЫКОВКИ С БЭКЕНДОМ:
   всё, что зависит от API (адреса и названия полей), собрано в трёх местах:
     1) CONFIG.endpoints  — адреса запросов
     2) normalize()       — как читаем подписку из ответа сервера
     3) toPayload()       — как отправляем подписку на сервер
   Если Кирилл назовёт поля иначе — правится только здесь.
   Подробнее в файле API_CONTRACT.md.
   ========================================================================== */
(function (global) {
    'use strict';

    // ---------------------------------------------------------------------
    // 1. Настройки
    // ---------------------------------------------------------------------
    const CONFIG = {
        endpoints: {
            subscriptions: '/api/subscriptions',                 // GET (список), POST (создать)
            subscription: (id) => `/api/subscriptions/${id}`,    // PUT (изменить), DELETE (удалить)
            usage: (id) => `/api/subscriptions/${id}/usage`,     // POST — «отметить использование»
            me: '/api/me',                                       // GET — профиль
            changePassword: '/api/change-password',              // POST — смена пароля
            logout: '/api/logout'                                // POST — выход
        },
        // Если API не отвечает (сеть / 404 / 405 / 501), показываем демо-данные,
        // чтобы можно было разрабатывать и показывать интерфейс без бэкенда.
        // Когда бэкенд будет готов — можно поставить false.
        demoFallback: true,

        // Пороги для оценки использования
        rareUsagePerMonth: 2,   // 1–2 использования в месяц = «редко»

        // Уведомления
        digestFromDay: 25,      // «Итоги месяца» становятся новыми с этого числа
        trialWarnDays: 3,       // про конец пробного периода напоминаем минимум за столько дней
        checkinLastDays: 3,     // опрос «сколько раз пользовались» приходит в последние N дней месяца
        maxUsageInput: 999      // верхняя граница при ручном вводе числа использований
    };

    // Категории: цвет бейджа и цвет на графиках
    const CATEGORIES = {
        'Развлечения': { badge: 'cat-badge cat-fun', color: '#dc3545' },
        'Музыка': { badge: 'cat-badge cat-music', color: '#198754' },
        'Здоровье': { badge: 'cat-badge cat-health', color: '#ffc107' },
        'Учёба': { badge: 'cat-badge cat-study', color: '#0dcaf0' },
        'Другое': { badge: 'cat-badge cat-other', color: '#6c757d' }
    };

    // Периоды оплаты: perMonth — во сколько раз платёж за период меньше/больше месячного
    const MONTH_DAYS = 30.4375;
    const PERIODS = {
        week: { label: 'Неделя', short: 'нед', days: 7, months: 0, perMonth: MONTH_DAYS / 7 },
        month: { label: 'Месяц', short: 'мес', days: MONTH_DAYS, months: 1, perMonth: 1 },
        quarter: { label: '3 месяца', short: '3 мес', days: MONTH_DAYS * 3, months: 3, perMonth: 1 / 3 },
        year: { label: 'Год', short: 'год', days: 365.25, months: 12, perMonth: 1 / 12 }
    };

    // Статусы использования подписки
    const USAGE_STATUS = {
        unused: { text: 'Не используется', badge: 'bg-danger-subtle text-danger-emphasis', color: '#dc3545' },
        rare: { text: 'Редко', badge: 'bg-warning-subtle text-warning-emphasis', color: '#f0ad00' },
        active: { text: 'Активно', badge: 'bg-success-subtle text-success-emphasis', color: '#198754' }
    };

    function categoryInfo(name) {
        return CATEGORIES[name] || CATEGORIES['Другое'];
    }

    // «Свой период» (period = 'custom'): длину в днях задаёт пользователь по календарю (period_days)
    const MAX_CUSTOM_DAYS = 3660;
    function customDays(value) {
        const n = Math.round(Number(value));
        return Number.isFinite(n) && n >= 1 && n <= MAX_CUSTOM_DAYS ? n : null;
    }

    function periodInfo(key, days) {
        if (key === 'custom') {
            const n = customDays(days) || 30;
            return { label: `${n} ${plural(n, ['день', 'дня', 'дней'])}`, short: `${n} дн`, days: n, months: 0, perMonth: MONTH_DAYS / n };
        }
        return PERIODS[key] || PERIODS.month;
    }

    // ---------------------------------------------------------------------
    // 2. Даты
    // ---------------------------------------------------------------------
    function pad(n) { return String(n).padStart(2, '0'); }

    // Дата 'YYYY-MM-DD' понимаем как локальную (без сдвига часового пояса)
    function toDate(value) {
        if (!value) return null;
        if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
        const d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(value);
        return Number.isNaN(d.getTime()) ? null : d;
    }

    function startOfDay(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }

    function toISO(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }

    function todayISO() { return toISO(new Date()); }

    function addDays(d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); }

    // Прибавляет месяцы, не вылезая за конец месяца (31 января + 1 мес = 28/29 февраля)
    function addMonths(d, n) {
        const r = new Date(d.getFullYear(), d.getMonth() + n, 1);
        const last = new Date(r.getFullYear(), r.getMonth() + 1, 0).getDate();
        r.setDate(Math.min(d.getDate(), last));
        return r;
    }

    function formatDate(value) {
        const d = toDate(value);
        return d ? `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}` : '—';
    }

    function formatDayMonth(value) {
        const d = toDate(value);
        return d ? `${pad(d.getDate())}.${pad(d.getMonth() + 1)}` : '—';
    }

    function daysSince(value, now) {
        const d = toDate(value);
        if (!d) return null;
        const a = startOfDay(now || new Date());
        const b = startOfDay(d);
        return Math.round((a - b) / 86400000);
    }

    // Сколько дней до даты (0 — сегодня, отрицательное — уже прошла)
    function daysUntil(value, now) {
        const d = toDate(value);
        if (!d) return null;
        const a = startOfDay(now || new Date());
        return Math.round((startOfDay(d) - a) / 86400000);
    }

    function lastUsedText(value, now) {
        const n = daysSince(value, now);
        if (n === null) return 'ни разу';
        if (n <= 0) return 'сегодня';
        if (n === 1) return 'вчера';
        return `${n} дн. назад`;
    }

    // plural(5, ['раз', 'раза', 'раз']) → 'раз'
    function plural(n, forms) {
        const a = Math.abs(n) % 100;
        const b = a % 10;
        if (a > 10 && a < 20) return forms[2];
        if (b > 1 && b < 5) return forms[1];
        if (b === 1) return forms[0];
        return forms[2];
    }

    // «сегодня», «завтра», «через 3 дня»
    function inDaysText(n) {
        if (n === null || n === undefined) return '';
        if (n <= 0) return 'сегодня';
        if (n === 1) return 'завтра';
        return `через ${n} ${plural(n, ['день', 'дня', 'дней'])}`;
    }

    // ---------------------------------------------------------------------
    // 3. Форматирование и безопасный DOM
    // ---------------------------------------------------------------------
    const moneyFmt = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });

    function money(value) {
        if (value === null || value === undefined || Number.isNaN(Number(value))) return '—';
        return moneyFmt.format(Math.round(Number(value))) + ' ₽';
    }

    // «799 ₽ / мес», «250 ₽ / нед»
    function moneyPerPeriod(cost, period, days) {
        return `${money(cost)} / ${periodInfo(period, days).short}`;
    }

    // Безопасное создание DOM-элементов: текст вставляется как текст (без innerHTML),
    // поэтому данные с сервера не могут внедрить разметку (защита от XSS).
    function el(tag, props, ...children) {
        const node = document.createElement(tag);
        Object.entries(props || {}).forEach(([key, val]) => {
            if (val === null || val === undefined || val === false) return;
            if (key === 'class') node.className = val;
            else if (key === 'dataset') Object.assign(node.dataset, val);
            else node.setAttribute(key, val === true ? '' : val);
        });
        children.flat().forEach((child) => {
            if (child === null || child === undefined || child === false) return;
            node.append(child instanceof Node ? child : document.createTextNode(String(child)));
        });
        return node;
    }

    // ---------------------------------------------------------------------
    // 4. Адаптер API: сервер <-> интерфейс
    // ---------------------------------------------------------------------

    // Как читаем подписку из ответа сервера (несколько вариантов названий полей)
    function normalize(raw) {
        const r = raw || {};
        let period = String(r.period || r.billing_period || 'month');
        const periodDays = customDays(r.period_days);
        if (period === 'custom' && !periodDays) period = 'month';
        return {
            id: r.id,
            name: String(r.name !== undefined && r.name !== null ? r.name : ''),
            category: r.category || 'Другое',
            cost: Number(r.cost !== undefined ? r.cost : (r.price !== undefined ? r.price : r.amount)) || 0,
            period: (PERIODS[period] || period === 'custom') ? period : 'month',
            periodDays: period === 'custom' ? periodDays : null,
            billingDate: r.billing_date || r.date || r.next_payment || null,
            trialEndsAt: r.trial_ends_at || r.trial_until || null,
            usageCount: Number(r.usage_count !== undefined ? r.usage_count : r.uses_this_month) || 0,
            lastUsedAt: r.last_used_at || r.last_used || null,
            startedAt: r.started_at || r.created_at || null
        };
    }

    // Как отправляем подписку на сервер
    function toPayload(sub) {
        return {
            name: sub.name,
            category: sub.category,
            cost: Number(sub.cost),
            period: sub.period || 'month',
            period_days: sub.period === 'custom' ? customDays(sub.periodDays) : null,
            billing_date: sub.billingDate,
            trial_ends_at: sub.trialEndsAt || null
        };
    }

    // ---------------------------------------------------------------------
    // 5. Расчёты по подписке
    // ---------------------------------------------------------------------

    // Идёт ли сейчас бесплатный пробный период
    function isTrial(sub, now) {
        const left = daysUntil(sub.trialEndsAt, now);
        return left !== null && left >= 0;
    }

    // Ближайшая дата списания. Во время пробного периода — день его окончания.
    function nextPaymentDate(sub, now) {
        const today = startOfDay(now || new Date());
        if (isTrial(sub, now)) return toDate(sub.trialEndsAt);

        const anchor = toDate(sub.billingDate);
        if (!anchor) return null;
        const p = periodInfo(sub.period, sub.periodDays);
        const at = (k) => (p.months ? addMonths(anchor, p.months * k) : addDays(anchor, p.days * k));

        let k = 0;
        if (startOfDay(anchor) < today) {
            // быстрый прыжок, затем уточняем шагами
            const diffDays = Math.floor((today - startOfDay(anchor)) / 86400000);
            k = Math.max(0, Math.floor(diffDays / p.days) - 1);
        }
        let d = at(k);
        let guard = 0;
        while (startOfDay(d) < today && guard++ < 5000) { k += 1; d = at(k); }
        return d;
    }

    // Сколько платежей уже было. Пробный период ничего не стоит: платежи считаем с его конца.
    function paymentsCount(sub, now) {
        if (isTrial(sub, now)) return 0;
        const from = sub.trialEndsAt || sub.startedAt;
        const days = daysSince(from, now);
        if (days === null) return null;
        if (days < 0) return 0;
        const p = periodInfo(sub.period, sub.periodDays);
        return Math.floor(days / p.days) + 1;
    }

    // Добавляет к подписке расчётные поля
    function enrich(sub, now) {
        const p = periodInfo(sub.period, sub.periodDays);
        const trial = isTrial(sub, now);
        const regularMonthly = sub.cost * p.perMonth;        // сколько это «в месяц», когда пойдут списания
        const monthlyCost = trial ? 0 : regularMonthly;      // сколько уходит сейчас
        const costPerUse = !trial && sub.usageCount > 0 ? monthlyCost / sub.usageCount : null;
        let status = 'active';
        if (!sub.usageCount) status = 'unused';
        else if (sub.usageCount <= CONFIG.rareUsagePerMonth) status = 'rare';
        const nextPayment = nextPaymentDate(sub, now);
        return Object.assign({}, sub, {
            trial, regularMonthly, monthlyCost, costPerUse, status,
            nextPayment,
            daysToPayment: nextPayment ? daysUntil(nextPayment, now) : null,
            trialDaysLeft: trial ? daysUntil(sub.trialEndsAt, now) : null
        });
    }

    function sum(list, fn) {
        return list.reduce((acc, item) => acc + fn(item), 0);
    }

    function computeStats(rawList, now) {
        const list = rawList.map((s) => enrich(s, now));
        const paying = list.filter((s) => !s.trial);
        const trials = list.filter((s) => s.trial);
        const monthly = sum(paying, (s) => s.monthlyCost);

        const byCategory = {};
        paying.forEach((s) => { byCategory[s.category] = (byCategory[s.category] || 0) + s.monthlyCost; });

        // «Подписочный долг» — сколько потрачено за всё время
        let totalSpent = null;
        list.forEach((s) => {
            const n = paymentsCount(s, now);
            if (n !== null) totalSpent = (totalSpent || 0) + s.cost * n;
        });

        const totalUses = sum(paying, (s) => s.usageCount);
        const unused = paying.filter((s) => s.status === 'unused');
        const payingCandidates = paying.filter((s) => s.status !== 'active');
        const trialCandidates = trials.filter((s) => s.status !== 'active');
        const candidates = payingCandidates.concat(trialCandidates)
            .sort((a, b) => b.regularMonthly - a.regularMonthly);
        const savingsMonth = sum(payingCandidates, (s) => s.monthlyCost);
        const trialSavingsMonth = sum(trialCandidates, (s) => s.regularMonthly);

        // Ближайшие списания (на 30 дней вперёд)
        const upcoming = list
            .filter((s) => s.nextPayment && s.daysToPayment >= 0 && s.daysToPayment <= 30)
            .map((s) => ({ sub: s, date: s.nextPayment, days: s.daysToPayment, amount: s.cost, afterTrial: s.trial }))
            .sort((a, b) => a.date - b.date);

        return {
            list, paying, trials,
            monthly,
            yearly: monthly * 12,
            totalSpent,
            byCategory,
            totalUses,
            avgCostPerUse: totalUses > 0 ? monthly / totalUses : null,
            unused,
            unusedCost: sum(unused, (s) => s.monthlyCost),
            candidates,
            savingsMonth,
            savingsYear: savingsMonth * 12,
            trialSavingsMonth,
            upcoming
        };
    }

    // ---------------------------------------------------------------------
    // 6. Уведомления (чистая функция: из списка подписок получаем список сообщений)
    // ---------------------------------------------------------------------
    const DEFAULT_PREFS = { payments: true, daysBefore: 3, digest: true, checkin: true, system: false };

    function monthLabel(now) {
        return (now || new Date()).toLocaleString('ru-RU', { month: 'long' });
    }

    function digestText(list) {
        const used = list.filter((s) => !s.trial && s.usageCount > 0)
            .sort((a, b) => b.usageCount - a.usageCount);
        const idle = list.filter((s) => !s.trial && s.usageCount === 0);
        const parts = [];
        if (used.length) {
            const shown = used.slice(0, 4).map((s) => `${s.name} — ${s.usageCount} ${plural(s.usageCount, ['раз', 'раза', 'раз'])}`);
            const rest = used.length - shown.length;
            parts.push('Использовали: ' + shown.join(', ') + (rest > 0 ? ` и ещё ${rest}` : '') + '.');
        }
        if (idle.length) {
            parts.push(`Не использовали: ${idle.map((s) => s.name).join(', ')} — ${money(sum(idle, (s) => s.monthlyCost))} в месяц впустую.`);
        }
        if (!used.length && !idle.length) parts.push('Пока нет данных об использовании.');
        return parts.join(' ');
    }

    /**
     * Возвращает массив уведомлений: { id, type, level, title, text, date, fresh }
     *  type:  'payment' | 'trial' | 'digest'
     *  level: 'warning' | 'info'
     *  fresh: считать ли уведомление новым (влияет на счётчик и системные уведомления)
     */
    function buildNotifications(rawList, prefs, now) {
        const p = Object.assign({}, DEFAULT_PREFS, prefs || {});
        const today = startOfDay(now || new Date());
        const list = rawList.map((s) => enrich(s, today));
        const out = [];

        if (p.payments) {
            list.forEach((s) => {
                if (!s.nextPayment || s.daysToPayment === null || s.daysToPayment < 0) return;
                const when = inDaysText(s.daysToPayment);
                const dateStr = formatDate(s.nextPayment);
                if (s.trial) {
                    if (s.daysToPayment > Math.max(p.daysBefore, CONFIG.trialWarnDays)) return;
                    const idle = s.status === 'unused' ? ' Вы им не пользовались — отмените, если он не нужен.' : '';
                    out.push({
                        id: `trial:${s.id}:${toISO(s.nextPayment)}`, type: 'trial', level: 'warning',
                        title: `Пробный период «${s.name}» заканчивается ${when}`,
                        text: `${dateStr} начнётся списание ${moneyPerPeriod(s.cost, s.period, s.periodDays)}.${idle}`,
                        date: s.nextPayment, fresh: true
                    });
                } else if (s.daysToPayment <= p.daysBefore) {
                    out.push({
                        id: `pay:${s.id}:${toISO(s.nextPayment)}`, type: 'payment', level: 'warning',
                        title: `Оплата «${s.name}» ${when}`,
                        text: `${dateStr} спишется ${money(s.cost)}` + (s.status === 'unused' ? '. Вы не пользовались сервисом в этом месяце.' : '.'),
                        date: s.nextPayment, fresh: true
                    });
                }
            });
            out.sort((a, b) => a.date - b.date);
        }

        if (p.digest && list.length) {
            const ym = `${today.getFullYear()}-${pad(today.getMonth() + 1)}`;
            out.push({
                id: `digest:${ym}`, type: 'digest', level: 'info',
                title: `Итоги месяца: использование подписок (${monthLabel(today)})`,
                text: digestText(list),
                date: today, fresh: today.getDate() >= CONFIG.digestFromDay
            });
        }

        // Ежемесячный опрос: в последние дни месяца просим указать число использований
        if (p.checkin) {
            const ym = `${today.getFullYear()}-${pad(today.getMonth() + 1)}`;
            const monthEnd = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
            const inWindow = today.getDate() > monthEnd - CONFIG.checkinLastDays;
            const paying = list.filter((s) => !s.trial);
            if (inWindow && paying.length && p.checkinDone !== ym) {
                out.unshift({
                    id: `checkin:${ym}`, type: 'checkin', level: 'warning',
                    title: `Сколько раз вы пользовались подписками в этом месяце (${monthLabel(today)})?`,
                    text: 'Укажите число использований по каждой подписке: так итоги и цена одного использования будут точными.',
                    date: today, fresh: true, url: '/subscriptions?checkin=1'
                });
            }
        }
        return out;
    }

    // Проверяет и приводит введённое число использований к целому от 0 до maxUsageInput.
    // Возвращает число или null, если ввод некорректный.
    function parseUsage(value) {
        const str = String(value === null || value === undefined ? '' : value).trim();
        if (!/^\d+$/.test(str)) return null;
        const n = Number(str);
        return n <= CONFIG.maxUsageInput ? n : null;
    }

    // ---------------------------------------------------------------------
    // 7. Клиент API (+ демо-режим)
    // ---------------------------------------------------------------------
    class ApiError extends Error {
        constructor(status, message) {
            super(message);
            this.name = 'ApiError';
            this.status = status;
        }
    }

    let demoMode = false;

    function showDemoBanner() {
        if (typeof document === 'undefined') return;
        const host = document.querySelector('main');
        if (!host || document.getElementById('demoBanner')) return;
        const reset = el('button', { type: 'button', class: 'btn btn-sm btn-outline-dark ms-2', id: 'demoResetBtn' }, 'Сбросить демо-данные');
        reset.addEventListener('click', function () { resetDemo(); window.location.reload(); });
        host.prepend(el('div', { id: 'demoBanner', class: 'alert alert-warning', role: 'alert' },
            '⚠️ Сервер API недоступен — показаны демо-данные, они хранятся только в этом браузере.', reset));
    }

    function enableDemo(reason) {
        if (demoMode) return;
        demoMode = true;
        if (typeof console !== 'undefined') console.warn('[SubTracker] API недоступен, включён демо-режим:', reason);
        showDemoBanner();
    }

    // Страницы и колокольчик слушают это событие и перерисовываются
    function announceChange() {
        if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
            window.dispatchEvent(new CustomEvent('subtracker:changed'));
        }
    }

    async function request(method, url, body) {
        if (demoMode) return demoRequest(method, url, body);

        let resp;
        try {
            resp = await fetch(url, {
                method,
                headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
                body: body !== undefined ? JSON.stringify(body) : undefined,
                credentials: 'same-origin'
            });
        } catch (err) {
            if (CONFIG.demoFallback) {
                enableDemo(err && err.message);
                return demoRequest(method, url, body);
            }
            throw new ApiError(0, 'Нет связи с сервером. Попробуйте позже.');
        }

        let data = null;
        try { data = await resp.json(); } catch (_) { /* пустое тело или не JSON */ }

        if (resp.status === 401) {
            window.location.href = '/login';
            throw new ApiError(401, 'Требуется вход в аккаунт');
        }
        if (!resp.ok) {
            // Адреса API ещё нет на сервере (ответ — страница 404/405, а не JSON)
            if (CONFIG.demoFallback && data === null && [404, 405, 501].includes(resp.status)) {
                enableDemo(`HTTP ${resp.status} ${url}`);
                return demoRequest(method, url, body);
            }
            throw new ApiError(resp.status, (data && data.error) || `Ошибка сервера (${resp.status})`);
        }
        return data;
    }

    const ep = CONFIG.endpoints;

    async function changing(promise) {
        const result = await promise;
        announceChange();
        return result;
    }

    const api = {
        async list() {
            const raw = await request('GET', ep.subscriptions);
            const arr = Array.isArray(raw) ? raw : ((raw && (raw.subscriptions || raw.items)) || []);
            return arr.map(normalize);
        },
        create(sub) { return changing(request('POST', ep.subscriptions, toPayload(sub))); },
        update(id, sub) { return changing(request('PUT', ep.subscription(id), toPayload(sub))); },
        remove(id) { return changing(request('DELETE', ep.subscription(id))); },
        markUsed(id) { return changing(request('POST', ep.usage(id), {})); },
        // Ввести число использований за месяц вручную (заменяет текущее значение)
        setUsage(id, count) { return changing(request('PUT', ep.usage(id), { usage_count: Number(count) })); },
        // Сохранить сразу несколько подписок (ответы на ежемесячный опрос): { id: число, ... }
        async setUsageMany(map) {
            const ids = Object.keys(map);
            for (const id of ids) await request('PUT', ep.usage(id), { usage_count: Number(map[id]) });
            announceChange();
            return { ok: true, updated: ids.length };
        },
        me() { return request('GET', ep.me); },
        changePassword(current, next) {
            return request('POST', ep.changePassword, { current_password: current, new_password: next });
        },
        logout() { return request('POST', ep.logout, {}); }
    };

    // ---------------------------------------------------------------------
    // 8. Демо-данные (работают только если API недоступен)
    // ---------------------------------------------------------------------
    // Демо-данные хранятся в localStorage, чтобы не пропадать при переходе между страницами
    const DEMO_KEY = 'subtracker.demo';
    const demo = { list: null, nextId: 100 };

    function loadDemo() {
        try {
            const saved = JSON.parse(window.localStorage.getItem(DEMO_KEY) || 'null');
            if (saved && Array.isArray(saved.list)) { demo.list = saved.list; demo.nextId = saved.nextId || 100; }
        } catch (_) { /* нет доступа к хранилищу — работаем в памяти */ }
    }

    function saveDemo() {
        try { window.localStorage.setItem(DEMO_KEY, JSON.stringify({ list: demo.list, nextId: demo.nextId })); } catch (_) { /* не критично */ }
    }

    function resetDemo() {
        demo.list = null; demo.nextId = 100;
        try { window.localStorage.removeItem(DEMO_KEY); } catch (_) { /* не критично */ }
    }

    function demoSeed() {
        const now = new Date();
        const ago = (days) => addDays(now, -days);
        const ahead = (days) => toISO(addDays(now, days));
        const day = (n) => { const d = new Date(now); d.setDate(n); return toISO(d); };
        return [
            { id: 1, name: 'Netflix', category: 'Развлечения', cost: 799, period: 'month', billing_date: day(15), usage_count: 12, last_used_at: ago(1).toISOString(), started_at: toISO(ago(400)) },
            { id: 2, name: 'Spotify', category: 'Музыка', cost: 299, period: 'month', billing_date: day(20), usage_count: 60, last_used_at: now.toISOString(), started_at: toISO(ago(700)) },
            { id: 3, name: 'YouTube Premium', category: 'Развлечения', cost: 199, period: 'month', billing_date: day(1), usage_count: 1, last_used_at: ago(12).toISOString(), started_at: toISO(ago(250)) },
            { id: 4, name: 'Фитнес', category: 'Здоровье', cost: 1500, period: 'month', billing_date: day(5), usage_count: 0, last_used_at: null, started_at: toISO(ago(180)) },
            { id: 5, name: 'Облако', category: 'Другое', cost: 199, period: 'month', billing_date: day(10), usage_count: 0, last_used_at: null, started_at: toISO(ago(90)) },
            // недельная подписка
            { id: 6, name: 'Английский (интенсив)', category: 'Учёба', cost: 250, period: 'week', billing_date: ahead(2), usage_count: 8, last_used_at: ago(2).toISOString(), started_at: toISO(ago(60)) },
            // бесплатный пробный период: через 2 дня начнётся оплата
            { id: 7, name: 'Кинопоиск', category: 'Развлечения', cost: 299, period: 'month', billing_date: ahead(2), trial_ends_at: ahead(2), usage_count: 0, last_used_at: null, started_at: toISO(ago(5)) }
        ];
    }

    async function demoRequest(method, url, body) {
        const result = await demoRequestRaw(method, url, body);
        if (method !== 'GET') saveDemo();
        return result;
    }

    async function demoRequestRaw(method, url, body) {
        if (!demo.list) loadDemo();
        if (!demo.list) demo.list = demoSeed();
        const clone = (x) => JSON.parse(JSON.stringify(x));
        const m = /\/api\/subscriptions\/([^/]+)(\/usage)?$/.exec(url);

        if (url === ep.subscriptions && method === 'GET') return clone(demo.list);

        if (url === ep.subscriptions && method === 'POST') {
            if (!body || !String(body.name || '').trim()) throw new ApiError(400, 'Укажите название подписки');
            const item = Object.assign({ id: demo.nextId++, usage_count: 0, last_used_at: null, started_at: todayISO() }, body);
            demo.list.push(item);
            return clone(item);
        }

        if (m) {
            const item = demo.list.find((s) => String(s.id) === m[1]);
            if (!item) throw new ApiError(404, 'Подписка не найдена');
            if (m[2] && method === 'PUT') {
                const n = Number(body && body.usage_count);
                if (!Number.isInteger(n) || n < 0) throw new ApiError(400, 'Число использований должно быть целым и не меньше нуля');
                item.usage_count = n;
                if (n > 0 && !item.last_used_at) item.last_used_at = new Date().toISOString();
                if (n === 0) item.last_used_at = null;
                return clone(item);
            }
            if (m[2] && method === 'POST') {
                item.usage_count = (item.usage_count || 0) + 1;
                item.last_used_at = new Date().toISOString();
                return clone(item);
            }
            if (method === 'PUT') { Object.assign(item, body); return clone(item); }
            if (method === 'DELETE') { demo.list = demo.list.filter((s) => s !== item); return { ok: true }; }
        }

        if (url === ep.me && method === 'GET') return { username: 'demo', created_at: todayISO() };
        if (url === ep.changePassword && method === 'POST') return { ok: true };
        if (url === ep.logout && method === 'POST') return { ok: true };

        throw new ApiError(404, 'Адрес не найден (демо-режим)');
    }

    // ---------------------------------------------------------------------
    // Экспорт
    // ---------------------------------------------------------------------
    const SubTracker = {
        CONFIG, CATEGORIES, PERIODS, USAGE_STATUS, DEFAULT_PREFS,
        categoryInfo, periodInfo, customDays, MAX_CUSTOM_DAYS,
        money, moneyPerPeriod, formatDate, formatDayMonth, todayISO, toISO, toDate, addDays, addMonths,
        daysUntil, daysSince, lastUsedText, inDaysText, plural, el,
        normalize, toPayload, isTrial, nextPaymentDate, paymentsCount, enrich, computeStats,
        buildNotifications, parseUsage,
        api, ApiError, isDemo: () => demoMode
    };

    global.SubTracker = SubTracker;
    if (typeof module !== 'undefined' && module.exports) module.exports = SubTracker;
})(typeof window !== 'undefined' ? window : globalThis);
