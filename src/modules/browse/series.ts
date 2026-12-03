/** Database-er product row theke unit value series. Catalog (browse) ar payout engine ek-i function use kore. */
import type { Prisma } from '@prisma/client';
import { buildSeries, type Interval, type Series } from '../../lib/unitValue';

/** Series banate product-er sathe ja ja lage */
export const seriesInclude = {
  campaigns: { orderBy: { round: 'asc' } },
  formulas: true,
  manual: true,
  overrides: true,
  salesRows: {
    orderBy: { period: 'asc' },
    select: {
      period: true,
      interval: true,
      unitsSold: true,
      revenueCents: true,
      profitCents: true,
      poolCents: true,
      stockInMarket: true,
      enteredAt: true,
      flag: true,
      releasedAt: true,
    },
  },
} satisfies Prisma.ListedProductInclude;

type SeriesSource = {
  investorSharePercent: number;
  marginPercent: number | null;
  campaigns: { startsAt: Date }[];
  formulas: { effectiveFrom: Date; type: 'profit_based' | 'revenue_based' | 'manual'; startUnitValue: number; interval: string; maxChangePercent: number }[];
  manual: { period: Date; value: number }[];
  overrides: { t: Date; o: number; h: number; l: number; c: number }[];
  salesRows: { period: Date; revenueCents: bigint; profitCents: bigint; poolCents: bigint }[];
};

/** Unit value prothom round-er shuru theke. `p.campaigns` round onujayi sajano */
export function seriesOf(p: SeriesSource, now: number): Series | null {
  const first = p.campaigns[0];
  if (!first) return null;
  return buildSeries({
    startsAt: first.startsAt.getTime(),
    formulas: p.formulas.map((f) => ({
      effectiveFrom: f.effectiveFrom.getTime(),
      type: f.type,
      startUnitValue: f.startUnitValue,
      interval: f.interval as Interval,
      maxChangePercent: f.maxChangePercent,
    })),
    rows: p.salesRows.map((r) => ({
      period: r.period.getTime(),
      revenueCents: Number(r.revenueCents),
      profitCents: Number(r.profitCents),
      poolCents: Number(r.poolCents),
    })),
    manual: new Map(p.manual.map((m) => [m.period.getTime(), m.value])),
    overrides: new Map(p.overrides.map((o) => [o.t.getTime(), { o: o.o, h: o.h, l: o.l, c: o.c }])),
    investorSharePercent: p.investorSharePercent,
    marginPercent: p.marginPercent,
    now,
  });
}
