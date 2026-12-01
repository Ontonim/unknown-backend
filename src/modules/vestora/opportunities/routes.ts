/** Endpoint 9-11 (/v1 ar /api, duto-tei: shudhu "ke login kora" alada) */
import { Router, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { prisma } from '../../../lib/prisma';
import { audit } from '../../../lib/audit';
import { cacheGetOrSet } from '../../../lib/cache';
import { ApiError, notFoundError, parse, validationError } from '../core/errors';
import { iso } from '../core/format';
import { limit, noStore } from '../core/http';
import { signedUrl } from '../core/storage';
import { countryName, RISKS, SECTORS } from '../core/validators';
import { DILIGENCE_STAGES } from '../config';
import { catalog, type CatalogItem } from './catalog';

/** Data room kar jonno khule: /v1-e cookie session, /api-te Bearer token */
export type ViewerAuth = {
  /** Public detail page: login na thakle null */
  find: (req: Request) => Promise<{ kycApproved: boolean } | null>;
  /** Download route: login na thakle 401 */
  required: RequestHandler;
  /** `required`-er por */
  current: (req: Request) => { id: string; kycApproved: boolean };
  /** Detail response kon header onujayi alada */
  vary: string;
};

const blankAsUndefined = (v: unknown) => (v === '' ? undefined : v);
const query = <T extends z.ZodType>(s: T) => z.preprocess(blankAsUndefined, s);

const listSchema = z.object({
  status: query(z.enum(['open', 'funded', 'closed'], { error: 'Use open, funded or closed.' }).default('open')),
  sector: query(z.enum([...SECTORS, 'all'], { error: 'Unknown sector.' }).default('all')),
  risk: query(z.enum([...RISKS, 'all'], { error: 'Use moderate, elevated or high.' }).default('all')),
  q: query(z.string().trim().max(100, 'Search text is too long.').optional()),
  sort: query(
    z.enum(['closing', 'funded', 'minimum', 'newest'], { error: 'Use closing, funded, minimum or newest.' }).default('closing'),
  ),
  limit: query(z.coerce.number().int().min(1, 'Use 1 to 100.').max(100, 'Use 1 to 100.').default(20)),
  cursor: query(z.string().max(300).optional()),
});

type Sort = z.output<typeof listSchema>['sort'];

/** Choto key age */
const sortKey: Record<Sort, (i: CatalogItem) => number> = {
  closing: (i) => Date.parse(i.card.closesAt),
  funded: (i) => -(i.card.raisedCents / i.card.targetRaiseCents),
  minimum: (i) => i.card.minInvestmentCents,
  newest: (i) => -Date.parse(i.card.opensAt),
};

const cursorSchema = z.object({ s: z.string(), k: z.number(), i: z.string() });

function decodeCursor(raw: string, sort: Sort) {
  try {
    const c = cursorSchema.parse(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')));
    if (c.s === sort) return c;
  } catch {
    /* niche error */
  }
  throw validationError({ cursor: 'This cursor is not valid. Reload the list.' });
}

const after = (k: number, slug: string, c: { k: number; i: string }) => k > c.k || (k === c.k && slug > c.i);

// 9. GET /opportunities
async function listOpportunities(req: Request, res: Response) {
  const q = parse(listSchema, req.query);
  const all = await catalog();

  // summary: shob open round (filter/page ja-i hok)
  const open = all.filter((i) => i.card.status === 'open');
  const summary = {
    openCount: open.length,
    targetTotalCents: open.reduce((n, i) => n + i.card.targetRaiseCents, 0),
    raisedTotalCents: open.reduce((n, i) => n + i.card.raisedCents, 0),
    investorCount: open.reduce((n, i) => n + i.card.investorCount, 0),
  };

  const needle = q.q?.toLowerCase();
  const key = sortKey[q.sort];
  let rows = all
    .filter(
      ({ card: c }) =>
        c.status === q.status &&
        (q.sector === 'all' || c.sector === q.sector) &&
        (q.risk === 'all' || c.risk === q.risk) &&
        (!needle ||
          [c.name, c.sector, c.city, c.country, countryName(c.country)].some((v) => v.toLowerCase().includes(needle))),
    )
    .map((item) => ({ item, k: key(item) }))
    .sort((a, b) => a.k - b.k || (a.item.card.slug < b.item.card.slug ? -1 : 1));

  if (q.cursor) {
    const c = decodeCursor(q.cursor, q.sort);
    rows = rows.filter((r) => after(r.k, r.item.card.slug, c));
  }
  const page = rows.slice(0, q.limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > page.length && last
      ? Buffer.from(JSON.stringify({ s: q.sort, k: last.k, i: last.item.card.slug })).toString('base64url')
      : null;

  res.set('Cache-Control', 'public, max-age=5');
  res.json({ summary, data: page.map((r) => r.item.card), nextCursor });
}

async function findPublished(slug: string): Promise<CatalogItem> {
  const item = (await catalog()).find((i) => i.card.slug === slug);
  if (!item) throw notFoundError('We could not find that opportunity.');
  return item;
}

async function loadDetail(id: string) {
  const o = await prisma.vOpportunity.findUniqueOrThrow({
    where: { id },
    include: {
      quarterlyRevenue: { orderBy: { period: 'asc' } },
      diligence: true,
      documents: { orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] },
    },
  });
  const stageOrder = (s: string) => DILIGENCE_STAGES.findIndex((d) => d.stage === s);
  return {
    founded: o.founded,
    employees: o.employees,
    overview: o.overview,
    highlights: o.highlights,
    risks: o.risks,
    useOfFunds: o.useOfFunds,
    financials: o.financials,
    quarterlyRevenue: o.quarterlyRevenue.map((q) => ({
      period: q.period,
      revenueCents: Number(q.revenueCents),
      audited: q.audited,
    })),
    diligence: o.diligence
      .sort((a, b) => stageOrder(a.stage) - stageOrder(b.stage))
      .map((d) => ({ stage: d.stage, result: d.result, completedAt: d.completedAt ? iso(d.completedAt) : null })),
    documents: o.documents.map((d) => ({ id: d.id, title: d.title, type: d.type, sizeBytes: d.sizeBytes })),
  };
}

export function createOpportunitiesRouter(auth: ViewerAuth): Router {
  const router = Router();
  const downloadLimit = limit('download', 60, 600, (req) => auth.current(req).id);

  router.get('/', listOpportunities);

  // 10. GET /opportunities/{slug}  (public; document unlock = KYC approved)
  router.get('/:slug', async (req, res) => {
    const item = await findPublished(String(req.params.slug));
    const [{ data: detail }, viewer] = await Promise.all([
      cacheGetOrSet(`vs:opp:${item.id}`, 30, () => loadDetail(item.id)),
      auth.find(req),
    ]);
    const locked = !viewer?.kycApproved;
    // User onujayi alada, tai shared cache-e rakha jabe na
    res.set({ 'Cache-Control': 'private, no-cache', Vary: auth.vary });
    res.json({ ...item.card, ...detail, documents: detail.documents.map((d) => ({ ...d, locked })) });
  });

  // 11. GET /opportunities/{slug}/documents/{documentId}
  router.get('/:slug/documents/:documentId', noStore, auth.required, downloadLimit, async (req, res) => {
    const viewer = auth.current(req);
    if (!viewer.kycApproved) {
      throw new ApiError(403, 'kyc_required', 'Complete your identity check to open the data room.');
    }
    await sendDocumentLink(req, res, viewer.id);
  });

  return router;
}

async function sendDocumentLink(req: Request, res: Response, viewerId: string) {
  const item = await findPublished(String(req.params.slug));
  const doc = await prisma.vDocument.findFirst({
    where: { id: String(req.params.documentId), opportunityId: item.id },
  });
  if (!doc) throw notFoundError('We could not find that document.');

  const link = signedUrl(doc.storageKey, `${doc.title.replace(/[^\p{L}\p{N} ._-]/gu, '')}.${doc.type}`);
  // Audit trail: ke, kon document, kokhon
  await audit(prisma, {
    actorId: viewerId,
    action: 'VESTORA_DOCUMENT_ACCESS',
    entity: 'VDocument',
    entityId: doc.id,
    meta: { opportunity: item.card.slug, title: doc.title, expiresAt: iso(link.expiresAt) },
    ip: req.ip,
  });
  res.json({ url: link.url, expiresAt: iso(link.expiresAt) });
}
