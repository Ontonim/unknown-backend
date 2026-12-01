import test from 'node:test';
import assert from 'node:assert/strict';
import { payoutOf } from './payout';
import { buildSeries, candlesFor, DAY_MS, estimateReturns, HOUR_MS, valueAt, type Formula, type SalesPoint } from './unitValue';

const T0 = Date.parse('2026-01-01T00:00:00Z');
const formula = (over: Partial<Formula> = {}): Formula => ({
  effectiveFrom: T0, type: 'profit_based', startUnitValue: 100, interval: '1h', maxChangePercent: 2, ...over,
});
const row = (period: number, profitCents: number, revenueCents = 0): SalesPoint => ({ period, profitCents, revenueCents, poolCents: 1_000_000 });
const build = (rows: SalesPoint[], now: number, f = [formula()], extra = {}) =>
  buildSeries({ startsAt: T0 + 17 * 60_000, formulas: f, rows, investorSharePercent: 40, marginPercent: 18, now, ...extra })!;

test('payout: doc-er niyom (niche round, 2.5% fee, low risk floor)', () => {
  const run = (end: number, plan: 'high_risk' | 'low_risk' = 'high_risk') => payoutOf({ amountCents: 100_000n, startUnitValue: 120, endUnitValue: end, plan });
  assert.deepEqual(run(122.4), { profitCents: 2000n, transactionFeeCents: 50n, payoutCents: 101_950n });
  assert.deepEqual(run(118.2), { profitCents: -1500n, transactionFeeCents: 0n, payoutCents: 98_500n });
  assert.deepEqual(run(118.2, 'low_risk'), { profitCents: 0n, transactionFeeCents: 0n, payoutCents: 100_000n });
});

test('unit value: profit_based, gap-e value thake, start floor hoy', () => {
  // 25,000 * 40% / 1,000,000 = +1%
  const s = build([row(T0, 25_000), row(T0 + 2 * HOUR_MS, -25_000)], T0 + 3 * HOUR_MS);
  assert.equal(s.startAt, T0);
  assert.deepEqual(s.periods.map((p) => p.close), [101, 101, 99.99]);
  assert.equal(valueAt(s, T0), 100);
  assert.equal(valueAt(s, T0 + HOUR_MS - 1), 100);
  assert.equal(valueAt(s, T0 + HOUR_MS), 101);
});

test('unit value: limit, revenue_based, pool 0, formula bodol sudhu porer period-e', () => {
  const capped = build([row(T0, 10_000_000)], T0 + HOUR_MS);
  assert.deepEqual([capped.periods[0]!.close, capped.periods[0]!.capped], [102, true]);
  // revenue 250,000 * margin 18% * 40% / 1,000,000 = +1.8%
  assert.equal(build([row(T0, 0, 250_000)], T0 + HOUR_MS, [formula({ type: 'revenue_based' })]).periods[0]!.close, 101.8);
  assert.equal(build([{ ...row(T0, 25_000), poolCents: 0 }], T0 + HOUR_MS).periods[0]!.close, 100);
  const changed = build([row(T0, 25_000), row(T0 + HOUR_MS, 25_000, 0)], T0 + 2 * HOUR_MS, [
    formula(),
    formula({ effectiveFrom: T0 + HOUR_MS, type: 'revenue_based' }),
  ]);
  assert.deepEqual(changed.periods.map((p) => p.close), [101, 101]);
  assert.equal(buildSeries({ startsAt: T0 + DAY_MS, formulas: [formula()], rows: [], investorSharePercent: 40, marginPercent: null, now: T0 }), null);
});

test('candle: sudhu sesh howa, ek interval-e ek-ta, max', () => {
  const s = build([row(T0, 25_000), row(T0 + 5 * HOUR_MS, -50_000)], T0 + 3 * DAY_MS + 5 * HOUR_MS);
  const day = candlesFor(s, '1D', T0 + 3 * DAY_MS + 5 * HOUR_MS);
  assert.equal(day.length, 24);
  const month = candlesFor(s, '1M', T0 + 3 * DAY_MS + 5 * HOUR_MS);
  assert.equal(month.length, 3);
  assert.deepEqual(month[0], { t: T0, o: 100, h: 101, l: 98.98, c: 98.98 });
  assert.deepEqual(candlesFor(null, 'ALL', T0), []);
});

test('estimate: 30 diner kom -> forecast; beshi -> history; good >= expected >= poor', () => {
  const forecast = { minPercent: -1, maxPercent: 7 };
  const young = estimateReturns({ series: null, plan: 'high_risk', lockDays: 1, amountCents: 100_000n, forecast, now: T0 })!;
  assert.deepEqual(young, { poorCents: 99_000n, expectedCents: 102_925n, goodCents: 106_825n, basis: 'company_forecast' });
  const low = estimateReturns({ series: null, plan: 'low_risk', lockDays: 7, amountCents: 100_000n, forecast, now: T0 })!;
  assert.equal(low.poorCents, 100_000n);
  assert.equal(estimateReturns({ series: null, plan: 'low_risk', lockDays: 7, amountCents: 100_000n, forecast: null, now: T0 }), null);

  const rows = Array.from({ length: 45 }, (_, d) => row(T0 + d * DAY_MS, (d % 5) * 5000 - 5000));
  const now = T0 + 45 * DAY_MS;
  const series = build(rows, now, [formula({ interval: '1d', maxChangePercent: 10 })]);
  const old = estimateReturns({ series, plan: 'high_risk', lockDays: 1, amountCents: 100_000n, forecast: null, now })!;
  assert.equal(old.basis, 'history_90d');
  assert.ok(old.goodCents >= old.expectedCents && old.expectedCents >= old.poorCents && old.goodCents > old.poorCents);
});
