/**
 * Browse (docs/backend-docs/04-browse.md, endpoint 24-27, 29-33). `/api`-er niche mount.
 * Product/company porte login lage na (`watched` shudhu login thakle true); watchlist, Home, document, prosno-te lage.
 * Ei router `/api`-te mount, tai router-level middleware nai: shob kichu route-e.
 */
import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { clockNow } from '../../lib/clock';
import { cursorPageQuery, decodeCursor, pageOf } from '../../lib/pagination';
import { CANDLE_RANGES, candlesFor, type CandleRange } from '../../lib/unitValue';
import { authenticate, findUser, requireRole } from '../../middleware/auth';
import { RUNNING, toInvestments } from '../invest/dto';
import { makeLimiter } from '../../middleware/rateLimit';
import { ApiError, notFoundError, parse } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { signedUrl } from '../vestora/core/storage';
import { countryField } from '../vestora/core/validators';
import { effectiveStatus, isShown, spaceLeftCents } from './campaign';
import { catalog, catalogIndex, categoryLabel, toSummary, type CatalogProduct } from './catalog';
import { companyDetail, SALES_RANGES, salesSeries } from './company';

export const browseRouter = Router();

const privateCache: RequestHandler = (_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
};
const investor = [authenticate, requireRole('USER')];

const blank = (v: unknown) => (v === '' ? undefined : v);
const optional = <T extends z.ZodType>(s: T) => z.preprocess(blank, s.optional());

async function findProduct(req: Request): Promise<CatalogProduct> {
  const product = (await catalogIndex()).bySlug.get(String(req.params.slug));
  if (!product) throw notFoundError('We could not find that product.');
  return product;
}

/** Login kora investor-er save kora product-er id. `authenticate` agei cholle user abar resolve kora hoy na */
async function watchedIds(req: Request): Promise<Set<string>> {
  const user = req.auth ?? (await findUser(req));
  if (!user) return new Set();
  const rows = await prisma.watchlistItem.findMany({ where: { userId: user.id }, select: { productId: true } });
  return new Set(rows.map((r) => r.productId));
}

/* --------------------------------- 24. list --------------------------------- */

const SORTS = ['ending_soon', 'highest_estimate', 'most_funded', 'newest'] as const;
type Sort = (typeof SORTS)[number];
/** Choto key age */
const sortKey: Record<Sort, (p: CatalogProduct) => number> = {
  ending_soon: (p) => p.campaign.endsAt,
  highest_estimate: (p) => (p.estimate ? -p.estimate.maxPercent : Number.MAX_SAFE_INTEGER),
  most_funded: (p) => -(p.campaign.poolCents / p.campaign.targetCapCents),
  newest: (p) => -p.campaign.startsAt,
};

const listQuery = cursorPageQuery.extend({
  q: optional(z.string().trim().max(100, 'Search text is too long.')),
  category: optional(z.string().max(60)),
  country: optional(countryField),
  plan: optional(z.enum(['high_risk', 'low_risk'], { error: 'Use high_risk or low_risk.' })),
  sort: z.preprocess(blank, z.enum(SORTS, { error: 'Unknown sort.' }).default('ending_soon')),
});
const listCursor = z.object({ s: z.string(), k: z.number(), i: z.string() });

const counted = (values: string[]) => {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1));
};

browseRouter.get('/products', privateCache, async (req, res) => {
  const q = parse(listQuery, req.query);
  const now = Date.now();
  const needle = q.q?.toLowerCase();
  // category ar country chhara baki filter
  const base = (await catalog()).filter(
    (p) =>
      // Coming soon, live ar payout baki thaka round (0016)
      isShown(p.campaign, now) &&
      (!q.plan || p.plans.includes(q.plan)) &&
      (!needle || [p.name, p.company.name, categoryLabel(p.category), p.category].some((v) => v.toLowerCase().includes(needle))),
  );
  const inCategory = (p: CatalogProduct) => !q.category || p.category === q.category;
  const inCountry = (p: CatalogProduct) => !q.country || p.company.countries.includes(q.country);

  const key = sortKey[q.sort];
  let rows = base
    .filter((p) => inCategory(p) && inCountry(p))
    .map((p) => ({ p, k: key(p) }))
    .sort((a, b) => a.k - b.k || (a.p.slug < b.p.slug ? -1 : 1));
  if (q.cursor) {
    const c = decodeCursor(q.cursor, listCursor.refine((v) => v.s === q.sort));
    rows = rows.filter((r) => r.k > c.k || (r.k === c.k && r.p.slug > c.i));
  }
  const page = pageOf(rows, q.limit, (r) => ({ s: q.sort, k: r.k, i: r.p.slug }));
  const watched = await watchedIds(req);

  res.json({
    data: page.data.map((r) => toSummary(r.p, watched.has(r.p.id), now)),
    nextCursor: page.nextCursor,
    // Protita facet nijer filter chhara baki sob filter mene gone
    facets: {
      categories: counted(base.filter(inCountry).map((p) => p.category)).map(([id, count]) => ({ id, label: categoryLabel(id), count })),
      countries: counted(base.filter(inCategory).flatMap((p) => p.company.countries)).map(([code, count]) => ({ code, count })),
    },
  });
});

/* ------------------------------- 25. detail ------------------------------- */

const documentDto = (d: { id: string; title: string; type: string; sizeBytes: number }) => ({
  id: d.id,
  title: d.title,
  type: d.type,
  sizeBytes: d.sizeBytes,
});

browseRouter.get('/products/:slug', privateCache, async (req, res) => {
  const p = await findProduct(req);
  const now = Date.now();
  const [watched, documents] = await Promise.all([
    watchedIds(req),
    prisma.listedDocument.findMany({ where: { productId: p.id }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] }),
  ]);
  res.json({
    ...toSummary(p, watched.has(p.id), now),
    description: p.description,
    metrics: { currency: 'USD', ...p.metrics },
    investorSharePercent: p.investorSharePercent,
    limits: {
      minInvestmentCents: p.minInvestmentCents,
      maxInvestmentCents: p.maxInvestmentCents,
      spaceLeftCents: spaceLeftCents(p.campaign),
    },
    risks: p.risks,
    documents: documents.map(documentDto),
    dataUpdatedAt: p.dataUpdatedAt,
    live: now <= p.lateAfter,
  });
});

// 25a
browseRouter.get('/products/:slug/documents/:id', ...investor, async (req, res) => {
  const p = await findProduct(req);
  const doc = await prisma.listedDocument.findFirst({ where: { id: String(req.params.id), productId: p.id } });
  if (!doc) throw notFoundError('We could not find that document.');
  const link = signedUrl(doc.storageKey, `${doc.title.replace(/[^\p{L}\p{N} ._-]/gu, '')}.${doc.type}`);
  res.json({ url: link.url, expiresAt: iso(link.expiresAt) });
});

/* --------------------------- 26, 27. chart data --------------------------- */

const candleQuery = z.object({
  range: z.preprocess(blank, z.enum(Object.keys(CANDLE_RANGES) as [CandleRange, ...CandleRange[]], { error: 'Use 1D, 7D, 1M, 6M or ALL.' }).default('1M')),
});

browseRouter.get('/products/:slug/unit-value', privateCache, async (req, res) => {
  const { range } = parse(candleQuery, req.query);
  const p = await findProduct(req);
  res.json({
    range,
    interval: CANDLE_RANGES[range].interval,
    candles: candlesFor(p.series, range, Date.now()).map((c) => ({ ...c, t: iso(new Date(c.t)) })),
    updatedAt: p.seriesUpdatedAt,
  });
});

const salesQuery = z.object({ range: z.preprocess(blank, z.enum(SALES_RANGES, { error: 'Use 30D, 6M or 12M.' }).default('30D')) });

browseRouter.get('/products/:slug/sales', privateCache, async (req, res) => {
  const { range } = parse(salesQuery, req.query);
  res.json(await salesSeries(await findProduct(req), range));
});

/* ------------------------- 29, 30. updates, prosno ------------------------- */

const timeCursor = z.object({ at: z.iso.datetime(), id: z.string() });

browseRouter.get('/products/:slug/updates', privateCache, async (req, res) => {
  const q = parse(cursorPageQuery, req.query);
  const p = await findProduct(req);
  const after = q.cursor ? decodeCursor(q.cursor, timeCursor) : null;
  const rows = await prisma.listingUpdate.findMany({
    where: {
      productId: p.id,
      hiddenAt: null,
      ...(after ? { OR: [{ postedAt: { lt: new Date(after.at) } }, { postedAt: new Date(after.at), id: { lt: after.id } }] } : {}),
    },
    orderBy: [{ postedAt: 'desc' }, { id: 'desc' }],
    take: q.limit + 1,
  });
  const page = pageOf(rows, q.limit, (u) => ({ at: u.postedAt.toISOString(), id: u.id }));
  res.json({
    data: page.data.map((u) => ({ id: u.id, title: u.title, body: u.body, postedAt: iso(u.postedAt), editedAt: u.editedAt && iso(u.editedAt) })),
    nextCursor: page.nextCursor,
  });
});

type QuestionRow = Awaited<ReturnType<typeof prisma.listingQuestion.findMany>>[number];
const toQuestion = (q: QuestionRow) => ({
  id: q.id,
  body: q.body,
  askedBy: q.askedBy,
  askedAt: iso(q.askedAt),
  answer:
    q.answerBody && q.answeredAt && !q.answerHiddenAt
      ? { body: q.answerBody, answeredAt: iso(q.answeredAt), editedAt: q.answerEditedAt && iso(q.answerEditedAt) }
      : null,
});

browseRouter.get('/products/:slug/questions', privateCache, async (req, res) => {
  const q = parse(cursorPageQuery, req.query);
  const p = await findProduct(req);
  const after = q.cursor ? decodeCursor(q.cursor, timeCursor) : null;
  const rows = await prisma.listingQuestion.findMany({
    where: {
      productId: p.id,
      hiddenAt: null,
      ...(after ? { OR: [{ askedAt: { lt: new Date(after.at) } }, { askedAt: new Date(after.at), id: { lt: after.id } }] } : {}),
    },
    orderBy: [{ askedAt: 'desc' }, { id: 'desc' }],
    take: q.limit + 1,
  });
  const page = pageOf(rows, q.limit, (x) => ({ at: x.askedAt.toISOString(), id: x.id }));
  res.json({ data: page.data.map(toQuestion), nextCursor: page.nextCursor });
});

const questionLimit = makeLimiter({
  prefix: 'question',
  points: 10,
  durationSec: 3600,
  key: (req) => req.auth!.id,
  message: 'You have asked many questions. Try again later.',
});
const BODY_MESSAGE = 'Write 10 to 1,000 characters.';
const questionBody = z.object({ body: z.string({ error: BODY_MESSAGE }).trim().min(10, BODY_MESSAGE).max(1000, BODY_MESSAGE) });

/** "Amina Rahman" -> "Amina R." Puro naam kokhono na */
function shortName(fullName: string) {
  const [first, ...rest] = fullName.trim().split(/\s+/);
  const last = rest.at(-1);
  return last ? `${first} ${[...last][0]!.toUpperCase()}.` : first!;
}

browseRouter.post('/products/:slug/questions', ...investor, questionLimit, async (req, res) => {
  if (req.auth!.kycStatus !== 'approved') {
    throw new ApiError(403, 'kyc_required', 'Complete your identity check to ask a question.');
  }
  const { body } = parse(questionBody, req.body);
  const p = await findProduct(req);
  const check = await prisma.kycCheck.findUnique({ where: { userId: req.auth!.id }, select: { fullName: true } });
  const created = await prisma.listingQuestion.create({
    data: { productId: p.id, userId: req.auth!.id, body, askedBy: check?.fullName ? shortName(check.fullName) : req.auth!.username },
  });
  res.status(201).json(toQuestion(created));
});

/* -------------------------------- 31. company ------------------------------- */

browseRouter.get('/companies/:slug', privateCache, async (req, res) => {
  res.json(await companyDetail(String(req.params.slug), await watchedIds(req)));
});

/* ------------------------------ 32. watchlist ------------------------------ */

browseRouter.put('/watchlist/:slug', ...investor, async (req, res) => {
  const p = await findProduct(req);
  const key = { userId: req.auth!.id, productId: p.id };
  // Dubar save error na; prothom save-er somoy-i thake
  await prisma.watchlistItem.createMany({ data: [key], skipDuplicates: true });
  res.status(204).end();
});

browseRouter.delete('/watchlist/:slug', ...investor, async (req, res) => {
  const p = await findProduct(req);
  await prisma.watchlistItem.deleteMany({ where: { userId: req.auth!.id, productId: p.id } });
  res.status(204).end();
});

const watchCursor = z.object({ at: z.iso.datetime(), id: z.string() });

browseRouter.get('/watchlist', ...investor, async (req, res) => {
  const q = parse(cursorPageQuery, req.query);
  const after = q.cursor ? decodeCursor(q.cursor, watchCursor) : null;
  const { byId } = await catalogIndex();
  // Notun save age. Keyset cursor, tai majhe save/remove holeo ek product dui page-e ashe na
  const rows = await prisma.watchlistItem.findMany({
    where: {
      userId: req.auth!.id,
      productId: { in: [...byId.keys()] },
      ...(after ? { OR: [{ createdAt: { lt: new Date(after.at) } }, { createdAt: new Date(after.at), productId: { lt: after.id } }] } : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { productId: 'desc' }],
    take: q.limit + 1,
  });
  const page = pageOf(rows, q.limit, (w) => ({ at: w.createdAt.toISOString(), id: w.productId }));
  res.json({ data: page.data.map((w) => toSummary(byId.get(w.productId)!, true)), nextCursor: page.nextCursor });
});

/* --------------------------------- 33. home -------------------------------- */

browseRouter.get('/home', ...investor, async (req, res) => {
  const now = Date.now();
  const running = { userId: req.auth!.id, status: { in: [...RUNNING] } };
  const [watched, soon, invested] = await Promise.all([
    watchedIds(req),
    prisma.listedInvestment.findMany({ where: running, orderBy: [{ maturesAt: 'asc' }, { id: 'asc' }], take: 2 }),
    prisma.listedInvestment.findMany({ where: running, distinct: ['productId'], select: { productId: true } }),
  ]);
  const mine = new Set(invested.map((i) => i.productId));
  res.json({
    returningSoon: await toInvestments(soon, await clockNow()),
    // Je product-e running investment ache seta suggest hoy na
    suggested: (await catalog())
      .filter((p) => !mine.has(p.id) && effectiveStatus(p.campaign, now) === 'live' && spaceLeftCents(p.campaign) > 0)
      .sort((a, b) => a.campaign.endsAt - b.campaign.endsAt || (a.slug < b.slug ? -1 : 1))
      .slice(0, 6)
      .map((p) => toSummary(p, watched.has(p.id), now)),
  });
});
