/* ==========================================================================
   SubTracker — subscriptions.js (страница «Мои подписки»)
   Таблица рисуется из данных API; кнопки: «Использовал», изменить, удалить.
   ========================================================================== */
(function () {
    'use strict';

    const tbody = document.getElementById('subsBody');
    if (!tbody || !window.SubTracker) return;

    const { el, money, moneyPerPeriod, periodInfo, formatDate, inDaysText, lastUsedText, categoryInfo, USAGE_STATUS, enrich, plural, todayISO, toISO, toDate, addDays, customDays, api } = window.SubTracker;

    const pageAlert = document.getElementById('pageAlert');
    const summary = document.getElementById('subsSummary');
    const modalEl = document.getElementById('subModal');
    const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
    const form = document.getElementById('subForm');
    const formAlert = document.getElementById('formAlert');
    const modalTitle = document.getElementById('subModalTitle');
    const saveBtn = document.getElementById('subSaveBtn');
    const idInput = document.getElementById('subId');
    const nameInput = document.getElementById('subName');
    const categoryInput = document.getElementById('subCategory');
    const costInput = document.getElementById('subCost');
    const dateInput = document.getElementById('subDate');
    const periodInput = document.getElementById('subPeriod');
    const trialInput = document.getElementById('subTrial');
    const trialEndInput = document.getElementById('subTrialEnd');
    const trialBox = document.getElementById('trialBox');
    const dateBox = document.getElementById('dateBox');
    const costHint = document.getElementById('costHint');
    const rangeBox = document.getElementById('rangeBox');
    const rangeStart = document.getElementById('subRangeStart');
    const rangeEnd = document.getElementById('subRangeEnd');
    const rangeInfo = document.getElementById('rangeInfo');

    const searchInput = document.getElementById('subSearch');
    const sortSelect = document.getElementById('subSort');
    const toolbar = document.getElementById('subsToolbar');
    const VIEW_KEY = 'subtracker.subsView';

    let subs = [];

    // Поиск и сортировка запоминаются в браузере
    function loadView() {
        try {
            const v = JSON.parse(window.localStorage.getItem(VIEW_KEY) || '{}');
            if (typeof v.q === 'string') searchInput.value = v.q;
            if (v.sort && [...sortSelect.options].some((o) => o.value === v.sort)) sortSelect.value = v.sort;
        } catch (_) { /* не критично */ }
    }

    function saveView() {
        try { window.localStorage.setItem(VIEW_KEY, JSON.stringify({ q: searchInput.value, sort: sortSelect.value })); } catch (_) { /* не критично */ }
    }

    const SORTERS = {
        added: null,
        name: (a, b) => a.name.localeCompare(b.name, 'ru'),
        monthly: (a, b) => b.regularMonthly - a.regularMonthly,
        payment: (a, b) => (a.nextPayment ? a.nextPayment.getTime() : Infinity) - (b.nextPayment ? b.nextPayment.getTime() : Infinity),
        usage: (a, b) => a.usageCount - b.usageCount,
        perUse: (a, b) => (b.costPerUse === null ? -1 : b.costPerUse) - (a.costPerUse === null ? -1 : a.costPerUse)
    };

    function visibleSubs() {
        const q = searchInput.value.trim().toLowerCase();
        let list = subs.filter((s) => !q || s.name.toLowerCase().includes(q) || String(s.category).toLowerCase().includes(q));
        const sorter = SORTERS[sortSelect.value];
        if (sorter) list = list.slice().sort(sorter);
        return list;
    }

    // ---- сообщения --------------------------------------------------------
    function showAlert(box, message, type) {
        box.textContent = message;
        box.className = `alert alert-${type || 'danger'}`;
    }

    function hideAlert(box) {
        box.className = 'alert d-none';
        box.textContent = '';
    }

    // ---- отрисовка таблицы ------------------------------------------------
    function actionButton(action, label, cls, title) {
        return el('button', {
            type: 'button',
            class: `btn btn-sm ${cls}`,
            dataset: { action },
            title,
            'aria-label': title
        }, label);
    }

    function renderRow(s) {
        const status = USAGE_STATUS[s.status];
        return el('tr', { dataset: { id: s.id } },
            el('td', { class: 'fw-semibold sub-name' }, s.name),
            el('td', { 'data-label': 'Категория' }, el('span', { class: `badge ${categoryInfo(s.category).badge}` }, s.category)),
            el('td', { class: 'text-nowrap', 'data-label': 'Сумма' }, el('div', { class: 'cell-val' },
                moneyPerPeriod(s.cost, s.period, s.periodDays),
                s.period === 'custom' && !s.trial ? el('div', { class: 'small text-muted' }, `${formatDate(s.billingDate)} — ${formatDate(addDays(toDate(s.billingDate), s.periodDays - 1))}`) : null,
                s.period !== 'month' ? el('div', { class: 'small text-muted' }, `≈ ${money(s.regularMonthly)} в месяц`) : null)),
            el('td', { class: 'text-nowrap', 'data-label': 'Следующая оплата' }, el('div', { class: 'cell-val' },
                s.trial ? el('span', { class: 'badge badge-trial me-1' }, 'Пробный') : null,
                formatDate(s.nextPayment),
                el('div', { class: 'small text-muted' },
                    s.trial ? `бесплатно ещё ${inDaysText(s.trialDaysLeft).replace('через ', '').replace('сегодня', 'до конца дня').replace('завтра', '1 день')}` : inDaysText(s.daysToPayment)))),
            el('td', { class: 'text-nowrap', 'data-label': 'Использований в месяц' }, el('div', { class: 'cell-val' },
                el('button', {
                    type: 'button', class: 'usage-chip me-2', dataset: { action: 'usage' },
                    title: 'Нажмите, чтобы изменить число использований', 'aria-label': `Использований в этом месяце: ${s.usageCount}. Изменить`
                }, String(s.usageCount)),
                el('span', { class: `badge ${status.badge}` }, status.text))),
            el('td', { class: 'text-nowrap', 'data-label': 'Последнее использование' }, lastUsedText(s.lastUsedAt)),
            el('td', { class: 'text-nowrap', 'data-label': 'Цена за использование' }, s.costPerUse === null ? '—' : money(s.costPerUse)),
            el('td', { class: 'text-end text-nowrap sub-actions' },
                actionButton('use', '✔ Использовал', 'btn-outline-success', 'Отметить использование'),
                ' ',
                actionButton('edit', '✏️', 'btn-outline-secondary', 'Изменить'),
                ' ',
                actionButton('delete', '🗑', 'btn-outline-danger', 'Удалить')));
    }

    function render() {
        tbody.replaceChildren();
        if (!subs.length) {
            tbody.append(el('tr', null,
                el('td', { colspan: 8, class: 'sub-empty' },
                    el('div', { class: 'empty-state' },
                        el('div', { class: 'empty-icon', 'aria-hidden': 'true' }, el('img', { src: '/static/img/zucchini.svg', class: 'empty-img', alt: '' })),
                        el('h3', null, 'Подписок пока нет'),
                        el('p', { class: 'mb-3' }, 'Добавьте первую подписку, и приложение начнёт считать расходы и следить за использованием.'),
                        el('button', { type: 'button', class: 'btn btn-primary', dataset: { bsToggle: 'modal', bsTarget: '#subModal' } }, '+ Добавить первую подписку')))));
            summary.textContent = '';
            toolbar.classList.add('d-none');
            return;
        }
        const shown = visibleSubs();
        if (!shown.length) {
            tbody.append(el('tr', null,
                el('td', { colspan: 8, class: 'text-center text-muted py-4 sub-empty' }, 'Ничего не найдено. Измените запрос.')));
        }
        shown.forEach((s) => tbody.append(renderRow(s)));

        toolbar.classList.remove('d-none');
        const total = subs.reduce((acc, s) => acc + s.monthlyCost, 0);
        const n = subs.length;
        const trials = subs.filter((s) => s.trial).length;
        summary.textContent = `${n} ${plural(n, ['подписка', 'подписки', 'подписок'])} · ${money(total)} в месяц` +
            (trials ? ` · пробных: ${trials}` : '') +
            (shown.length !== n ? ` · показано: ${shown.length}` : '');
    }

    searchInput.addEventListener('input', () => { saveView(); render(); });
    sortSelect.addEventListener('change', () => { saveView(); render(); });

    async function load() {
        try {
            subs = (await api.list()).map((x) => enrich(x));
            hideAlert(pageAlert);
            render();
        } catch (err) {
            tbody.replaceChildren(el('tr', null,
                el('td', { colspan: 8, class: 'text-center text-muted py-4' }, 'Не удалось загрузить подписки.')));
            toolbar.classList.add('d-none');
            showAlert(pageAlert, err.message || 'Не удалось загрузить подписки.');
        }
    }

    // ---- форма добавления / редактирования -------------------------------
    function syncForm() {
        const trial = trialInput.checked;
        trialBox.classList.toggle('d-none', !trial);
        const custom = periodInput.value === 'custom';
        rangeBox.classList.toggle('d-none', !custom);
        rangeStart.required = rangeEnd.required = custom;
        dateBox.classList.toggle('d-none', trial || custom);
        trialEndInput.required = trial;
        dateInput.required = !trial && !custom;
        // конец периода не может быть раньше начала (в календаре такие дни недоступны)
        rangeEnd.min = rangeStart.value || '';
        const days = custom ? rangeDays() : null;
        if (custom) {
            rangeInfo.textContent = days ? `Период: ${days} ${plural(days, ['день', 'дня', 'дней'])} (даты включительно)` : 'Выберите начало и конец периода в календаре.';
        }
        const p = periodInfo(periodInput.value, days);
        const cost = Number(costInput.value);
        costHint.textContent = cost > 0 && periodInput.value !== 'month' && (!custom || days)
            ? `≈ ${money(cost * p.perMonth)} в месяц, ${money(cost * p.perMonth * 12)} в год` : '';
    }
    // Сколько дней в выбранном диапазоне (включая оба конца), либо null, если даты не выбраны / неверны
    function rangeDays() {
        const a = toDate(rangeStart.value);
        const b = toDate(rangeEnd.value);
        if (!a || !b) return null;
        return customDays(Math.round((b - a) / 86400000) + 1);
    }
    [periodInput, trialInput, costInput, rangeStart, rangeEnd].forEach((c) => c.addEventListener('input', syncForm));
    // Быстрый выбор длины: «+ 2 недели» от даты начала
    document.getElementById('rangePresets').addEventListener('click', function (e) {
        const b = e.target.closest('button[data-days]');
        if (!b) return;
        if (!rangeStart.value) rangeStart.value = todayISO();
        rangeEnd.value = toISO(addDays(toDate(rangeStart.value), Number(b.dataset.days) - 1));
        syncForm();
    });
    document.getElementById('trialPresets').addEventListener('click', function (e) {
        const b = e.target.closest('button[data-days]');
        if (b) trialEndInput.value = toISO(addDays(new Date(), Number(b.dataset.days)));
    });

    function setMode(sub) {
        hideAlert(formAlert);
        form.classList.remove('was-validated');
        if (sub) {
            modalTitle.textContent = 'Изменить подписку';
            idInput.value = sub.id;
            nameInput.value = sub.name;
            if (![...categoryInput.options].some((o) => o.value === sub.category)) {
                categoryInput.append(new Option(sub.category, sub.category));
            }
            categoryInput.value = sub.category;
            costInput.value = sub.cost;
            dateInput.value = (sub.billingDate || '').slice(0, 10);
            periodInput.value = sub.period;
            rangeStart.value = sub.period === 'custom' ? (sub.billingDate || '').slice(0, 10) : '';
            rangeEnd.value = sub.period === 'custom' && sub.billingDate
                ? toISO(addDays(toDate(sub.billingDate), sub.periodDays - 1)) : '';
            trialInput.checked = !!sub.trial;
            trialEndInput.value = sub.trial ? (sub.trialEndsAt || '').slice(0, 10) : '';
        } else {
            modalTitle.textContent = 'Добавить подписку';
            form.reset();
            idInput.value = '';
            dateInput.value = todayISO();
            periodInput.value = 'month';
            rangeStart.value = todayISO();
            rangeEnd.value = toISO(addDays(new Date(), 29));
        }
        syncForm();
    }

    // Кнопка «+ Добавить подписку» открывает окно в режиме создания
    modalEl.addEventListener('show.bs.modal', function (e) {
        if (e.relatedTarget) setMode(null);
    });

    modalEl.addEventListener('shown.bs.modal', function () { nameInput.focus(); });

    form.addEventListener('submit', async function (e) {
        e.preventDefault();
        hideAlert(formAlert);

        if (!form.checkValidity()) {
            form.classList.add('was-validated');
            return;
        }

        const sub = {
            name: nameInput.value.trim(),
            category: categoryInput.value,
            cost: costInput.value,
            period: periodInput.value,
            periodDays: periodInput.value === 'custom' ? rangeDays() : null,
            trialEndsAt: trialInput.checked ? trialEndInput.value : null,
            billingDate: trialInput.checked ? trialEndInput.value : (periodInput.value === 'custom' ? rangeStart.value : dateInput.value)
        };
        if (sub.period === 'custom' && !sub.periodDays) {
            rangeEnd.classList.add('is-invalid');
            form.classList.add('was-validated');
            return;
        }
        const id = idInput.value;

        saveBtn.disabled = true;
        const saveLabel = saveBtn.textContent;
        saveBtn.replaceChildren(el('span', { class: 'spinner-border spinner-border-sm me-2', role: 'status', 'aria-hidden': 'true' }), 'Сохранение…');
        try {
            if (id) await api.update(id, sub);
            else await api.create(sub);
            modal.hide();
            await load();
        } catch (err) {
            showAlert(formAlert, err.message || 'Не удалось сохранить подписку.');
        } finally {
            saveBtn.disabled = false;
            saveBtn.textContent = saveLabel;
        }
    });

    // ---- правка числа использований прямо в строке ------------------------
    function startUsageEdit(chip, sub) {
        const input = el('input', {
            type: 'number', class: 'usage-input', min: 0, max: window.SubTracker.CONFIG.maxUsageInput,
            step: 1, inputmode: 'numeric', value: sub.usageCount,
            'aria-label': `Использований в этом месяце: ${sub.name}`
        });
        let finished = false;

        function cancel() {
            if (finished) return;
            finished = true;
            input.replaceWith(chip);
        }

        async function save() {
            if (finished) return;
            const n = window.SubTracker.parseUsage(input.value);
            if (n === null) {
                input.classList.add('is-invalid');
                input.title = `Введите целое число от 0 до ${window.SubTracker.CONFIG.maxUsageInput}`;
                input.focus();
                return;
            }
            finished = true;
            if (n === sub.usageCount) { input.replaceWith(chip); return; }
            input.disabled = true;
            try {
                await api.setUsage(sub.id, n);
                await load();
            } catch (err) {
                input.replaceWith(chip);
                showAlert(pageAlert, err.message || 'Не удалось сохранить число.');
            }
        }

        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); save(); }
            else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
        });
        input.addEventListener('input', () => input.classList.remove('is-invalid'));
        input.addEventListener('blur', () => { if (!input.classList.contains('is-invalid')) save(); else cancel(); });
        chip.replaceWith(input);
        input.focus();
        input.select();
    }

    // ---- подтверждение удаления -------------------------------------------
    const deleteEl = document.getElementById('deleteModal');
    const deleteModal = bootstrap.Modal.getOrCreateInstance(deleteEl);

    function confirmDelete(name) {
        document.getElementById('deleteName').textContent = `«${name}»`;
        return new Promise((resolve) => {
            const okBtn = document.getElementById('deleteConfirmBtn');
            let answered = false;
            function done(value) {
                if (answered) return;
                answered = true;
                okBtn.removeEventListener('click', onOk);
                deleteEl.removeEventListener('hidden.bs.modal', onHidden);
                resolve(value);
            }
            function onOk() { deleteModal.hide(); done(true); }
            function onHidden() { done(false); }
            okBtn.addEventListener('click', onOk);
            deleteEl.addEventListener('hidden.bs.modal', onHidden);
            deleteModal.show();
        });
    }

    // ---- кнопки в строках таблицы ----------------------------------------
    tbody.addEventListener('click', async function (e) {
        const btn = e.target.closest('button[data-action]');
        if (!btn) return;

        const row = btn.closest('tr');
        const id = row.dataset.id;
        const sub = subs.find((s) => String(s.id) === id);
        if (!sub) return;

        try {
            if (btn.dataset.action === 'use') {
                btn.disabled = true;
                await api.markUsed(id);
                await load();
            } else if (btn.dataset.action === 'usage') {
                startUsageEdit(btn, sub);
            } else if (btn.dataset.action === 'edit') {
                setMode(sub);
                modal.show();
            } else if (btn.dataset.action === 'delete') {
                if (!(await confirmDelete(sub.name))) return;
                await api.remove(id);
                await load();
            }
        } catch (err) {
            btn.disabled = false;
            showAlert(pageAlert, err.message || 'Не удалось выполнить действие.');
        }
    });

    document.getElementById('usageInputBtn').addEventListener('click', () => window.SubTracker.notifications.openCheckin());

    // после ввода чисел в окне опроса обновляем таблицу
    window.addEventListener('subtracker:changed', load);

    loadView();
    load();
})();
