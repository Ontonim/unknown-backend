/**
 * Published product-er hisab kora data (unit value series, estimate, 30 diner metrics).
 * Sob product ek shathe load kore process memory-te `TTL_MS` rakha hoy (ek shathe onek request = ek load).
 * Ek product bodlale `invalidateCatalog(productId)`: porer request-e shudhu oi product abar load (baki list theke).
 * Company-r moto onek product-er jinish bodlale `invalidateCatalog()`: puro reload.
 * `TTL_MS` por por halka refresh: published list ar campaign (pool, status) DB theke, sales row purono-tai,
 * notun product shudhu load, series notun somoy porjonto abar hisab. Sales row shoho puro load `FULL_RELOAD_MS`-e ekbar,
 * tai onno process (seed, onno instance)-er product/sales bodol `FULL_RELOAD_MS`-er moddhe ashe; campaign `TTL_MS`-e.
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
/** Sales row shoho puro DB load er por por; majhe halka refresh (campaign + published list) */
const FULL_RELOAD_MS = 5 * 60_000;
/** Er cheye purono data kokhono dekhano hoy na: tokhon load-er opekkha */
const MAX_STALE_MS = 5 * 60_000;
/** Ek tane eto product-er series, tarpor event loop chhere deya (onno request atke na) */
const BUILD_CHUNK = 20;
const PLANS: Plan[] = ['high_risk', 'low_risk'];

export type CatalogCampaign = CampaignTimes & { investorCount: number };

export type CatalogProduct = ReturnType<typeof build>;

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

const publishedWhere = (now: number) => ({ publishedAt: { lte: new Date(now) }, campaigns: { some: {} } });

/** DB row (sales row shoho). `ids` dile shudhu oi product (per-product reload), na dile sob */
function fetchRaw(ids?: string[]) {
  return prisma.listedProduct.findMany({
    where: { ...publishedWhere(Date.now()), ...(ids ? { id: { in: ids } } : {}) },
    include: { ...seriesInclude, company: true },
    // Full load = sob product × hourly sales row: JOIN-e sob row JSON hoye ek cell-e ashe (data barle bhari), alada query 7 RTT-i thake.
    // Kom id (per-product reload) hole JOIN: 1 RTT
    relationLoadStrategy: ids ? 'join' : 'query',
  });
}
type Raw = Awaited<ReturnType<typeof fetchRaw>>[number];

/** Ek product-er card/page data, `now` porjonto series. CPU O(P + F + R), P = period, R = sales row */
function build(p: Raw, now: number) {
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
}

/** DB row (series-er jonno) ar tar banano product: halka refresh-e row abar use hoy */
type Snapshot = { raw: Raw[]; products: CatalogProduct[] };
type Entry = { at: number; fullAt: number; snap: Promise<Snapshot> };
let cache: Entry | null = null;
let refreshing: Entry | null = null;
/** `invalidateCatalog(id)`-er product: porer `catalog()`-e shudhu egulo abar load */
const dirty = new Set<string>();

/** Onek product-er series: BUILD_CHUNK por por event loop chhere dey, tai bhari hisab-e onno request atke na */
async function buildAll(raw: Raw[], now: number): Promise<CatalogProduct[]> {
  const products: CatalogProduct[] = [];
  for (let i = 0; i < raw.length; i += BUILD_CHUNK) {
    if (i) await new Promise<void>((resolve) => setImmediate(resolve));
    for (const p of raw.slice(i, i + BUILD_CHUNK)) products.push(build(p, now));
  }
  return products;
}

/** Sales row shoho sob. DB O(C·R) */
async function fullLoad(): Promise<Snapshot> {
  const raw = await fetchRaw();
  return { raw, products: await buildAll(raw, Date.now()) };
}

/**
 * Halka refresh: published list ar shob round-er campaign DB theke (C·round row, sales row na), notun product-er
 * shudhu row load, unpublish hole bad. Baki product-er sales row purono snapshot theke; series notun `now` porjonto.
 * DB O(C + ΔR), CPU O(C·(P + F)).
 */
async function lightRefresh(base: Promise<Snapshot>): Promise<Snapshot> {
  const now = Date.now();
  const [old, live] = await Promise.all([
    base,
    prisma.listedProduct.findMany({ where: publishedWhere(now), select: { id: true, campaigns: seriesInclude.campaigns } }),
  ]);
  const known = new Map(old.raw.map((p) => [p.id, p]));
  const added = live.filter((l) => !known.has(l.id)).map((l) => l.id);
  const fresh = added.length ? await fetchRaw(added) : [];
  const raw = [
    ...live.flatMap((l) => {
      const p = known.get(l.id);
      return p ? [{ ...p, campaigns: l.campaigns }] : [];
    }),
    ...fresh,
  ];
  return { raw, products: await buildAll(raw, now) };
}

/** Purono snapshot theke `ids` bad, taja load jog. O(C + oi product-er sales row) */
async function withFresh(base: Promise<Snapshot>, ids: string[]): Promise<Snapshot> {
  const [old, fresh] = await Promise.all([base, fetchRaw(ids)]);
  const wanted = new Set(ids);
  const now = Date.now();
  return {
    raw: [...old.raw.filter((p) => !wanted.has(p.id)), ...fresh],
    products: [...old.products.filter((p) => !wanted.has(p.id)), ...fresh.map((p) => build(p, now))],
  };
}

/** Notun cache entry; load fail hole porer request abar chesta kore */
function settle(entry: Entry): Entry {
  cache = entry;
  entry.snap.catch((err) => {
    logger.warn({ err }, 'catalog load failed');
    if (cache === entry) cache = null;
  });
  return entry;
}

export async function catalog(): Promise<CatalogProduct[]> {
  if (cache && dirty.size) {
    // `at` purono-tai: TTL-er hisab bodlay na
    settle({ at: cache.at, fullAt: cache.fullAt, snap: withFresh(cache.snap, [...dirty]) });
    dirty.clear();
  }

  const now = Date.now();
  const age = cache ? now - cache.at : Infinity;
  if (cache && age <= TTL_MS) return (await cache.snap).products;

  if (!cache || age > MAX_STALE_MS) {
    dirty.clear();
    return (await settle({ at: now, fullAt: now, snap: fullLoad() }).snap).products;
  }

  // Ektu purono: eta-i dao, pechone ekbar refresh (FULL_RELOAD_MS par hole puro, na hole halka)
  if (!refreshing) {
    const full = now - cache.fullAt > FULL_RELOAD_MS;
    const entry: Entry = { at: now, fullAt: full ? now : cache.fullAt, snap: full ? fullLoad() : lightRefresh(cache.snap) };
    refreshing = entry;
    entry.snap
      .then(() => {
        // Majhe invalidate hole ei load purono, bad
        if (refreshing === entry) cache = entry;
      })
      .catch((err) => logger.warn({ err }, 'catalog refresh failed'))
      .finally(() => {
        if (refreshing === entry) refreshing = null;
      });
  }
  return (await cache.snap).products;
}

/** `productIds` dile shudhu oi product porer bar abar load; na dile puro catalog */
export function invalidateCatalog(productIds?: string | string[]): void {
  refreshing = null;
  if (productIds === undefined || !cache) {
    cache = null;
    dirty.clear();
    return;
  }
  for (const id of [productIds].flat()) dirty.add(id);
}

type CatalogIndex = { products: CatalogProduct[]; bySlug: Map<string, CatalogProduct>; byId: Map<string, CatalogProduct> };
const indexes = new WeakMap<CatalogProduct[], CatalogIndex>();

/** List notun hole ekbar Map banano (O(C)), tarpor protita khoja O(1) */
function indexOf(products: CatalogProduct[]): CatalogIndex {
  let index = indexes.get(products);
  if (!index) {
    index = { products, bySlug: new Map(products.map((p) => [p.slug, p])), byId: new Map(products.map((p) => [p.id, p])) };
    indexes.set(products, index);
  }
  return index;
}

/** Catalog-er slug/id Map */
export async function catalogIndex(): Promise<CatalogIndex> {
  return indexOf(await catalog());
}

/** Invest/cancel-er por sudhu oi campaign-er pool ar investor songkha (sob sales row abar load na kore). Khoja O(1) */
export async function patchCampaign(productId: string, patch: Pick<CatalogCampaign, 'poolCents' | 'investorCount'>) {
  refreshing = null; // cholti background load ei change-er age shuru hote pare: tar answer bad
  if (!cache) return;
  // Load fail `settle`-e log ar cache khali hoy; ekhane shudhu patch bad (invest/cancel-er answer atke na)
  const snap = await cache.snap.catch(() => null);
  const product = snap && indexOf(snap.products).byId.get(productId);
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
