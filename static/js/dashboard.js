/* ==========================================================================
   SubTracker — dashboard.js (страница «Дашборд»)
   Расходы, график по категориям и блок «Использование подписок».
   Все цифры считаются из списка подписок (SubTracker.computeStats).
   ========================================================================== */
(function () {
    'use strict';

    const monthEl = document.getElementById('monthTotal');
    if (!monthEl || !window.SubTracker) return;

    const { el, money, moneyPerPeriod, formatDate, inDaysText, categoryInfo, USAGE_STATUS, computeStats, plural, api } = window.SubTracker;

    const $ = (id) => document.getElementById(id);
    const pageAlert = $('pageAlert');

    let categoryChart = null;
    let usageChart = null;

    function chartsAvailable() {
        return typeof Chart !== 'undefined';
    }

    function setText(id, text) {
        $(id).textContent = text;
    }

    // ---- график «Траты по категориям» ------------------------------------
    function drawCategoryChart(stats) {
        const labels = Object.keys(stats.byCategory);
        if (categoryChart) categoryChart.destroy();
        const emptyEl = $('categoryChartEmpty');
        emptyEl.textContent = chartsAvailable() ? 'Нет данных для графика.' : 'График не загрузился (нужен интернет).';
        emptyEl.classList.toggle('d-none', chartsAvailable() && labels.length > 0);
        $('categoryChart').classList.toggle('d-none', !chartsAvailable() || !labels.length);
        if (!chartsAvailable() || !labels.length) return;

        categoryChart = new Chart($('categoryChart'), {
            type: 'doughnut',
            data: {
                labels,
                datasets: [{
                    data: labels.map((l) => stats.byCategory[l]),
                    backgroundColor: labels.map((l) => categoryInfo(l).color)
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { position: 'bottom' },
                    tooltip: { callbacks: { label: (ctx) => ` ${ctx.label}: ${money(ctx.parsed)} / мес` } }
                }
            }
        });
    }

    // ---- график «Цена одного использования» ------------------------------
    function drawUsageChart(stats) {
        const used = stats.list
            .filter((s) => s.costPerUse !== null)
            .sort((a, b) => b.costPerUse - a.costPerUse);

        if (usageChart) usageChart.destroy();
        $('usageChartEmpty').textContent = chartsAvailable() ? 'Пока нет отмеченных использований.' : 'График не загрузился (нужен интернет).';
        $('usageChartEmpty').classList.toggle('d-none', chartsAvailable() && used.length > 0);
        $('usageChart').classList.toggle('d-none', !chartsAvailable() || used.length === 0);
        if (!chartsAvailable() || !used.length) return;

        usageChart = new Chart($('usageChart'), {
            type: 'bar',
            data: {
                labels: used.map((s) => s.name),
                datasets: [{
                    data: used.map((s) => Math.round(s.costPerUse)),
                    backgroundColor: used.map((s) => USAGE_STATUS[s.status].color),
                    borderRadius: 6
                }]
            },
            options: {
                indexAxis: 'y',
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        callbacks: {
                            label: (ctx) => {
                                const s = used[ctx.dataIndex];
                                return ` ${money(s.costPerUse)} за раз (${s.usageCount} ${plural(s.usageCount, ['раз', 'раза', 'раз'])} в месяц)`;
                            }
                        }
                    }
                },
                scales: { x: { beginAtZero: true, ticks: { callback: (v) => `${v} ₽` } } }
            }
        });
    }

    // ---- список «Кандидаты на отмену» ------------------------------------
    function reason(s) {
        if (s.trial) {
            const base = s.status === 'unused' ? 'Пока не использовалась' : `${s.usageCount} ${plural(s.usageCount, ['раз', 'раза', 'раз'])} за пробный период`;
            return `${base} · отмените до ${formatDate(s.trialEndsAt)}, чтобы не платить ${money(s.cost)}`;
        }
        if (s.status === 'unused') return 'В этом месяце не использовалась';
        return `${s.usageCount} ${plural(s.usageCount, ['раз', 'раза', 'раз'])} в месяц · ${money(s.costPerUse)} за раз`;
    }

    function drawCandidates(stats) {
        const list = $('candidates');
        list.replaceChildren();
        $('candidatesEmpty').classList.toggle('d-none', stats.candidates.length > 0);

        stats.candidates.forEach((s) => {
            const status = USAGE_STATUS[s.status];
            list.append(el('li', { class: 'list-group-item d-flex justify-content-between align-items-center gap-3' },
                el('div', null,
                    el('span', { class: 'fw-semibold me-2' }, s.name),
                    el('span', { class: `badge ${status.badge}` }, status.text),
                    s.trial ? el('span', { class: 'badge badge-trial ms-1' }, 'Пробный') : null,
                    el('div', { class: 'small text-muted' }, reason(s))),
                el('div', { class: 'text-end text-nowrap' }, moneyPerPeriod(s.cost, s.period, s.periodDays))));
        });
    }

    // ---- ближайшие оплаты -------------------------------------------------
    function drawUpcoming(stats) {
        const list = $('upcoming');
        list.replaceChildren();
        $('upcomingEmpty').classList.toggle('d-none', stats.upcoming.length > 0);
        stats.upcoming.forEach((u) => {
            list.append(el('li', { class: 'list-group-item d-flex justify-content-between align-items-center gap-3' },
                el('div', null,
                    el('span', { class: 'fw-semibold me-2' }, u.sub.name),
                    u.afterTrial ? el('span', { class: 'badge badge-trial' }, 'после пробного периода') : null,
                    el('div', { class: 'small text-muted' }, `${formatDate(u.date)} · ${inDaysText(u.days)}`)),
                el('div', { class: 'text-end text-nowrap fw-semibold' }, money(u.amount))));
        });
    }

    function drawNextPayment(stats) {
        const first = stats.upcoming[0];
        if (!first) {
            setText('nextPayment', '—');
            setText('nextPaymentNote', 'в ближайшие 30 дней списаний нет');
            return;
        }
        setText('nextPayment', `${money(first.amount)} · ${formatDate(first.date)}`);
        setText('nextPaymentNote', `${first.sub.name}${first.afterTrial ? ' (после пробного периода)' : ''} — ${inDaysText(first.days)}`);
    }

    // ---- общая отрисовка --------------------------------------------------
    function render(stats) {
        // Расходы
        setText('monthTotal', money(stats.monthly));
        setText('yearTotal', money(stats.yearly));
        setText('spentTotal', stats.totalSpent === null ? '—' : money(stats.totalSpent));

        // Использование
        setText('unusedCount', String(stats.unused.length));
        setText('unusedCost', stats.unused.length ? `${money(stats.unusedCost)} в месяц уходит впустую` : 'Все подписки используются');
        setText('avgCostPerUse', stats.avgCostPerUse === null ? '—' : money(stats.avgCostPerUse));
        setText('savingsMonth', money(stats.savingsMonth));
        setText('savingsYear', stats.savingsMonth ? `≈ ${money(stats.savingsYear)} в год` : 'Отменять нечего');

        setText('trialNote', stats.trials.length
            ? `без учёта ${stats.trials.length} ${plural(stats.trials.length, ['пробной', 'пробных', 'пробных'])} (бесплатно сейчас)` : '');
        drawUpcoming(stats);
        drawNextPayment(stats);
        drawCategoryChart(stats);
        drawUsageChart(stats);
        drawCandidates(stats);
    }

    async function init() {
        try {
            const list = await api.list();
            pageAlert.className = 'alert d-none';
            if (!list.length) {
                pageAlert.replaceChildren('Подписок пока нет. ', el('a', { href: '/subscriptions', class: 'alert-link' }, 'Добавьте первую'), ', и здесь появятся расходы и аналитика.');
                pageAlert.className = 'alert alert-info';
            }
            render(computeStats(list));
        } catch (err) {
            pageAlert.textContent = err.message || 'Не удалось загрузить данные.';
            pageAlert.className = 'alert alert-danger';
        }
    }

    init();
})();
