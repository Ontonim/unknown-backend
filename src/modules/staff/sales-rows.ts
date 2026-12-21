/** SalesRow-er shape, period-er niyom, flag ar lekha (admin docs 04). Route `sales.ts`-e */
import type { Prisma, SalesRow, UnitValueFormula } from '@prisma/client';
import { centsToNumber } from '../../lib/cents';
import { DAY_MS, intervalMs, type Interval } from '../../lib/unitValue';
import { seriesInclude, seriesOf } from '../browse/series';
import { iso } from '../vestora/core/format';
import { getRules } from '../../lib/settings';

type Tx = Prisma.TransactionClient;

const FLAGS: Record<string, string> = {
  unusual_value: 'Revenue or profit is far from the 30-day average.',
  unit_value_capped: 'The unit value change hit the limit.',
};

export const salesRowDto = (r: SalesRow) => ({
  period: iso(r.period),
  interval: r.interval,
  unitsSold: r.unitsSold,
  revenueCents: centsToNumber(r.revenueCents),
  profitCents: centsToNumber(r.profitCents),
  stockInMarket: r.stockInMarket,
  enteredBy: r.enteredBy,
  enteredAt: iso(r.enteredAt),
  flag: r.flag ? { code: r.flag, message: FLAGS[r.flag] ?? r.flag } : null,
  releasedBy: r.releasedBy,
  releasedAt: r.releasedAt && iso(r.releasedAt),
  lockedAt: r.lockedAt && iso(r.lockedAt),
});

/** `at` shomoye je formula cholche; kono formula na thakle default (1h) */
export function formulaAt(formulas: UnitValueFormula[], at: number): UnitValueFormula | undefined {
  const sorted = [...formulas].sort((a, b) => a.effectiveFrom.getTime() - b.effectiveFrom.getTime());
  return [...sorted].reverse().find((f) => f.effectiveFrom.getTime() <= at) ?? sorted[0];
}
export const intervalAt = (formulas: UnitValueFormula[], at: number) => (formulaAt(formulas, at)?.interval ?? '1h') as Interval;

export type RowValues = { unitsSold: number; revenueCents: number; profitCents: number; stockInMarket: number | null };
export type RowWrite = RowValues & { period: Date; interval: Interval };

export const valuesOf = (r: SalesRow): RowValues => ({
  unitsSold: r.unitsSold,
  revenueCents: Number(r.revenueCents),
  profitCents: Number(r.profitCents),
  stockInMarket: r.stockInMarket,
});

export const sameValues = (a: RowValues, b: RowValues) =>
  a.unitsSold === b.unitsSold && a.revenueCents === b.revenueCents && a.profitCents === b.profitCents && a.stockInMarket === b.stockInMarket;

const MIN_HISTORY = 5;
const WINDOW_MS = 30 * DAY_MS;

/** Sorted `times`-e prothom index jar man >= `t` (lower bound), O(log n) */
function firstAtOrAfter(times: number[], t: number) {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid]! < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

type HistoryRow = { period: Date; revenueCents: bigint; profitCents: bigint };

/**
 * Ager 30 diner average-er 3 gun-er beshi ba ⅓-er kom. History 5 row-er kom hole bola jay na.
 * History ekbar sort kore prefix sum; protita row-er check binary search diye O(log F).
 * Mot O(F log F + N log F), ager protita row-e puro history copy ar filter O(N·F)-er bodole.
 */
export function unusualCheck(history: HistoryRow[]) {
  const sorted = [...history].sort((a, b) => a.period.getTime() - b.period.getTime());
  const times = sorted.map((h) => h.period.getTime());
  const revenue = [0];
  const profit = [0];
  for (const h of sorted) {
    revenue.push(revenue.at(-1)! + Number(h.revenueCents));
    profit.push(profit.at(-1)! + Number(h.profitCents));
  }
  return (row: { period: Date; revenueCents: number; profitCents: number }, factor = 3) => {
    const lo = firstAtOrAfter(times, row.period.getTime() - WINDOW_MS);
    const hi = firstAtOrAfter(times, row.period.getTime());
    const count = hi - lo;
    if (count < MIN_HISTORY) return null;
    const far = (value: number, sums: number[], what: string) => {
      const average = (sums[hi]! - sums[lo]!) / count;
      if (average <= 0) return null;
      if (value > average * factor) return `${what} is ${Math.round(value / average)}× the 30-day average.`;
      if (value < average / factor) return `${what} is far under the 30-day average.`;
      return null;
    };
    return far(row.revenueCents, revenue, 'Revenue') ?? far(row.profitCents, profit, 'Profit');
  };
}

/**
 * Period-er shurute campaign pool-e koto taka chhilo. Investment `[createdAt, shesh)`-e pool-e thake
 * (shesh = cancel ba payout, je age). Shuru ar shesh alada sort kore prefix sum: pool(t) = shuru<=t - shesh<=t.
 * O(I log I) ekbar, tarpor protita row O(log I) (ager row proti shob investment O(N·I)-er bodole).
 */
async function poolReader(tx: Tx, productId: string) {
  const investments = await tx.listedInvestment.findMany({
    where: { productId },
    select: { amountCents: true, createdAt: true, cancelledAt: true, paidOutAt: true },
  });
  const prefix = (events: { t: number; cents: bigint }[]) => {
    events.sort((a, b) => a.t - b.t);
    const sums = [0n];
    for (const e of events) sums.push(sums.at(-1)! + e.cents);
    return { times: events.map((e) => e.t), sums };
  };
  const starts = prefix(investments.map((i) => ({ t: i.createdAt.getTime(), cents: i.amountCents })));
  const ends = prefix(
    investments.flatMap((i) => {
      const end = [i.cancelledAt, i.paidOutAt].flatMap((d) => (d ? [d.getTime()] : []));
      // Shesh shurur age hole-o shurur din dhora: tokhon kokhono pool-e chhilo na (+a - a = 0)
      return end.length ? [{ t: Math.max(Math.min(...end), i.createdAt.getTime()), cents: i.amountCents }] : [];
    }),
  );
  const upTo = (p: { times: number[]; sums: bigint[] }, t: number) => p.sums[firstAtOrAfter(p.times, t + 1)]!;
  return (at: Date) => upTo(starts, at.getTime()) - upTo(ends, at.getTime());
}

/** Ek INSERT-e eto row (Postgres-e unnest array) */
const WRITE_CHUNK = 1000;

/**
 * Row lekha ar flag (`unusual_value`, `unit_value_capped`). Man bodlale ager release batil.
 * Locked row caller age atkabe (correction chhara).
 * Lekha 1000 row-er chunk-e `INSERT ... SELECT unnest ... ON CONFLICT DO UPDATE`: N RTT -> N/1000 RTT.
 * Agee shudhu dorkari history (prothom row-er 30 din age theke) pora hoy, shob row na.
 */
export async function writeRows(tx: Tx, productId: string, rows: RowWrite[], enteredBy: Prisma.InputJsonObject) {
  if (!rows.length) return [];
  // Ek-i period duibar ele shesh-ta (ager loop-er moto)
  const sorted = [...new Map([...rows].sort((a, b) => a.period.getTime() - b.period.getTime()).map((r) => [r.period.getTime(), r])).values()];
  const first = sorted[0]!.period.getTime();
  const last = sorted.at(-1)!.period.getTime();
  const [{ unusualValueFactor }, nearby] = await Promise.all([
    getRules(tx),
    tx.salesRow.findMany({ where: { productId, period: { gte: new Date(first - WINDOW_MS), lte: new Date(last) } } }),
  ]);
  const existing = new Map(nearby.map((r) => [r.period.getTime(), r]));
  const changed = sorted.filter((row) => {
    const old = existing.get(row.period.getTime());
    return !(old && sameValues(valuesOf(old), row));
  });
  if (!changed.length) return tx.salesRow.findMany({ where: { productId, period: { in: rows.map((r) => r.period) } }, orderBy: { period: 'asc' } });

  // Row-er check-e tar ager shob row-er notun man (period krome lekha hoto, tai ager gulo age-i bodlano)
  const history = new Map<number, HistoryRow>(nearby.map((r) => [r.period.getTime(), r]));
  for (const row of changed) history.set(row.period.getTime(), { period: row.period, revenueCents: BigInt(row.revenueCents), profitCents: BigInt(row.profitCents) });
  const isUnusual = unusualCheck([...history.values()]);
  const pool = changed.some((row) => !existing.has(row.period.getTime())) ? await poolReader(tx, productId) : null;

  const now = new Date();
  const by = JSON.stringify(enteredBy);
  for (let i = 0; i < changed.length; i += WRITE_CHUNK) {
    const chunk = changed.slice(i, i + WRITE_CHUNK);
    // Null man '' hoye jay (Postgres array-e), NULLIF diye abar null
    await tx.$executeRaw`
      INSERT INTO sales_rows ("productId", period, "interval", "unitsSold", "revenueCents", "profitCents", "stockInMarket", "poolCents", "enteredAt", "enteredBy", flag, "releasedAt", "releasedById")
      SELECT ${productId}, d.p, d.iv, d.u, d.r, d.pr, NULLIF(d.s, '')::int, d.pl, ${now.toISOString()}::timestamp, ${by}::jsonb, NULLIF(d.f, ''), NULL, NULL
      FROM unnest(
        ${chunk.map((r) => r.period.toISOString())}::text[]::timestamp[], ${chunk.map((r) => r.interval)}::text[], ${chunk.map((r) => r.unitsSold)}::int[],
        ${chunk.map((r) => String(r.revenueCents))}::text[]::bigint[], ${chunk.map((r) => String(r.profitCents))}::text[]::bigint[],
        ${chunk.map((r) => (r.stockInMarket === null ? '' : String(r.stockInMarket)))}::text[],
        ${chunk.map((r) => String(pool ? pool(r.period) : 0n))}::text[]::bigint[],
        ${chunk.map((r) => (isUnusual(r, unusualValueFactor) ? 'unusual_value' : ''))}::text[]
      ) AS d(p, iv, u, r, pr, s, pl, f)
      ON CONFLICT ("productId", period) DO UPDATE SET
        "unitsSold" = EXCLUDED."unitsSold", "revenueCents" = EXCLUDED."revenueCents", "profitCents" = EXCLUDED."profitCents",
        "stockInMarket" = EXCLUDED."stockInMarket", "enteredAt" = EXCLUDED."enteredAt", "enteredBy" = EXCLUDED."enteredBy",
        flag = EXCLUDED.flag, "releasedAt" = NULL, "releasedById" = NULL`;
  }

  // Unit value limit-e kata porle flag. Update-e interval bodlay na (purono row-er), notun row-e row-er
  const product = await tx.listedProduct.findUniqueOrThrow({ where: { id: productId }, include: seriesInclude });
  const series = seriesOf(product, Date.now());
  // Capped period-gulo shomoy krome, eke opore na pore: row-er sathe milte pare shudhu prothom je-ta row-er shurur por shesh hoy.
  // Binary search, tai O(N log S) (ager row proti shob period O(N·S))
  const cappedPeriods = (series?.periods ?? []).filter((p) => p.capped).sort((a, b) => a.start - b.start);
  const cappedEnds = cappedPeriods.map((p) => p.end);
  const capped = changed.flatMap((row) => {
    const period = row.period.getTime();
    const width = intervalMs((existing.get(period)?.interval ?? row.interval) as Interval);
    const hit = cappedPeriods[firstAtOrAfter(cappedEnds, period + 1)];
    return hit && hit.start < period + width ? [row.period] : [];
  });
  if (capped.length) await tx.salesRow.updateMany({ where: { productId, period: { in: capped }, flag: null }, data: { flag: 'unit_value_capped' } });

  return tx.salesRow.findMany({ where: { productId, period: { in: rows.map((r) => r.period) } }, orderBy: { period: 'asc' } });
}
