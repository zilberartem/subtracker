const ST = require('../static/js/core.js');
const assert = require('assert');
const D = (s) => ST.toDate(s);
const now = D('2026-11-08');
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok', name); };

t('addMonths clamp', () => {
  assert.equal(ST.toISO(ST.addMonths(D('2026-01-31'), 1)), '2026-02-28');
  assert.equal(ST.toISO(ST.addMonths(D('2028-01-31'), 1)), '2028-02-29');
  assert.equal(ST.toISO(ST.addMonths(D('2026-11-30'), 3)), '2027-02-28');
});
t('daysUntil', () => { assert.equal(ST.daysUntil('2026-11-10', now), 2); assert.equal(ST.daysUntil('2026-11-07', now), -1); });
const mk = (o) => ST.normalize(Object.assign({ id: 1, name: 'X', cost: 100, period: 'month', billing_date: '2026-11-01', usage_count: 0 }, o));
t('next payment month', () => assert.equal(ST.toISO(ST.nextPaymentDate(mk({}), now)), '2026-12-01'));
t('next payment today', () => assert.equal(ST.toISO(ST.nextPaymentDate(mk({ billing_date: '2026-11-08' }), now)), '2026-11-08'));
t('next payment week', () => assert.equal(ST.toISO(ST.nextPaymentDate(mk({ period: 'week', billing_date: '2026-10-01' }), now)), '2026-11-12'));
t('next payment year', () => assert.equal(ST.toISO(ST.nextPaymentDate(mk({ period: 'year', billing_date: '2025-12-15' }), now)), '2026-12-15'));
t('next payment future anchor', () => assert.equal(ST.toISO(ST.nextPaymentDate(mk({ billing_date: '2026-11-20' }), now)), '2026-11-20'));
t('trial next payment = trial end', () => assert.equal(ST.toISO(ST.nextPaymentDate(mk({ trial_ends_at: '2026-11-12', billing_date: '2026-11-12' }), now)), '2026-11-12'));
t('trial ended -> regular', () => assert.equal(ST.isTrial(mk({ trial_ends_at: '2026-11-01' }), now), false));
t('monthly factors', () => {
  assert.equal(Math.round(ST.enrich(mk({ period: 'week', cost: 250 }), now).monthlyCost), 1087);
  assert.equal(ST.enrich(mk({ period: 'year', cost: 1200 }), now).monthlyCost, 100);
  assert.equal(ST.enrich(mk({ period: 'quarter', cost: 300 }), now).monthlyCost, 100);
  assert.equal(ST.enrich(mk({ trial_ends_at: '2026-11-12' }), now).monthlyCost, 0);
});
t('paymentsCount', () => {
  assert.equal(ST.paymentsCount(mk({ started_at: '2026-11-08' }), now), 1);
  assert.equal(ST.paymentsCount(mk({ started_at: '2026-10-01', period: 'week' }), now), 6);
  assert.equal(ST.paymentsCount(mk({ started_at: '2026-11-05', trial_ends_at: '2026-11-12' }), now), 0);
});
// demo-like dataset
const ago = (d) => ST.toISO(ST.addDays(now, -d)); const ahead = (d) => ST.toISO(ST.addDays(now, d));
const list = [
  mk({ id: 1, name: 'Netflix', cost: 799, usage_count: 12, billing_date: '2026-11-15' }),
  mk({ id: 2, name: 'Spotify', cost: 299, usage_count: 60, billing_date: '2026-11-20' }),
  mk({ id: 3, name: 'YouTube', cost: 199, usage_count: 1, billing_date: '2026-11-01' }),
  mk({ id: 4, name: 'Фитнес', cost: 1500, usage_count: 0, billing_date: '2026-11-05' }),
  mk({ id: 5, name: 'Облако', cost: 199, usage_count: 0, billing_date: '2026-11-10' }),
  mk({ id: 6, name: 'Англ', cost: 250, period: 'week', usage_count: 8, billing_date: ahead(2) }),
  mk({ id: 7, name: 'Кинопоиск', cost: 299, trial_ends_at: ahead(2), billing_date: ahead(2), usage_count: 0 }),
];
t('stats', () => {
  const s = ST.computeStats(list, now);
  assert.equal(Math.round(s.monthly), 4083);
  assert.equal(Math.round(s.yearly), 48997);
  assert.equal(Math.round(s.savingsMonth), 1898);
  assert.equal(s.trials.length, 1);
  assert.equal(s.candidates.length, 4);
});
t('upcoming', () => {
  const s = ST.computeStats(list, now);
  assert.ok(s.upcoming.some((u) => u.sub.name === 'Кинопоиск' && u.afterTrial));
  assert.ok(s.upcoming.every((u, i, a) => !i || a[i - 1].date <= u.date));
});
t('notifications', () => {
  const ns = ST.buildNotifications(list, { daysBefore: 3 }, now);
  const types = ns.map((x) => x.type);
  assert.ok(types.includes('trial') && types.includes('payment') && types.includes('digest'));
  assert.ok(ns.find((x) => x.type === 'trial').title.includes('Кинопоиск'));
  assert.ok(ns.find((x) => x.id.startsWith('pay:6:')));      // недельная: через 2 дня
  assert.ok(!ns.find((x) => x.id.startsWith('pay:1:')));     // Netflix через 7 дней — рано
  const dg = ns.find((x) => x.type === 'digest');
  assert.equal(dg.fresh, false);                              // 8 ноября < 25
  assert.ok(dg.text.includes('Netflix — 12 раз') && dg.text.includes('Фитнес'));
  assert.equal(ST.buildNotifications(list, { payments: false, digest: false }, now).length, 0);
  assert.equal(ST.buildNotifications(list, {}, D('2026-11-26')).find((x) => x.type === 'digest').fresh, true);
});

// ---- ежемесячный опрос и ручной ввод (этап 8) ----
t('parseUsage', () => {
  assert.equal(ST.parseUsage('12'), 12);
  assert.equal(ST.parseUsage(' 0 '), 0);
  ['-1', '1.5', '', 'abc', '1000', null].forEach((v) => assert.equal(ST.parseUsage(v), null, String(v)));
});
const lastDays = D('2026-11-28');   // в ноябре 30 дней: окно = 28, 29, 30
t('checkin: только в последние дни месяца', () => {
  const has = (d, prefs) => ST.buildNotifications(list, prefs || {}, D(d)).some((x) => x.type === 'checkin');
  assert.equal(has('2026-11-27'), false);
  assert.equal(has('2026-11-28'), true);
  assert.equal(has('2026-11-30'), true);
  assert.equal(has('2026-12-01'), false);
  assert.equal(has('2026-02-26'), true);          // в феврале 28 дней: окно 26–28
});
t('checkin: настройка и уже данный ответ', () => {
  const has = (prefs) => ST.buildNotifications(list, prefs, lastDays).some((x) => x.type === 'checkin');
  assert.equal(has({ checkin: false }), false);
  assert.equal(has({ checkinDone: '2026-11' }), false);
  assert.equal(has({ checkinDone: '2026-10' }), true);   // ответ за прошлый месяц не считается
});
t('checkin: содержимое и порядок', () => {
  const ns = ST.buildNotifications(list, {}, lastDays);
  assert.equal(ns[0].type, 'checkin');
  assert.equal(ns[0].id, 'checkin:2026-11');
  assert.equal(ns[0].fresh, true);
  assert.equal(ns[0].url, '/subscriptions?checkin=1');
});
t('checkin: только пробные подписки — вопроса нет', () => {
  const onlyTrial = [mk({ id: 9, trial_ends_at: '2026-12-05', billing_date: '2026-12-05' })];
  assert.equal(ST.buildNotifications(onlyTrial, {}, lastDays).some((x) => x.type === 'checkin'), false);
});

t('custom period: normalize/payload', () => {
  const c = mk({ period: 'custom', period_days: 45, billing_date: '2026-11-01', cost: 3000 });
  assert.equal(c.period, 'custom'); assert.equal(c.periodDays, 45);
  assert.equal(ST.toPayload(c).period_days, 45);
  assert.equal(ST.toPayload(mk({})).period_days, null);
  assert.equal(mk({ period: 'custom' }).period, 'month');            // нет period_days → месячная
  assert.equal(mk({ period: 'custom', period_days: 99999 }).period, 'month');
});
t('custom period: monthly cost', () => {
  const e = ST.enrich(mk({ period: 'custom', period_days: 45, cost: 3000 }), now);
  assert.equal(Math.round(e.monthlyCost), 2029);   // 3000 / 45 * 30.4375
  assert.equal(ST.moneyPerPeriod(3000, 'custom', 45).includes('45 дн'), true);
});
t('custom period: next payment', () => {
  // начало 01.11, длина 10 дней: платежи 01.11, 11.11 → ближайший от 08.11 это 11.11
  assert.equal(ST.toISO(ST.nextPaymentDate(mk({ period: 'custom', period_days: 10, billing_date: '2026-11-01' }), now)), '2026-11-11');
  assert.equal(ST.toISO(ST.nextPaymentDate(mk({ period: 'custom', period_days: 45, billing_date: '2026-11-20' }), now)), '2026-11-20');
});
console.log(n, 'tests passed');
