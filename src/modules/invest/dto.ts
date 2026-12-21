/** `Investment` object (doc 01): list, detail, invest ar Home shob jaygay ek-i */
import type { ListedInvestment } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { centsToNumber, CURRENCY } from '../../lib/cents';
import { payoutOf, type Plan } from '../../lib/payout';
import { valueAt, type Series } from '../../lib/unitValue';
import { catalogIndex } from '../browse/catalog';
import { seriesInclude, seriesOf } from '../browse/series';
import { iso } from '../vestora/core/format';

export type ProductView = {
  slug: string;
  name: string;
  imageUrl: string | null;
  companyName: string;
  series: Series | null;
};

export const RUNNING = ['active', 'calculating'] as const;

/** Timer shesh holei investor-er kache "calculating" (job cholar opekkha na) */
export const statusAt = (i: Pick<ListedInvestment, 'status' | 'maturesAt'>, now: Date) =>
  i.status === 'active' && i.maturesAt <= now ? ('calculating' as const) : i.status;

/**
 * Catalog-e na thaka (publish theke sorano) product: puro sales history load bhari, tai catalog-er moto TTL cache.
 * Prottek id-er nijer entry; ek shathe asha request ek-i load-er opekkha kore.
 */
const HIDDEN_TTL_MS = 30_000;
const hidden = new Map<string, { at: number; view: Promise<ProductView | undefined> }>();

async function loadHidden(ids: string[], now: Date): Promise<Map<string, ProductView>> {
  const rows = await prisma.listedProduct.findMany({
    where: { id: { in: ids } },
    include: { ...seriesInclude, company: { select: { name: true } } },
  });
  return new Map(
    rows.map((p) => [p.id, { slug: p.slug, name: p.name, imageUrl: p.imageUrl, companyName: p.company.name, series: seriesOf(p, now.getTime()) }]),
  );
}

/** Product-er naam ar series, catalog (cache) theke. List theke lukano product-er investment-o dekhate hoy */
export async function productViews(ids: string[], now: Date): Promise<Map<string, ProductView>> {
  const wanted = new Set(ids);
  const views = new Map<string, ProductView>();
  if (!wanted.size) return views;
  const { byId } = await catalogIndex();
  for (const id of wanted) {
    const p = byId.get(id);
    if (p) views.set(id, { slug: p.slug, name: p.name, imageUrl: p.imageUrl, companyName: p.company.name, series: p.series });
  }
  const missing = [...wanted].filter((id) => !views.has(id));
  if (!missing.length) return views;

  // Cache-e nai ba purono: ek query-te ek shathe load
  const at = Date.now();
  const stale = missing.filter((id) => {
    const entry = hidden.get(id);
    return !entry || at - entry.at > HIDDEN_TTL_MS;
  });
  if (stale.length) {
    const loading = loadHidden(stale, now);
    for (const id of stale) {
      const entry = { at, view: loading.then((m) => m.get(id)) };
      hidden.set(id, entry);
      entry.view.catch(() => {
        if (hidden.get(id) === entry) hidden.delete(id); // fail hole porer request abar chesta kore
      });
    }
  }
  const found = await Promise.all(missing.map((id) => hidden.get(id)!.view));
  missing.forEach((id, i) => {
    const view = found[i];
    if (view) views.set(id, view);
  });
  return views;
}

export function toInvestment(i: ListedInvestment, product: ProductView, now: Date) {
  const status = statusAt(i, now);
  let startUnitValue = i.startUnitValue;
  let currentUnitValue = i.startUnitValue;
  let currentValueCents = i.amountCents;

  if (status === 'paid_out') {
    currentUnitValue = i.endUnitValue!;
    currentValueCents = i.payoutCents!;
  } else if (i.returnPercent !== null) {
    // Funding round: payout-er age taka ja deya hoyeche tai (lock kora % slot shesh howar age gopon)
  } else if (status !== 'cancelled' && product.series) {
    // Der-e asha sales row-o hisab-e: shuru ar ekhon ek-i series theke
    startUnitValue = valueAt(product.series, i.createdAt.getTime());
    currentUnitValue = valueAt(product.series, Math.min(now.getTime(), i.maturesAt.getTime()));
    // Fee-r age; low risk-e deya takar niche na
    const { profitCents } = payoutOf({ amountCents: i.amountCents, plan: i.plan as Plan, startUnitValue, endUnitValue: currentUnitValue, feePercent: 0 });
    currentValueCents = i.amountCents + profitCents;
  }

  return {
    id: i.id,
    product: { slug: product.slug, name: product.name, imageUrl: product.imageUrl, companyName: product.companyName },
    plan: i.plan,
    lockDays: i.lockDays,
    currency: CURRENCY,
    amountCents: centsToNumber(i.amountCents),
    status,
    autoRenew: i.autoRenew,
    createdAt: iso(i.createdAt),
    maturesAt: iso(i.maturesAt),
    cancellableUntil: iso(i.cancellableUntil),
    startUnitValue,
    currentUnitValue,
    currentValueCents: centsToNumber(currentValueCents),
    result:
      status === 'paid_out'
        ? {
            payoutCents: centsToNumber(i.payoutCents!),
            profitCents: centsToNumber(i.profitCents!),
            transactionFeeCents: centsToNumber(i.transactionFeeCents!),
            endUnitValue: i.endUnitValue!,
            paidOutAt: iso(i.paidOutAt!),
          }
        : null,
    renewedFromId: i.renewedFromId,
    renewedToId: i.renewedToId,
    round: roundView(i, now),
  };
}

/**
 * Funding round investment (admin docs 07, "Round payouts"). Low risk-er % shuru theke jana;
 * high risk slot-er % shudhu slot shesh hole (ba pay hole), tar age `null`.
 */
function roundView(i: ListedInvestment, now: Date) {
  if (i.returnPercent === null) return null;
  const paid = i.status === 'paid_out';
  // Low risk-er ashol % gopon payout porjonto (0016); high risk slot shesh hole
  const known = paid || (i.plan === 'high_risk' && i.status !== 'cancelled' && i.maturesAt <= now);
  return {
    slotHours: i.slotHours,
    returnPercent: known ? i.returnPercent : null,
    resultAt: iso(i.maturesAt),
    // Lav ba loss-er karon: payout-er por
    reason: paid ? i.resultReason : null,
  };
}

/** 47: investor ar admin (A68) ek-i songkha dekhe */
export async function portfolioSummary(userId: string, now: Date) {
  const [running, paid] = await Promise.all([
    prisma.listedInvestment.findMany({ where: { userId, status: { in: [...RUNNING] } } }),
    prisma.listedInvestment.aggregate({ where: { userId, status: 'paid_out' }, _sum: { amountCents: true, payoutCents: true } }),
  ]);
  const items = await toInvestments(running, now);
  return {
    currency: CURRENCY,
    investedNowCents: items.reduce((n, i) => n + i.amountCents, 0),
    currentValueCents: items.reduce((n, i) => n + i.currentValueCents, 0),
    allTimeProfitCents: centsToNumber((paid._sum.payoutCents ?? 0n) - (paid._sum.amountCents ?? 0n)),
  };
}

export async function toInvestments(rows: ListedInvestment[], now: Date) {
  const views = await productViews(rows.map((r) => r.productId), now);
  return rows.map((r) => toInvestment(r, views.get(r.productId)!, now));
}
