/** 31. CompanyDetail ar 27. Sales: sales row theke (admin docs 04, "What the investor app reads from sales rows") */
import { prisma } from '../../lib/prisma';
import { centsToNumber } from '../../lib/cents';
import { DAY_MS, floorTo } from '../../lib/unitValue';
import { notFoundError } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { isShown } from './campaign';
import { catalog, toSummary, type CatalogProduct } from './catalog';
import { publicTrustOf } from '../staff/trust';

const day = (t: number) => new Date(t).toISOString().slice(0, 10);
const month = (t: number) => new Date(t).toISOString().slice(0, 7);
const monthStart = (now: number, back: number) => {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1);
};
const nextMonth = (t: number) => monthStart(t, -1);

export const SALES_RANGES = ['30D', '6M', '12M'] as const;
export type SalesRange = (typeof SALES_RANGES)[number];

type Row = { period: Date; unitsSold: number; revenueCents: bigint; profitCents: bigint };

/**
 * `from` theke din/mash dhore jog. Prothom data-r age-r khali period bad (launch-er age "0 bikri" dekhano hoy na),
 * majher khali period 0.
 */
function bucket(rows: Row[], from: number, key: (t: number) => string, next: (t: number) => number) {
  const sums = new Map<string, { unitsSold: number; revenue: bigint; profit: bigint }>();
  for (const r of rows) {
    const k = key(r.period.getTime());
    const s = sums.get(k) ?? { unitsSold: 0, revenue: 0n, profit: 0n };
    sums.set(k, { unitsSold: s.unitsSold + r.unitsSold, revenue: s.revenue + r.revenueCents, profit: s.profit + r.profitCents });
  }
  if (!sums.size) return [];
  const keys = [...sums.keys()].sort();
  const points = [];
  for (let t = from; key(t) <= keys.at(-1)!; t = next(t)) {
    const k = key(t);
    if (k < keys[0]!) continue;
    points.push({ period: k, ...(sums.get(k) ?? { unitsSold: 0, revenue: 0n, profit: 0n }) });
  }
  return points;
}

export async function salesSeries(product: CatalogProduct, range: SalesRange, now = Date.now()) {
  const daily = range === '30D';
  const from = daily ? floorTo(now, DAY_MS) - 29 * DAY_MS : monthStart(now, range === '6M' ? 5 : 11);
  const rows = await prisma.salesRow.findMany({
    where: { productId: product.id, period: { gte: new Date(from), lte: new Date(now) } },
    select: { period: true, unitsSold: true, revenueCents: true, profitCents: true },
  });
  // share 4 decimal porjonto: integer-e niye niche round
  const share = BigInt(Math.round(product.investorSharePercent * 10_000));
  return {
    range,
    currency: 'USD',
    interval: daily ? '1d' : '1mo',
    points: bucket(rows, from, daily ? day : month, daily ? (t) => t + DAY_MS : nextMonth).map((p) => ({
      period: p.period,
      unitsSold: p.unitsSold,
      revenueCents: centsToNumber(p.revenue),
      profitCents: centsToNumber(p.profit),
      paidToInvestorsCents: p.profit > 0n ? centsToNumber((p.profit * share) / 1_000_000n) : 0,
    })),
  };
}

/** User chhara company page (shobar ek): `companyDetail` eta cache kore, `watched` pore jog kore */
async function loadCompany(slug: string, now: number) {
  const company = await prisma.listedCompany.findUnique({
    where: { slug },
    include: {
      documents: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
      products: { where: { publishedAt: { lte: new Date(now) } }, select: { id: true, name: true, plans: true, campaigns: true } },
    },
  });
  if (!company) throw notFoundError('We could not find that company.');

  const productIds = company.products.map((p) => p.id);
  const from12m = monthStart(now, 11);
  const [months, [last30], listed, [investors], [paid]] = await Promise.all([
    prisma.$queryRaw<{ month: string; revenue: bigint }[]>`
      SELECT to_char(period, 'YYYY-MM') AS month, SUM("revenueCents")::bigint AS revenue
      FROM sales_rows
      WHERE "productId" = ANY(${productIds}::text[]) AND period >= ${new Date(from12m).toISOString()}::timestamp AND period <= ${new Date(now).toISOString()}::timestamp
      GROUP BY 1`,
    prisma.$queryRaw<{ revenue: bigint; rows: bigint }[]>`
      SELECT COALESCE(SUM("revenueCents"), 0)::bigint AS revenue, COUNT(*)::bigint AS rows
      FROM sales_rows
      WHERE "productId" = ANY(${productIds}::text[]) AND period >= ${new Date(now - 30 * DAY_MS).toISOString()}::timestamp AND period <= ${new Date(now).toISOString()}::timestamp`,
    catalog(),
    // Company-r product-e kono din invest kora alada manush
    prisma.$queryRaw<{ count: bigint }[]>`
      SELECT COUNT(DISTINCT "userId")::bigint AS count FROM listed_investments WHERE "productId" = ANY(${productIds}::text[])`,
    // Fee-r por jeta asolei labh hisebe geche
    prisma.$queryRaw<{ cents: bigint }[]>`
      SELECT COALESCE(SUM(GREATEST("payoutCents" - "amountCents", 0)), 0)::bigint AS cents
      FROM listed_investments WHERE status = 'paid_out' AND "productId" = ANY(${productIds}::text[])`,
  ]);
  const revenueRows = months.map((m) => ({ period: new Date(`${m.month}-01T00:00:00Z`), unitsSold: 0, revenueCents: m.revenue, profitCents: 0n }));
  const mine = listed.filter((p) => p.companyId === company.id);

  const completed = company.products
    .flatMap((p) => p.campaigns.filter((c) => c.status === 'completed' && c.closedAt).map((c) => ({ ...c, productName: p.name, plan: p.plans[0] ?? 'low_risk' })))
    .sort((a, b) => a.closedAt!.getTime() - b.closedAt!.getTime())
    .map((c, i) => ({ ...c, order: i + 1 }));

  return {
    slug: company.slug,
    name: company.name,
    logoUrl: company.logoUrl,
    verified: company.verified,
    category: company.category,
    countries: company.countries,
    foundedYear: company.foundedYear,
    employees: company.employees,
    about: company.about,
    salesChannels: company.salesChannels,
    currency: 'USD',
    valuationCents: company.valuationCents === null ? null : centsToNumber(company.valuationCents),
    dailyRevenueCents: last30!.rows > 0n ? centsToNumber(last30!.revenue / 30n) : null,
    paidToInvestorsCents: centsToNumber(paid!.cents),
    investorCount: Number(investors!.count),
    revenue12m: bucket(revenueRows, from12m, month, nextMonth).map((p) => ({ month: p.period, revenueCents: centsToNumber(p.revenue) })),
    // Company page-e "scheduled"-o dekhay (admin docs 03)
    liveCampaigns: mine.filter((p) => isShown(p.campaign, now)).sort((a, b) => a.campaign.endsAt - b.campaign.endsAt),
    trackRecord: completed
      .filter((c) => c.estimatedPercentAtOpen !== null && c.actualPercent !== null && c.raisedAtCloseCents !== null)
      .reverse()
      .map((c) => ({
        productName: c.productName,
        round: c.order,
        raisedCents: centsToNumber(c.raisedAtCloseCents!),
        estimatedPercent: c.estimatedPercentAtOpen!,
        actualPercent: c.actualPercent!,
        closedAt: iso(c.closedAt!),
      })),
    // Shesh howa funding round (0016): website-er list theke sore ekhane
    pastRounds: completed
      .filter((c) => c.raisedAtCloseCents !== null)
      .reverse()
      .map((c) => ({
        productName: c.productName,
        plan: c.plan,
        raisedCents: centsToNumber(c.raisedAtCloseCents!),
        actualPercent: c.actualPercent,
        closedAt: iso(c.closedAt!),
      })),
    documents: company.documents.map((d) => ({ id: d.id, title: d.title, type: d.type, sizeBytes: d.sizeBytes })),
    following: false, // follow korar endpoint docs-e nai
    // Trust profile (0014): legal, contact, leadership, admin-er verification check. Tax ID kokhono na.
    ...publicTrustOf(company),
  };
}

/**
 * Company page-e ~5 query + catalog: shobar jonno ek-i, tai slug dhore `COMPANY_TTL_MS` process cache
 * (ek shathe onek request = ek load). Na paoa slug cache-e thake na. Admin-er bodol TTL-er moddhe ashe.
 */
const COMPANY_TTL_MS = 30_000;
const companies = new Map<string, { at: number; data: ReturnType<typeof loadCompany> }>();

export async function companyDetail(slug: string, watched: Set<string>, now = Date.now()) {
  let entry = companies.get(slug);
  if (!entry || now - entry.at > COMPANY_TTL_MS) {
    const fresh = { at: now, data: loadCompany(slug, now) };
    companies.set(slug, fresh);
    fresh.data.catch(() => {
      if (companies.get(slug) === fresh) companies.delete(slug);
    });
    entry = fresh;
  }
  const company = await entry.data;
  return { ...company, liveCampaigns: company.liveCampaigns.map((p) => toSummary(p, watched.has(p.id), now)) };
}
