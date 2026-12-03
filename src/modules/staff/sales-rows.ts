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

/** Ager 30 diner average-er 3 gun-er beshi ba ⅓-er kom. History 5 row-er kom hole bola jay na */
export function unusual(row: { period: Date; revenueCents: number; profitCents: number }, history: { period: Date; revenueCents: bigint; profitCents: bigint }[], factor = 3) {
  const from = row.period.getTime() - 30 * DAY_MS;
  const before = history.filter((h) => h.period.getTime() >= from && h.period < row.period);
  if (before.length < MIN_HISTORY) return null;
  const far = (value: number, pick: (h: (typeof before)[number]) => bigint, what: string) => {
    const average = before.reduce((n, h) => n + Number(pick(h)), 0) / before.length;
    if (average <= 0) return null;
    if (value > average * factor) return `${what} is ${Math.round(value / average)}× the 30-day average.`;
    if (value < average / factor) return `${what} is far under the 30-day average.`;
    return null;
  };
  return far(row.revenueCents, (h) => h.revenueCents, 'Revenue') ?? far(row.profitCents, (h) => h.profitCents, 'Profit');
}

/** Period-er shurute campaign pool-e koto taka chhilo */
async function poolReader(tx: Tx, productId: string) {
  const investments = await tx.listedInvestment.findMany({
    where: { productId },
    select: { amountCents: true, createdAt: true, cancelledAt: true, paidOutAt: true },
  });
  return (at: Date) =>
    investments.reduce(
      (sum, i) => (i.createdAt <= at && !(i.cancelledAt && i.cancelledAt <= at) && !(i.paidOutAt && i.paidOutAt <= at) ? sum + i.amountCents : sum),
      0n,
    );
}

/**
 * Row lekha ar flag (`unusual_value`, `unit_value_capped`). Man bodlale ager release batil.
 * Locked row caller age atkabe (correction chhara).
 */
export async function writeRows(tx: Tx, productId: string, rows: RowWrite[], enteredBy: Prisma.InputJsonObject) {
  if (!rows.length) return [];
  const pool = await poolReader(tx, productId);
  const { unusualValueFactor } = await getRules(tx);
  const existing = new Map((await tx.salesRow.findMany({ where: { productId } })).map((r) => [r.period.getTime(), r]));
  const written: Date[] = [];

  for (const row of [...rows].sort((a, b) => a.period.getTime() - b.period.getTime())) {
    const old = existing.get(row.period.getTime());
    if (old && sameValues(valuesOf(old), row)) continue;
    const data = {
      unitsSold: row.unitsSold,
      revenueCents: BigInt(row.revenueCents),
      profitCents: BigInt(row.profitCents),
      stockInMarket: row.stockInMarket,
      enteredAt: new Date(),
      enteredBy,
      flag: unusual(row, [...existing.values()], unusualValueFactor) ? 'unusual_value' : null,
      releasedAt: null,
      releasedById: null,
    };
    const saved = await tx.salesRow.upsert({
      where: { productId_period: { productId, period: row.period } },
      create: { productId, period: row.period, interval: row.interval, poolCents: pool(row.period), ...data },
      update: data,
    });
    existing.set(row.period.getTime(), saved);
    written.push(row.period);
  }

  // Unit value limit-e kata porle flag
  const product = await tx.listedProduct.findUniqueOrThrow({ where: { id: productId }, include: seriesInclude });
  const series = seriesOf(product, Date.now());
  const capped = written.filter((period) => {
    const row = existing.get(period.getTime())!;
    const width = intervalMs(row.interval as Interval);
    return series?.periods.some((p) => p.capped && p.start < period.getTime() + width && p.end > period.getTime());
  });
  if (capped.length) await tx.salesRow.updateMany({ where: { productId, period: { in: capped }, flag: null }, data: { flag: 'unit_value_capped' } });

  return tx.salesRow.findMany({ where: { productId, period: { in: rows.map((r) => r.period) } }, orderBy: { period: 'asc' } });
}
