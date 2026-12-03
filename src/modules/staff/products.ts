/** Product create, edit, review: admin docs 03, A34-A41 */
import { Router, type Request } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { clockNow } from '../../lib/clock';
import { centsToNumber } from '../../lib/cents';
import { floorTo, HOUR_MS } from '../../lib/unitValue';
import { effectiveStatus } from '../browse/campaign';
import { invalidateCatalog } from '../browse/catalog';
import { RUNNING } from '../invest/dto';
import { timesOf } from '../invest/service';
import { ApiError, notFoundError, parse, validationError } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { freeSlug } from './companies';
import { actorOf, can, diff, isAdmin, mailOwners, offsetOf, page, permit, reasonField, record, tableQuery, type Change } from './core';
import { ownFiles, publicFileUrl } from './files';

type Tx = Prisma.TransactionClient;

export const productInclude = {
  company: { select: { id: true, slug: true, name: true, status: true } },
  campaigns: { orderBy: { round: 'asc' as const } },
  documents: { orderBy: [{ sortOrder: 'asc' as const }, { id: 'asc' as const }] },
};
export type FullProduct = Prisma.ListedProductGetPayload<{ include: typeof productInclude }>;

/** Company route-e `companyId` session theke; onno company-r product = 404 */
export async function findProduct(db: Tx | typeof prisma, key: string, companyId?: string): Promise<FullProduct> {
  const product = await db.listedProduct.findFirst({
    where: { OR: [{ id: key }, { slug: key }], companyId },
    include: productInclude,
  });
  if (!product) throw notFoundError('We could not find that product.');
  return normalize(product);
}

/** Admin app-er age publish howa (seed) product: `publishedAt` ache mane approved */
const normalize = <P extends { publishedAt: Date | null; reviewStatus: string }>(p: P): P =>
  p.publishedAt && p.reviewStatus === 'draft' ? { ...p, reviewStatus: 'approved' } : p;

export const companyIdOf = (req: Request) => req.company?.id;
export const productOf = (req: Request) => findProduct(prisma, String(req.params.id), companyIdOf(req));

/** Purono product-e riskIds nai: thikana hisebe index */
export const risksOf = (p: { id: string; risks: string[]; riskIds: string[] }) =>
  p.risks.map((text, i) => ({ id: p.riskIds[i] ?? `rsk_${p.id.slice(0, 8)}_${i}`, text }));
export const newRiskId = () => `rsk_${randomUUID().slice(0, 12)}`;

type Proposed = { targetCapCents?: number | null; startsAt?: string | null; endsAt?: string | null };
export const proposedOf = (p: { proposed: Prisma.JsonValue }) => (p.proposed ?? {}) as Proposed;

export async function productDtos(products: FullProduct[]) {
  const now = await clockNow();
  const ids = products.map((p) => p.id);
  const campaignIds = products.flatMap((p) => p.campaigns.at(-1)?.id ?? []);
  const [running, autoRenew, watchers, pauses, requests] = await Promise.all([
    prisma.listedInvestment.groupBy({ by: ['productId'], where: { productId: { in: ids }, status: { in: [...RUNNING] } }, _sum: { amountCents: true }, _count: true }),
    prisma.listedInvestment.groupBy({ by: ['productId'], where: { productId: { in: ids }, status: { in: [...RUNNING] }, autoRenew: true }, _count: true }),
    prisma.watchlistItem.groupBy({ by: ['productId'], where: { productId: { in: ids } }, _count: true }),
    prisma.auditLog.groupBy({
      by: ['entityId'],
      where: { action: 'campaign.pause', entityId: { in: campaignIds }, createdAt: { gt: new Date(Date.now() - 30 * 86_400_000) } },
      _count: true,
    }),
    prisma.changeRequest.findMany({ where: { productId: { in: ids }, status: 'pending' }, select: { id: true, type: true, status: true, productId: true } }),
  ]);

  return products.map((p) => {
    const c = p.reviewStatus === 'approved' ? p.campaigns.at(-1) : undefined;
    const run = running.find((r) => r.productId === p.id);
    const proposed = proposedOf(p);
    return {
      id: p.id,
      slug: p.slug,
      company: { id: p.company.id, slug: p.company.slug, name: p.company.name },
      reviewStatus: p.reviewStatus,
      name: p.name,
      imageFileId: p.imageFileId,
      imageUrl: p.imageUrl,
      category: p.category,
      description: p.description,
      plans: p.plans,
      investorSharePercent: p.investorSharePercent,
      limits: { minInvestmentCents: centsToNumber(p.minInvestmentCents), maxInvestmentCents: centsToNumber(p.maxInvestmentCents) },
      forecast: p.forecastMinPercent === null || p.forecastMaxPercent === null ? null : { minPercent: p.forecastMinPercent, maxPercent: p.forecastMaxPercent },
      metrics: {
        priceCents: p.priceCents === null ? null : centsToNumber(p.priceCents),
        marginPercent: p.marginPercent,
        stockInMarket: p.stockInMarket,
      },
      risks: risksOf(p),
      documents: p.documents.map((d) => ({ fileId: d.fileId ?? d.id, title: d.title })),
      campaign: c
        ? {
            status: effectiveStatus(timesOf(c), now.getTime()),
            currency: 'USD',
            targetCapCents: centsToNumber(c.targetCapCents),
            poolCents: centsToNumber(c.poolCents),
            investorCount: c.investorCount,
            startsAt: iso(c.startsAt),
            endsAt: iso(c.endsAt),
            runningCents: Number(run?._sum.amountCents ?? 0n),
            runningCount: run?._count ?? 0,
            autoRenewCount: autoRenew.find((r) => r.productId === p.id)?._count ?? 0,
            watcherCount: watchers.find((r) => r.productId === p.id)?._count ?? 0,
            pausedAt: c.status === 'paused' && c.pausedAt ? iso(c.pausedAt) : null,
            pausedBy: c.status === 'paused' ? c.pausedBy : null,
            pauseReason: c.status === 'paused' ? c.pauseReason : null,
            pausesLast30Days: pauses.find((r) => r.entityId === c.id)?._count ?? 0,
          }
        : null,
      // Approve-er age `campaign` null; draft-e deya man gulo ekhane
      proposedCampaign: c ? null : { targetCapCents: proposed.targetCapCents ?? null, startsAt: proposed.startsAt ?? null, endsAt: proposed.endsAt ?? null },
      reviewComments: p.reviewComments ?? [],
      openRequests: requests.filter((r) => r.productId === p.id).map(({ productId: _p, ...r }) => r),
      submittedAt: p.submittedAt && iso(p.submittedAt),
      approvedAt: p.approvedAt && iso(p.approvedAt),
      createdAt: iso(p.createdAt),
    };
  });
}

export const productDto = async (id: string) => (await productDtos([await findProduct(prisma, id)]))[0]!;

/* ---------------------------------- fields -------------------------------- */

const text = (max: number) => z.string().trim().max(max);
const when = z.iso.datetime({ offset: true, error: 'Enter a date and time.' });
const money = z.number().int().min(0).max(1_000_000_000_000);
const percent = z.number().min(-100).max(10_000);

export const productFields = z.object({
  name: text(120).min(2, 'Enter the product name.'),
  imageFileId: z.string().max(100).nullable(),
  category: text(60),
  description: text(5000),
  plans: z.array(z.enum(['high_risk', 'low_risk'])).max(2),
  investorSharePercent: z.number().min(1, 'Between 1 and 100.').max(100, 'Between 1 and 100.'),
  limits: z.object({ minInvestmentCents: money, maxInvestmentCents: money }).partial(),
  forecast: z.object({ minPercent: percent, maxPercent: percent }).nullable(),
  metrics: z.object({ priceCents: money.nullable(), marginPercent: percent.nullable(), stockInMarket: z.number().int().min(0).max(1_000_000_000).nullable() }).partial(),
  risks: z.array(z.object({ id: z.string().max(60).optional(), text: text(500).min(1, 'Write the risk.') })).max(30),
  documents: z.array(z.object({ fileId: z.string().max(100), title: text(120).min(1, 'Name the document.') })).max(20),
  campaign: z.object({ targetCapCents: money.nullable(), startsAt: when.nullable(), endsAt: when.nullable() }).partial(),
});
export type ProductInput = Partial<z.output<typeof productFields>>;

/** Approve howa product-e ei gulo `change_terms` chhara bodlay na (A37) */
export const GATED = [
  'name', 'category', 'plans', 'investorSharePercent',
  'limits.minInvestmentCents', 'limits.maxInvestmentCents', 'forecast.minPercent', 'forecast.maxPercent',
  'campaign.targetCapCents', 'campaign.startsAt', 'campaign.endsAt',
] as const;
export type GatedPath = (typeof GATED)[number];

/** Product-er ekhonkar man, path diye */
export function gatedValues(p: FullProduct): Record<GatedPath, unknown> {
  const c = p.campaigns.at(-1);
  const proposed = proposedOf(p);
  return {
    name: p.name,
    category: p.category,
    plans: p.plans,
    investorSharePercent: p.investorSharePercent,
    'limits.minInvestmentCents': Number(p.minInvestmentCents),
    'limits.maxInvestmentCents': Number(p.maxInvestmentCents),
    'forecast.minPercent': p.forecastMinPercent,
    'forecast.maxPercent': p.forecastMaxPercent,
    'campaign.targetCapCents': c ? Number(c.targetCapCents) : (proposed.targetCapCents ?? null),
    'campaign.startsAt': c ? iso(c.startsAt) : (proposed.startsAt ?? null),
    'campaign.endsAt': c ? iso(c.endsAt) : (proposed.endsAt ?? null),
  };
}

/** PATCH body-r gated ongsho path-map-e, ar shudhu ja shotti bodlacche */
export function gatedChanges(p: FullProduct, input: ProductInput): Record<string, unknown> {
  const given: Record<string, unknown> = {
    name: input.name,
    category: input.category,
    plans: input.plans,
    investorSharePercent: input.investorSharePercent,
    'limits.minInvestmentCents': input.limits?.minInvestmentCents,
    'limits.maxInvestmentCents': input.limits?.maxInvestmentCents,
    'forecast.minPercent': input.forecast === null ? null : input.forecast?.minPercent,
    'forecast.maxPercent': input.forecast === null ? null : input.forecast?.maxPercent,
    'campaign.targetCapCents': input.campaign?.targetCapCents,
    'campaign.startsAt': input.campaign?.startsAt,
    'campaign.endsAt': input.campaign?.endsAt,
  };
  const current = gatedValues(p);
  const norm = (k: string, v: unknown) => (k.endsWith('At') && typeof v === 'string' ? Date.parse(v) : JSON.stringify(v));
  return Object.fromEntries(
    Object.entries(given).filter(([k, v]) => v !== undefined && norm(k, v) !== norm(k, current[k as GatedPath])),
  );
}

/** Approve howa product-er term: `{path: value}` check kore product ar campaign-e boshay */
export async function applyTerms(tx: Tx, productId: string, changes: Record<string, unknown>, now: Date) {
  const p = await findProduct(tx, productId);
  const c = p.campaigns.at(-1);
  if (!c) throw new ApiError(409, 'invalid_campaign_status', 'This product has no campaign.');
  const v = { ...gatedValues(p), ...changes } as Record<GatedPath, any>;
  const errors: Record<string, string> = {};
  if (typeof v.name !== 'string' || v.name.trim().length < 2) errors.name = 'Enter the product name.';
  if (!Array.isArray(v.plans) || !v.plans.length || v.plans.some((x: string) => !['high_risk', 'low_risk'].includes(x))) errors.plans = 'Choose at least one plan.';
  if (!(v.investorSharePercent >= 1 && v.investorSharePercent <= 100)) errors.investorSharePercent = 'Between 1 and 100.';
  if (!(Number.isInteger(v['limits.minInvestmentCents']) && v['limits.minInvestmentCents'] >= 100)) errors['limits.minInvestmentCents'] = 'At least $1.';
  if (!(Number.isInteger(v['limits.maxInvestmentCents']) && v['limits.maxInvestmentCents'] >= v['limits.minInvestmentCents'])) errors['limits.maxInvestmentCents'] = 'Not below the minimum.';

  const campaignChange = Object.keys(changes).some((k) => k.startsWith('campaign.'));
  const startsAt = new Date(v['campaign.startsAt']);
  const endsAt = new Date(v['campaign.endsAt']);
  if (campaignChange) {
    if (c.status === 'closed' || c.status === 'completed') throw new ApiError(409, 'invalid_campaign_status', 'A closed campaign cannot change.');
    if (!(Number.isInteger(v['campaign.targetCapCents']) && v['campaign.targetCapCents'] > 0)) errors['campaign.targetCapCents'] = 'Enter the target.';
    if ('campaign.startsAt' in changes && (c.status !== 'scheduled' || c.startsAt <= now)) errors['campaign.startsAt'] = 'The campaign has already started.';
    if (Number.isNaN(endsAt.getTime()) || endsAt <= startsAt) errors['campaign.endsAt'] = 'The end must be after the start.';
    else if ('campaign.endsAt' in changes && endsAt <= now) errors['campaign.endsAt'] = 'The end must be in the future.';
  }
  if (Object.keys(errors).length) throw validationError(errors);

  await tx.listedProduct.update({
    where: { id: p.id },
    data: {
      name: v.name,
      category: v.category,
      plans: v.plans,
      investorSharePercent: v.investorSharePercent,
      minInvestmentCents: BigInt(v['limits.minInvestmentCents']),
      maxInvestmentCents: BigInt(v['limits.maxInvestmentCents']),
      forecastMinPercent: v['forecast.minPercent'],
      forecastMaxPercent: v['forecast.maxPercent'],
    },
  });
  if (campaignChange) {
    await tx.$queryRaw`SELECT id FROM campaigns WHERE id = ${c.id} FOR UPDATE`;
    const fresh = await tx.campaign.findUniqueOrThrow({ where: { id: c.id } });
    const cap = BigInt(v['campaign.targetCapCents']);
    await tx.campaign.update({
      where: { id: c.id },
      data: {
        targetCapCents: cap,
        startsAt,
        endsAt,
        // Jayga khulle/bhorle status sathe bodlay
        ...(fresh.status === 'live' || fresh.status === 'fully_funded' ? { status: fresh.poolCents >= cap ? 'fully_funded' : 'live' } : {}),
      },
    });
  }
}

/** Je field-e approve lage na: description, image, document, metrics, risk */
async function writeOpenFields(tx: Tx, p: FullProduct, input: ProductInput) {
  const data: Prisma.ListedProductUpdateInput = {};
  if (input.description !== undefined) data.description = input.description;
  if (input.imageFileId !== undefined) {
    if (input.imageFileId) await ownFiles(p.companyId, [input.imageFileId], 'product_image', 'imageFileId');
    data.imageFileId = input.imageFileId;
    data.imageUrl = input.imageFileId ? publicFileUrl(input.imageFileId) : null;
  }
  const m = input.metrics;
  if (m) {
    if (m.priceCents !== undefined) data.priceCents = m.priceCents === null ? null : BigInt(m.priceCents);
    if (m.marginPercent !== undefined) data.marginPercent = m.marginPercent;
    if (m.stockInMarket !== undefined) data.stockInMarket = m.stockInMarket;
  }
  if (input.risks) {
    const known = new Set(risksOf(p).map((r) => r.id));
    data.risks = input.risks.map((r) => r.text);
    data.riskIds = input.risks.map((r) => (r.id && known.has(r.id) ? r.id : newRiskId()));
  }
  if (input.documents) {
    const old = new Map(p.documents.map((d) => [d.fileId ?? d.id, d]));
    const files = await ownFiles(p.companyId, input.documents.filter((d) => !old.has(d.fileId)).map((d) => d.fileId), 'document', 'documents');
    await tx.listedDocument.deleteMany({ where: { productId: p.id, id: { notIn: input.documents.flatMap((d) => old.get(d.fileId)?.id ?? []) } } });
    for (const [sortOrder, d] of input.documents.entries()) {
      const kept = old.get(d.fileId);
      if (kept) await tx.listedDocument.update({ where: { id: kept.id }, data: { title: d.title, sortOrder } });
      else {
        const f = files.get(d.fileId)!;
        await tx.listedDocument.create({ data: { productId: p.id, title: d.title, type: 'pdf', sizeBytes: f.sizeBytes, storageKey: f.storageKey, sortOrder, fileId: f.id } });
      }
    }
  }
  await tx.listedProduct.update({ where: { id: p.id }, data });
}

/** Draft / changes_requested: shob field, kono check chhara (A38-e hobe) */
async function writeDraft(tx: Tx, p: FullProduct, input: ProductInput) {
  await writeOpenFields(tx, p, input);
  const data: Prisma.ListedProductUpdateInput = {};
  if (input.name !== undefined) data.name = input.name;
  if (input.category !== undefined) data.category = input.category;
  if (input.plans !== undefined) data.plans = [...new Set(input.plans)];
  if (input.investorSharePercent !== undefined) data.investorSharePercent = input.investorSharePercent;
  if (input.limits?.minInvestmentCents !== undefined) data.minInvestmentCents = BigInt(input.limits.minInvestmentCents);
  if (input.limits?.maxInvestmentCents !== undefined) data.maxInvestmentCents = BigInt(input.limits.maxInvestmentCents);
  if (input.forecast !== undefined) {
    data.forecastMinPercent = input.forecast?.minPercent ?? null;
    data.forecastMaxPercent = input.forecast?.maxPercent ?? null;
  }
  if (input.campaign) data.proposed = { ...proposedOf(p), ...input.campaign };
  await tx.listedProduct.update({ where: { id: p.id }, data });
}

/** A38 ar A40-er check */
function problemsOf(p: FullProduct, startsAt: string | null | undefined, now: Date) {
  const f: Record<string, string> = {};
  const proposed = proposedOf(p);
  if (!p.category) f.category = 'Choose a category.';
  if (!p.description) f.description = 'Write a description.';
  if (!p.plans.length) f.plans = 'Choose at least one plan.';
  if (!(p.investorSharePercent >= 1 && p.investorSharePercent <= 100)) f.investorSharePercent = 'Between 1 and 100.';
  if (p.minInvestmentCents < 100n) f['limits.minInvestmentCents'] = 'At least $1.';
  if (p.maxInvestmentCents < p.minInvestmentCents) f['limits.maxInvestmentCents'] = 'Not below the minimum.';
  if (!p.risks.length) f.risks = 'Add at least one risk.';
  if (!proposed.targetCapCents) f['campaign.targetCapCents'] = 'Enter the target.';
  if (!startsAt) f['campaign.startsAt'] = 'Enter the start.';
  if (!proposed.endsAt) f['campaign.endsAt'] = 'Enter the end.';
  else if (startsAt && Date.parse(proposed.endsAt) <= Date.parse(startsAt)) f['campaign.endsAt'] = 'The end must be after the start.';
  else if (Date.parse(proposed.endsAt) <= now.getTime()) f['campaign.endsAt'] = 'The end must be in the future.';
  return f;
}

const snapshot = (p: FullProduct) => ({
  ...gatedValues(p),
  description: p.description,
  imageFileId: p.imageFileId,
  metrics: { priceCents: p.priceCents === null ? null : Number(p.priceCents), marginPercent: p.marginPercent, stockInMarket: p.stockInMarket },
  risks: p.risks,
  documents: p.documents.map((d) => d.title),
});
export const productChanges = (before: FullProduct, after: FullProduct): Change[] => diff(snapshot(before), snapshot(after));

const listQuery = tableQuery.extend({
  reviewStatus: z.enum(['draft', 'in_review', 'changes_requested', 'approved']).optional(),
  campaignStatus: z.enum(['scheduled', 'live', 'paused', 'fully_funded', 'closed', 'completed']).optional(),
  companyId: z.string().max(64).optional(),
});

async function list(where: Prisma.ListedProductWhereInput, orderBy: Prisma.ListedProductOrderByWithRelationInput[]) {
  const { reviewStatus, ...rest } = where;
  const rows = (await prisma.listedProduct.findMany({ where: rest, include: productInclude, orderBy })).map(normalize);
  return productDtos(reviewStatus ? rows.filter((p) => p.reviewStatus === reviewStatus) : rows);
}

/* ------------------------------- company app ------------------------------ */

export const companyProductsStaffRouter = Router(); // /api/company/products

// A34
companyProductsStaffRouter.get('/', async (req, res) => {
  const q = parse(listQuery, req.query);
  const rows = await list({ companyId: req.company!.id, reviewStatus: q.reviewStatus }, [{ createdAt: 'desc' }, { id: 'asc' }]);
  res.json(q.campaignStatus ? rows.filter((p) => p.campaign?.status === q.campaignStatus) : rows);
});

// A35
companyProductsStaffRouter.post('/', permit('product.create'), async (req, res) => {
  const input = parse(productFields.partial().required({ name: true }), req.body);
  const company = req.company!;
  const slug = await freeSlug(`${company.name} ${input.name}`, (slug) => prisma.listedProduct.findUnique({ where: { slug }, select: { id: true } }));
  const id = await prisma.$transaction(async (tx) => {
    const created = await tx.listedProduct.create({
      data: { slug, companyId: company.id, name: input.name, category: '', description: '', plans: [], investorSharePercent: 0, minInvestmentCents: 0n, maxInvestmentCents: 0n },
    });
    await writeDraft(tx, await findProduct(tx, created.id), input);
    await record(tx, req, { action: 'product.create', entity: 'ListedProduct', entityId: created.id, label: input.name });
    return created.id;
  });
  res.status(201).json(await productDto(id));
});

// A36
companyProductsStaffRouter.get('/:id', async (req, res) => {
  res.json((await productDtos([await productOf(req)]))[0]);
});

// A37
companyProductsStaffRouter.patch('/:id', permit('product.edit_draft'), async (req, res) => {
  const body = parse(
    productFields.partial().extend({ reviewStatus: z.literal('draft').optional(), reason: reasonField.nullish() }),
    req.body,
  );
  const { reviewStatus, reason, ...input } = body;
  const p = await productOf(req);
  const admin = isAdmin(req);
  const now = await clockNow();

  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM listed_products WHERE id = ${p.id} FOR UPDATE`;
    const before = await findProduct(tx, p.id);
    if (before.reviewStatus === 'in_review' && !admin) {
      // Owner review theke ferot nite pare; ar kichu na
      if (reviewStatus !== 'draft' || Object.keys(input).length) throw new ApiError(409, 'in_review', 'This product is being reviewed.');
      if (!can(req, 'product.submit')) throw new ApiError(403, 'forbidden', 'Only an owner can take it back.');
      await tx.listedProduct.update({ where: { id: before.id }, data: { reviewStatus: 'draft', submittedAt: null } });
    } else if (before.reviewStatus !== 'approved') {
      await writeDraft(tx, before, input);
      if (reviewStatus === 'draft' && before.reviewStatus === 'in_review') {
        await tx.listedProduct.update({ where: { id: before.id }, data: { reviewStatus: 'draft', submittedAt: null } });
      }
    } else {
      const gated = gatedChanges(before, input);
      const kept = new Map((input.risks ?? []).map((r) => [r.id, r.text]));
      const removed = input.risks ? risksOf(before).filter((r) => kept.get(r.id) !== r.text) : [];
      const blocked = [...Object.keys(gated), ...(removed.length ? ['risks'] : [])];
      if (blocked.length && !admin) {
        throw new ApiError(409, 'needs_request', 'These changes need approval. Send a request.', {
          fields: Object.fromEntries(blocked.map((f) => [f, 'Needs approval.'])),
        });
      }
      if (blocked.length && !reason) throw validationError({ reason: 'Write the reason (up to 500 characters).' });
      await writeOpenFields(tx, before, input);
      if (Object.keys(gated).length) await applyTerms(tx, before.id, gated, now);
    }
    const after = await findProduct(tx, p.id);
    const changes = [...productChanges(before, after), ...diff({ reviewStatus: before.reviewStatus }, { reviewStatus: after.reviewStatus })];
    if (changes.length) {
      await record(tx, req, { action: 'product.edit', entity: 'ListedProduct', entityId: p.id, label: after.name, changes, reason });
    }
  });
  invalidateCatalog();
  res.json(await productDto(p.id));
});

// A38
companyProductsStaffRouter.post('/:id/submit', permit('product.submit'), async (req, res) => {
  const p = await productOf(req);
  if (p.reviewStatus === 'in_review') throw new ApiError(409, 'in_review', 'This product is already being reviewed.');
  if (p.reviewStatus === 'approved') throw new ApiError(409, 'invalid_review_status', 'This product is already approved.');
  const problems = problemsOf(p, proposedOf(p).startsAt, await clockNow());
  if (Object.keys(problems).length) throw validationError(problems);
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.listedProduct.updateMany({
      where: { id: p.id, reviewStatus: p.reviewStatus },
      data: { reviewStatus: 'in_review', submittedAt: new Date(), reviewComments: Prisma.DbNull },
    });
    if (claimed.count !== 1) throw new ApiError(409, 'invalid_review_status', 'The product changed. Reload and try again.');
    await record(tx, req, { action: 'product.submit', entity: 'ListedProduct', entityId: p.id, label: p.name });
  });
  res.json(await productDto(p.id));
});

/* ---------------------------------- admin --------------------------------- */

export const adminProductsStaffRouter = Router(); // /api/admin/products

// A39
adminProductsStaffRouter.get('/', permit('product.review'), async (req, res) => {
  const q = parse(listQuery, req.query);
  const where: Prisma.ListedProductWhereInput = {
    reviewStatus: q.reviewStatus,
    companyId: q.companyId,
    ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { company: { name: { contains: q.q, mode: 'insensitive' } } }] } : {}),
  };
  const field = q.sort?.replace(/^-/, '');
  const dir = q.sort?.startsWith('-') ? 'desc' : 'asc';
  const orderBy: Prisma.ListedProductOrderByWithRelationInput[] =
    field === 'name' ? [{ name: dir }] : field === 'submittedAt' ? [{ submittedAt: { sort: dir, nulls: 'last' } }] : [{ createdAt: field === 'createdAt' ? dir : 'desc' }];
  let rows = await list(where, [...orderBy, { id: 'asc' }]);
  if (q.campaignStatus) rows = rows.filter((p) => p.campaign?.status === q.campaignStatus);
  const from = offsetOf(q.cursor);
  res.json(page(rows.slice(from, from + q.limit), q, rows.length));
});

// A40
adminProductsStaffRouter.post('/:id/approve', permit('product.review'), async (req, res) => {
  const body = parse(z.object({ startsAt: when.optional(), reason: reasonField.nullish() }), req.body);
  const p = await findProduct(prisma, String(req.params.id));
  if (p.company.status === 'suspended') throw new ApiError(403, 'company_suspended', `${p.company.name} is suspended.`);
  const now = await clockNow();
  const proposed = proposedOf(p);
  const startsAt = body.startsAt ?? proposed.startsAt ?? now.toISOString();
  if (p.reviewStatus === 'approved') throw new ApiError(409, 'already_decided', 'This product is already approved.');
  const problems = problemsOf(p, startsAt, now);
  if (Object.keys(problems).length) throw validationError(problems);
  const start = new Date(startsAt);
  const effectiveFrom = new Date(floorTo(start.getTime(), HOUR_MS));

  await prisma.$transaction(async (tx) => {
    const claimed = await tx.listedProduct.updateMany({
      where: { id: p.id, reviewStatus: p.reviewStatus },
      data: { reviewStatus: 'approved', approvedAt: new Date(), publishedAt: now, reviewComments: Prisma.DbNull, proposed: Prisma.DbNull },
    });
    if (claimed.count !== 1) throw new ApiError(409, 'already_decided', 'The product changed. Reload and try again.');
    const round = (p.campaigns.at(-1)?.round ?? 0) + 1;
    await tx.campaign.create({
      data: { productId: p.id, round, status: start <= now ? 'live' : 'scheduled', targetCapCents: BigInt(proposed.targetCapCents!), startsAt: start, endsAt: new Date(proposed.endsAt!) },
    });
    await tx.unitValueFormula.upsert({
      where: { productId_effectiveFrom: { productId: p.id, effectiveFrom } },
      create: { productId: p.id, effectiveFrom, setBy: actorOf(req) },
      update: {},
    });
    await record(tx, req, { action: 'product.approve', entity: 'ListedProduct', entityId: p.id, label: p.name, companyId: p.companyId, reason: body.reason });
  });
  invalidateCatalog();
  void mailOwners(p.companyId, `${p.name} is approved`, `${p.name} is approved and published.`);
  res.json(await productDto(p.id));
});

// A41
adminProductsStaffRouter.post('/:id/request-changes', permit('product.review'), async (req, res) => {
  const { comments } = parse(
    z.object({
      comments: z
        .array(z.object({ field: z.string().max(60).nullable().default(null), message: text(1000).min(1, 'Write the comment.') }))
        .min(1, 'Write at least one comment.')
        .max(50),
    }),
    req.body,
  );
  const p = await findProduct(prisma, String(req.params.id));
  const by = actorOf(req);
  const at = iso(new Date());
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.listedProduct.updateMany({
      where: { id: p.id, reviewStatus: { in: ['in_review', 'changes_requested'] } },
      data: { reviewStatus: 'changes_requested', reviewComments: comments.map((c) => ({ ...c, by, at })) },
    });
    if (claimed.count !== 1) throw new ApiError(409, 'invalid_review_status', 'This product is not waiting for review.');
    await record(tx, req, { action: 'product.request_changes', entity: 'ListedProduct', entityId: p.id, label: p.name, companyId: p.companyId });
  });
  void mailOwners(p.companyId, `Changes needed: ${p.name}`, comments.map((c) => `- ${c.field ? `${c.field}: ` : ''}${c.message}`).join('\n'));
  res.json(await productDto(p.id));
});
