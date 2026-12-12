/**
 * Published product-er hisab kora data (unit value series, estimate, 30 diner metrics).
 * Sob product ek shathe load kore process memory-te `TTL_MS` rakha hoy (ek shathe onek request = ek load).
 * Product/campaign/sales bodlale `invalidateCatalog()`; onno process (seed) bodlale TTL-er moddhe ashe.
 * Product onek hole (hajar+) series DB-te save kora lagbe (Phase 7-er candle lock-er sathe).
 */
import { prisma } from '../../lib/prisma';
import { logger } from '../../lib/logger';
import { centsToNumber } from '../../lib/cents';
import { DAY_MS, estimateReturns, floorTo, intervalMs, type Interval, type Series } from '../../lib/unitValue';
import type { Plan } from '../../lib/payout';
import { iso } from '../vestora/core/format';
import { effectiveStatus, type CampaignTimes } from './campaign';
import { seriesInclude, seriesOf } from './series';
import { publicFileUrl } from '../staff/files';
import { slotTermsOf } from '../invest/round';

const TTL_MS = 30_000;
/** Er cheye purono data kokhono dekhano hoy na: tokhon load-er opekkha */
const MAX_STALE_MS = 5 * 60_000;
const PLANS: Plan[] = ['high_risk', 'low_risk'];

export type CatalogCampaign = CampaignTimes & { investorCount: number };

export type CatalogProduct = Awaited<ReturnType<typeof load>>[number];

const categoryLabel = (id: string) => {
  const words = id.replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};
export { categoryLabel };

/** Card-er estimate: $1,000, shobcheye chhoto plan, fee-r por, percent-e */
function cardEstimate(series: Series | null, plans: Plan[], forecast: { minPercent: number; maxPercent: number } | null, now: number) {
  const plan: Plan = plans.includes('high_risk') ? 'high_risk' : 'low_risk';
  const amountCents = 100_000n;
  const e = estimateReturns({ series, plan, lockDays: plan === 'high_risk' ? 1 : 7, amountCents, forecast, now });
  if (!e) return null;
  const percent = (payout: bigint) => Math.round(Number(payout - amountCents) / 10) / 100;
  return { minPercent: percent(e.poorCents), maxPercent: percent(e.goodCents), basis: e.basis };
}

/**
 * Funding round-er ja investor dekhe (admin docs 03, "Funding rounds").
 * High risk slot-er % gopon: ekhane kokhono na.
 */
function roundInfo(
  p: {
    ownContributionCents: bigint | null;
    returnMinPercent: number | null;
    returnMaxPercent: number | null;
    slotHours: number[];
    slotTerms: Parameters<typeof slotTermsOf>[0];
  },
  c: { workEndsAt: Date | null; payoutAt: Date | null; releasedAt: Date | null },
  plans: Plan[],
) {
  const plan = plans[0] ?? 'low_risk';
  const terms = slotTermsOf(p.slotTerms);
  const hours = plan === 'high_risk' ? [...p.slotHours].sort((a, b) => a - b) : [];
  return {
    model: 'round' as const,
    plan,
    ownContributionCents: p.ownContributionCents === null ? null : centsToNumber(p.ownContributionCents),
    // Low risk: ashol % gopon (0016), investor shudhu range dekhe
    returnRange:
      plan === 'low_risk' && p.returnMinPercent !== null && p.returnMaxPercent !== null
        ? { minPercent: p.returnMinPercent, maxPercent: p.returnMaxPercent }
        : null,
    slotHours: hours,
    // High risk: prottek slot-er estimate x-e; % ar karon gopon
    slots: hours.flatMap((h) => {
      const t = terms[h as keyof typeof terms];
      return t ? [{ slotHours: h, minX: t.minX, maxX: t.maxX }] : [];
    }),
    workEndsAt: c.workEndsAt && iso(c.workEndsAt),
    payoutAt: c.payoutAt && iso(c.payoutAt),
    releasedAt: c.releasedAt && iso(c.releasedAt),
  };
}
export type RoundInfo = ReturnType<typeof roundInfo>;

async function load() {
  const now = Date.now();
  const rows = await prisma.listedProduct.findMany({
    where: { publishedAt: { lte: new Date(now) }, campaigns: { some: {} } },
    include: { ...seriesInclude, company: true },
  });

  return rows.map((p) => {
    const latest = p.campaigns.at(-1)!;
    const campaign: CatalogCampaign = {
      status: latest.status,
      startsAt: latest.startsAt.getTime(),
      endsAt: latest.endsAt.getTime(),
      poolCents: centsToNumber(latest.poolCents),
      targetCapCents: centsToNumber(latest.targetCapCents),
      investorCount: latest.investorCount,
    };
    const plans = PLANS.filter((plan) => p.plans.includes(plan));
    const forecast =
      p.forecastMinPercent === null || p.forecastMaxPercent === null
        ? null
        : { minPercent: p.forecastMinPercent, maxPercent: p.forecastMaxPercent };
    const series = seriesOf(p, now);
    const round = p.fundingModel === 'round';

    const last30 = p.salesRows.filter((r) => r.period.getTime() >= now - 30 * DAY_MS);
    const newest = p.salesRows.at(-1);
    const dataUpdatedAt = p.salesRows.reduce((t, r) => Math.max(t, r.enteredAt.getTime()), 0) || p.publishedAt!.getTime();
    // Late: porer period shesh howar ek interval por-o row na ashle (admin docs 04)
    const width = intervalMs((newest?.interval ?? p.formulas.at(-1)?.interval ?? '1h') as Interval);
    const lastPeriod = newest?.period.getTime() ?? floorTo(p.campaigns[0]!.startsAt.getTime(), width) - width;

    return {
      id: p.id,
      slug: p.slug,
      name: p.name,
      imageUrl: p.imageUrl,
      // Gallery (0016): prothom-ta cover
      images: p.imageFileIds.length ? p.imageFileIds.map(publicFileUrl) : p.imageUrl ? [p.imageUrl] : [],
      category: p.category,
      company: { slug: p.company.slug, name: p.company.name, logoUrl: p.company.logoUrl, countries: p.company.countries },
      companyId: p.companyId,
      plans,
      campaign,
      // Round-e unit value-er estimate nai: `funding` dekhay
      estimate: round ? null : cardEstimate(series, plans, forecast, now),
      funding: round ? roundInfo(p, latest, plans) : null,
      forecast,
      series,
      lateAfter: lastPeriod + 3 * width,
      dataUpdatedAt: iso(new Date(dataUpdatedAt)),
      seriesUpdatedAt: iso(new Date(dataUpdatedAt)),
      metrics: {
        unitsSold30d: newest ? last30.reduce((n, r) => n + r.unitsSold, 0) : null,
        revenue30dCents: newest ? centsToNumber(last30.reduce((n, r) => n + r.revenueCents, 0n)) : null,
        stockInMarket: [...p.salesRows].reverse().find((r) => r.stockInMarket !== null)?.stockInMarket ?? p.stockInMarket,
        marginPercent: p.marginPercent,
        priceCents: p.priceCents === null ? null : centsToNumber(p.priceCents),
      },
      description: p.description,
      investorSharePercent: p.investorSharePercent,
      minInvestmentCents: centsToNumber(p.minInvestmentCents),
      maxInvestmentCents: centsToNumber(p.maxInvestmentCents),
      risks: p.risks,
    };
  });
}

type Entry = { at: number; products: Promise<CatalogProduct[]> };
let cache: Entry | null = null;
let refreshing: Entry | null = null;

export function catalog(): Promise<CatalogProduct[]> {
  const age = cache ? Date.now() - cache.at : Infinity;
  if (cache && age <= TTL_MS) return cache.products;

  if (!cache || age > MAX_STALE_MS) {
    const entry = { at: Date.now(), products: load() };
    cache = entry;
    entry.products.catch(() => {
      if (cache === entry) cache = null; // fail hole porer request abar chesta kore
    });
    return entry.products;
  }

  // Ektu purono: eta-i dao, pechone ekbar notun load
  if (!refreshing) {
    const entry = { at: Date.now(), products: load() };
    refreshing = entry;
    entry.products
      .then(() => {
        // Majhe invalidate hole ei load purono, bad
        if (refreshing === entry) cache = entry;
      })
      .catch((err) => logger.warn({ err }, 'catalog refresh failed'))
      .finally(() => {
        if (refreshing === entry) refreshing = null;
      });
  }
  return cache.products;
}

export const invalidateCatalog = () => {
  cache = null;
  refreshing = null;
};

/** Invest/cancel-er por sudhu oi campaign-er pool ar investor songkha (sob sales row abar load na kore) */
export async function patchCampaign(productId: string, patch: Pick<CatalogCampaign, 'poolCents' | 'investorCount'>) {
  refreshing = null; // cholti background load ei change-er age shuru hote pare: tar answer bad
  const products = await cache?.products.catch(() => null);
  const product = products?.find((p) => p.id === productId);
  if (product) Object.assign(product.campaign, patch);
}

/** `ProductSummary` (doc 01) */
export function toSummary(p: CatalogProduct, watched: boolean, now = Date.now()) {
  return {
    slug: p.slug,
    name: p.name,
    imageUrl: p.imageUrl,
    images: p.images,
    category: p.category,
    company: p.company,
    plans: p.plans,
    estimate: p.estimate,
    funding: p.funding,
    unitsSold30d: p.metrics.unitsSold30d ?? 0,
    campaign: {
      status: effectiveStatus(p.campaign, now),
      currency: 'USD',
      targetCapCents: p.campaign.targetCapCents,
      poolCents: p.campaign.poolCents,
      investorCount: p.campaign.investorCount,
      startsAt: iso(new Date(p.campaign.startsAt)),
      endsAt: iso(new Date(p.campaign.endsAt)),
    },
    watched,
  };
}
