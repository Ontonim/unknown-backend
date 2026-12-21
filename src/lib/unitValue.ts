/**
 * Unit value engine (docs/admin/backend-docs/04-sales-content.md): sales data theke unit value, candle ar estimate.
 * Pure function, database chhuye na. Shob somoy UTC millisecond.
 *
 *   U(t) = U(t-1) * (1 + g(t)),  g = investor-der ongsher profit / pool,  per-period limit-er bhitore
 */
import { payoutOf, type Plan } from './payout';

export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;
export type Interval = '1h' | '1d';
export const intervalMs = (i: Interval) => (i === '1h' ? HOUR_MS : DAY_MS);
/** Interval boundary-te kata: 15:17 -> 15:00 (1h), 00:00 (1d) */
export const floorTo = (t: number, width: number) => Math.floor(t / width) * width;

export type Formula = {
  effectiveFrom: number;
  type: 'profit_based' | 'revenue_based' | 'manual';
  startUnitValue: number;
  interval: Interval;
  maxChangePercent: number;
};
export type SalesPoint = { period: number; revenueCents: number; profitCents: number; poolCents: number };
/** Hate bodlano candle (A61) */
export type Override = { o: number; h: number; l: number; c: number };
export type Period = { start: number; end: number; close: number; capped: boolean; edited?: Override };
/** `startAt`-e unit value `startValue`; tarpor prottek SESH howa period */
export type Series = { startAt: number; startValue: number; periods: Period[] };

const round6 = (v: number) => Math.round(v * 1_000_000) / 1_000_000;

export function buildSeries(input: {
  startsAt: number;
  formulas: Formula[];
  rows: SalesPoint[];
  /** manual formula: period shuru -> oi period sesher value */
  manual?: Map<number, number>;
  /** Admin-er edit: period shuru -> candle. Formula-r hisab-er upore */
  overrides?: Map<number, Override>;
  investorSharePercent: number;
  marginPercent: number | null;
  now: number;
}): Series | null {
  const formulas = [...input.formulas].sort((a, b) => a.effectiveFrom - b.effectiveFrom);
  const first = formulas[0];
  if (!first || input.startsAt > input.now) return null;
  const rows = [...input.rows].sort((a, b) => a.period - b.period);
  const startAt = floorTo(input.startsAt, intervalMs(first.interval));
  const periods: Period[] = [];
  let value = first.startUnitValue;
  let next = 0;
  // Two-pointer: cursor shudhu bare, tai cholti formula-r index-o shudhu samne jay. O(P + F), protita period-e sob formula na
  let fi = 0;

  for (let cursor = startAt; ; ) {
    while (fi + 1 < formulas.length && formulas[fi + 1]!.effectiveFrom <= cursor) fi++;
    const f = formulas[fi]!;
    const width = intervalMs(f.interval);
    const end = floorTo(cursor, width) + width;
    if (end > input.now) break;

    while (next < rows.length && rows[next]!.period < cursor) next++;
    let profit = 0;
    let revenue = 0;
    let pool = 0;
    for (; next < rows.length && rows[next]!.period < end; next++) {
      const row = rows[next]!;
      pool ||= row.poolCents;
      profit += row.profitCents;
      revenue += row.revenueCents;
    }

    let capped = false;
    if (f.type === 'manual') {
      value = input.manual?.get(cursor) ?? value;
    } else if (pool > 0) {
      const earned = f.type === 'profit_based' ? profit : (revenue * (input.marginPercent ?? 0)) / 100;
      const change = (earned * input.investorSharePercent) / 100 / pool;
      const limit = f.maxChangePercent / 100;
      capped = Math.abs(change) > limit;
      value = round6(value * (1 + Math.max(-limit, Math.min(limit, change))));
    }
    const edited = input.overrides?.get(cursor);
    if (edited) {
      value = edited.c;
      capped = false;
    }
    periods.push({ start: cursor, end, close: value, capped, ...(edited ? { edited } : {}) });
    cursor = end;
  }
  return { startAt, startValue: first.startUnitValue, periods };
}

/** `t` porjonto sesh howa shesh period-er value */
export function valueAt(series: Series, t: number): number {
  let low = 0;
  let high = series.periods.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (series.periods[mid]!.end <= t) low = mid + 1;
    else high = mid;
  }
  return low ? series.periods[low - 1]!.close : series.startValue;
}

/** Endpoint 26: range -> candle interval ar sorbochcho koyta (doc 09) */
export const CANDLE_RANGES = {
  '1D': { interval: '1h', max: 24 },
  '7D': { interval: '1h', max: 168 },
  '1M': { interval: '1d', max: 31 },
  '6M': { interval: '1d', max: 183 },
  ALL: { interval: '1d', max: 400 },
} as const;
export type CandleRange = keyof typeof CANDLE_RANGES;

export function candlesFor(series: Series | null, range: CandleRange, now: number) {
  if (!series) return [];
  const { interval, max } = CANDLE_RANGES[range];
  const width = intervalMs(interval);
  const last = floorTo(now, width); // sudhu sesh howa candle
  const candles: { t: number; o: number; h: number; l: number; c: number }[] = [];
  let index = 0;
  for (let t = Math.max(floorTo(series.startAt, width), last - max * width); t < last; t += width) {
    while (index < series.periods.length && series.periods[index]!.end <= t) index++;
    const first = series.periods[index];
    const o = first?.start === t && first.edited ? first.edited.o : valueAt(series, t);
    let h = o;
    let l = o;
    for (let i = index; i < series.periods.length && series.periods[i]!.end <= t + width; i++) {
      const p = series.periods[i]!;
      h = Math.max(h, p.close, p.edited?.h ?? p.close);
      l = Math.min(l, p.close, p.edited?.l ?? p.close);
    }
    candles.push({ t, o, h, l, c: valueAt(series, t + width) });
  }
  return candles;
}

export const HISTORY_MIN_DAYS = 30;
const WINDOW_DAYS = 90;

export type Estimate = { goodCents: bigint; expectedCents: bigint; poorCents: bigint; basis: 'history_90d' | 'company_forecast' };

/**
 * Endpoint 28-er tin ta obostha, fee-r por. 30 diner data thakle shesh 90 diner shob window theke
 * 25th / median / 75th; na hole company forecast. Duto-i na thakle null.
 */
export function estimateReturns(input: {
  series: Series | null;
  plan: Plan;
  lockDays: number;
  amountCents: bigint;
  forecast: { minPercent: number; maxPercent: number } | null;
  now: number;
}): Estimate | null {
  const { series, plan, amountCents, now } = input;
  const payout = (startUnitValue: number, endUnitValue: number) =>
    payoutOf({ amountCents, plan, startUnitValue, endUnitValue }).payoutCents;

  const lastEnd = series?.periods.at(-1)?.end;
  if (series && lastEnd && lastEnd - series.startAt >= HISTORY_MIN_DAYS * DAY_MS) {
    const duration = input.lockDays * DAY_MS;
    // Window-er shuru binary search-e (period `end` onujayi sajano): puro series filter O(P) na, O(log P + W log P)
    const from = now - WINDOW_DAYS * DAY_MS;
    let low = 0;
    let high = series.periods.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (series.periods[mid]!.end <= from) low = mid + 1;
      else high = mid;
    }
    const results = series.periods
      .slice(low)
      .filter((p) => p.end - duration >= series.startAt)
      .map((p) => payout(valueAt(series, p.end - duration), p.close))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    if (results.length) {
      const at = (q: number) => results[Math.round(q * (results.length - 1))]!;
      return { poorCents: at(0.25), expectedCents: at(0.5), goodCents: at(0.75), basis: 'history_90d' };
    }
  }

  if (!input.forecast) return null;
  const { minPercent, maxPercent } = input.forecast;
  const of = (percent: number) => payout(100, Math.max(0, 100 + percent));
  return {
    poorCents: of(minPercent),
    expectedCents: of((minPercent + maxPercent) / 2),
    goodCents: of(maxPercent),
    basis: 'company_forecast',
  };
}
