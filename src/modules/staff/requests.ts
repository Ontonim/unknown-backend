/** Pause, resume, close ar approval request: admin docs 03, A42-A49 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { Prisma, type ChangeRequest } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { logger } from '../../lib/logger';
import { clockNow } from '../../lib/clock';
import { effectiveStatus } from '../browse/campaign';
import { invalidateCatalog } from '../browse/catalog';
import { lockCampaign, timesOf } from '../invest/service';
import { sendToMany } from '../notifications/jobs';
import { notifyCompany } from '../notifications/company';
import { usd } from '../investor-wallet/chain';
import { ApiError, notFoundError, parse, validationError } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { checkCorrection, previewCorrection, runCorrection, type Correction } from './corrections';
import { actorOf, assertStepUp, isAdmin, mailAdmins, mailOwners, offsetOf, page, permit, reasonField, reasonOf, record, tableQuery, type Actor } from './core';
import { applyTerms, findProduct, findProducts, GATED, gatedValues, productDto, productOf, risksOf, type FullProduct } from './products';

type Tx = Prisma.TransactionClient;
export const REQUEST_TYPES = ['resume', 'change_terms', 'close', 'remove_risk', 'correction'] as const;
export type RequestType = (typeof REQUEST_TYPES)[number];

const wrongStatus = () => new ApiError(409, 'invalid_campaign_status', "The campaign can't do that from its current status.");

async function lockedCampaign(tx: Tx, p: FullProduct) {
  const latest = p.campaigns.at(-1);
  if (!latest) throw wrongStatus();
  return lockCampaign(tx, latest.id);
}

/* ------------------------------ direct actions ---------------------------- */

/** Sudhu "paused" theke; watcher-ra `campaign_resumed` pay */
export async function resumeCampaign(tx: Tx, req: Request, p: FullProduct, reason: string, now: Date) {
  const c = await lockedCampaign(tx, p);
  if (c.status !== 'paused') throw wrongStatus();
  if (c.endsAt <= now) throw new ApiError(409, 'campaign_ended', 'This campaign has ended. Change its end date first.');
  const updated = await tx.campaign.update({
    where: { id: c.id },
    data: { status: c.poolCents >= c.targetCapCents ? 'fully_funded' : 'live', pausedAt: null, pausedBy: Prisma.DbNull, pauseReason: null },
  });
  const watchers = await tx.watchlistItem.findMany({ where: { productId: p.id }, select: { userId: true } });
  await sendToMany(
    tx,
    watchers.map((w) => w.userId),
    {
      type: 'campaign_resumed',
      title: `${p.name.slice(0, 46)} is open again`,
      body: updated.status === 'live' ? 'The pause has ended. You can invest again.' : 'The pause has ended. It is fully funded for now.',
      link: { kind: 'product', id: p.slug },
    },
    `campaign_resumed:${c.id}:${now.getTime()}`,
  );
  await record(tx, req, {
    action: 'campaign.resume', entity: 'Campaign', entityId: c.id, label: p.name, companyId: p.companyId, reason,
    changes: [{ field: 'status', before: 'paused', after: updated.status }],
  });
}

export async function closeCampaign(tx: Tx, req: Request, p: FullProduct, reason: string, now: Date) {
  const c = await lockedCampaign(tx, p);
  const status = effectiveStatus(timesOf(c), now.getTime());
  if (!['live', 'paused', 'fully_funded'].includes(status)) throw wrongStatus();
  await tx.campaign.update({
    where: { id: c.id },
    data: { status: 'closed', closedAt: now, raisedAtCloseCents: c.poolCents, pausedAt: null, pausedBy: Prisma.DbNull, pauseReason: null },
  });
  await record(tx, req, {
    action: 'campaign.close', entity: 'Campaign', entityId: c.id, label: p.name, companyId: p.companyId, reason,
    changes: [{ field: 'status', before: status, after: 'closed' }],
  });
}

async function removeRisk(tx: Tx, req: Request, p: FullProduct, riskId: string, reason: string) {
  const risks = risksOf(await findProduct(tx, p.id));
  const gone = risks.find((r) => r.id === riskId);
  if (!gone) throw notFoundError('That risk is not on the product any more.');
  const left = risks.filter((r) => r.id !== riskId);
  await tx.listedProduct.update({ where: { id: p.id }, data: { risks: left.map((r) => r.text), riskIds: left.map((r) => r.id) } });
  await record(tx, req, {
    action: 'product.remove_risk', entity: 'ListedProduct', entityId: p.id, label: p.name, companyId: p.companyId, reason,
    changes: [{ field: 'risks', before: gone.text, after: null }],
  });
}

async function changeTerms(tx: Tx, req: Request, p: FullProduct, changes: Record<string, unknown>, reason: string, now: Date) {
  const current = gatedValues(await findProduct(tx, p.id)) as Record<string, unknown>;
  await applyTerms(tx, p.id, changes, now);
  await record(tx, req, {
    action: 'product.change_terms', entity: 'ListedProduct', entityId: p.id, label: p.name, companyId: p.companyId, reason,
    changes: Object.entries(changes).map(([field, after]) => ({ field, before: current[field] ?? null, after })),
  });
}

/**
 * Request approve (ba admin direct) hole ki hoy. `correction` (doc 04) sales module nijer applier jog kore.
 * Applier transaction-er bhitore chole; `after` commit-er por.
 */
export type Applied = { settlement?: Prisma.InputJsonValue; after?: () => Promise<void> };
type Applier = (tx: Tx, req: Request, p: FullProduct, changes: Record<string, any>, reason: string, now: Date, requestId?: string) => Promise<Applied | void>;
export const appliers: Record<string, Applier> = {
  resume: (tx, req, p, _c, reason, now) => resumeCampaign(tx, req, p, reason, now),
  close: (tx, req, p, _c, reason, now) => closeCampaign(tx, req, p, reason, now),
  change_terms: (tx, req, p, changes, reason, now) => changeTerms(tx, req, p, changes, reason, now),
  remove_risk: (tx, req, p, changes, reason) => removeRisk(tx, req, p, String(changes.riskId), reason),
  correction: async (tx, req, p, changes, reason, now, requestId) => ({
    settlement: await runCorrection(tx, req, p, changes as Correction, reason, now, requestId),
  }),
};

/** Ekhono ki request-ta khatano jay? Na hole job "expired" kore */
function cannotApply(type: string, p: FullProduct, changes: Record<string, unknown>, now: Date): boolean {
  const c = p.campaigns.at(-1);
  const over = !c || c.status === 'completed' || c.status === 'closed';
  if (type === 'resume') return over || c!.status !== 'paused' || c!.endsAt <= now;
  if (type === 'close') return over || c!.endsAt <= now;
  if (type === 'change_terms') return over && Object.keys(changes).some((k) => k.startsWith('campaign.'));
  if (type === 'remove_risk') return !risksOf(p).some((r) => r.id === changes.riskId);
  return false;
}

/* --------------------------------- requests ------------------------------- */

export async function requestDtos(rows: ChangeRequest[]) {
  const [products, companies] = await Promise.all([
    prisma.listedProduct.findMany({ where: { id: { in: rows.map((r) => r.productId) } }, select: { id: true, name: true } }),
    prisma.listedCompany.findMany({ where: { id: { in: rows.map((r) => r.companyId) } }, select: { id: true, name: true } }),
  ]);
  return rows.map((r) => ({
    id: r.id,
    type: r.type,
    status: r.status,
    product: products.find((p) => p.id === r.productId) ?? { id: r.productId, name: '' },
    company: companies.find((c) => c.id === r.companyId) ?? { id: r.companyId, name: '' },
    changes: r.changes,
    current: r.current,
    reason: r.reason,
    requestedBy: r.requestedBy,
    requestedAt: iso(r.requestedAt),
    decidedBy: r.decidedBy,
    decidedAt: r.decidedAt && iso(r.decidedAt),
    decisionReason: r.decisionReason,
  }));
}
export const requestDto = async (r: ChangeRequest) => (await requestDtos([r]))[0]!;

/** Ek product-e ek dhoroner ekta-i pending */
export async function createRequest(req: Request, p: FullProduct, type: RequestType, changes: object, current: object, reason: string) {
  const row = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`staff:request:${p.id}:${type}`}))`;
    const open = await tx.changeRequest.findFirst({ where: { productId: p.id, type, status: 'pending' }, select: { id: true } });
    if (open) throw new ApiError(409, 'request_pending', 'A request like this is already waiting.', { id: open.id });
    const row = await tx.changeRequest.create({
      data: { type, productId: p.id, companyId: p.companyId, changes: changes as Prisma.InputJsonValue, current: current as Prisma.InputJsonValue, reason, requestedBy: actorOf(req) },
    });
    await record(tx, req, { action: `request.${type}`, entity: 'ChangeRequest', entityId: row.id, label: p.name, companyId: p.companyId, reason });
    return row;
  });
  void mailAdmins(`New request: ${type} (${p.name})`, reason);
  return requestDto(row);
}

/** Admin (acting): shathe shathe. Owner: request, 202 */
async function directOrRequest(req: Request, res: Response, p: FullProduct, type: RequestType, changes: Record<string, unknown>, reason: string) {
  const now = await clockNow();
  if (isAdmin(req)) {
    if (type === 'change_terms' || type === 'close') await assertStepUp(req);
    await prisma.$transaction((tx) => appliers[type]!(tx, req, p, changes, reason, now), { maxWait: 10_000, timeout: 30_000 });
    invalidateCatalog(p.id);
    res.json(await productDto(p.id));
    return;
  }
  // Request-er age-i bhul dhora: status na mille kholar mane nai
  const c = p.campaigns.at(-1);
  if (type === 'resume') {
    if (c?.status !== 'paused') throw wrongStatus();
    if (c.endsAt <= now) throw new ApiError(409, 'campaign_ended', 'This campaign has ended. Change its end date first.');
  }
  if (type === 'close' && (!c || !['live', 'paused', 'fully_funded'].includes(effectiveStatus(timesOf(c), now.getTime())))) throw wrongStatus();
  if (type === 'change_terms' && p.reviewStatus !== 'approved') throw new ApiError(409, 'invalid_review_status', 'Edit the draft instead.');
  if (type === 'remove_risk' && !risksOf(p).some((r) => r.id === changes.riskId)) throw validationError({ 'changes.riskId': 'Choose a risk.' });
  const values = gatedValues(p) as Record<string, unknown>;
  const current =
    type === 'change_terms'
      ? Object.fromEntries(Object.keys(changes).map((k) => [k, values[k] ?? null]))
      : type === 'remove_risk'
        ? { riskId: risksOf(p).find((r) => r.id === changes.riskId)!.text }
        : {};
  res.status(202).json(await createRequest(req, p, type, changes, current, reason));
}

export const campaignRouter = Router(); // /api/company/products

// A42: kono approval na
campaignRouter.post('/:id/campaign/pause', permit('campaign.pause'), async (req, res) => {
  const reason = reasonOf(req);
  const p = await productOf(req);
  const now = await clockNow();
  const paused = await prisma.$transaction(async (tx) => {
    const c = await lockedCampaign(tx, p);
    const status = effectiveStatus(timesOf(c), now.getTime());
    if (status === 'paused') return false; // dubar pause = ek-i answer
    if (status !== 'live' && status !== 'fully_funded') throw wrongStatus();
    await tx.campaign.update({ where: { id: c.id }, data: { status: 'paused', pausedAt: now, pausedBy: actorOf(req), pauseReason: reason } });
    await record(tx, req, {
      action: 'campaign.pause', entity: 'Campaign', entityId: c.id, label: p.name, companyId: p.companyId, reason,
      changes: [{ field: 'status', before: status, after: 'paused' }],
    });
    return true;
  });
  invalidateCatalog(p.id);
  if (paused) void mailAdmins(`Paused: ${p.name}`, `${req.staff!.name} paused ${p.name}.\nReason: ${reason}`);
  res.json(await productDto(p.id));
});

// A43
campaignRouter.post('/:id/campaign/resume', permit('campaign.request'), async (req, res) => {
  const reason = reasonOf(req);
  await directOrRequest(req, res, await productOf(req), 'resume', {}, reason);
});

// A49
campaignRouter.post('/:id/campaign/close', permit('campaign.request'), async (req, res) => {
  const { reason, confirmName } = parse(z.object({ reason: reasonField, confirmName: z.string({ error: 'Type the product name.' }).max(200) }), req.body);
  const p = await productOf(req);
  if (confirmName.trim() !== p.name) throw validationError({ confirmName: 'Type the product name exactly.' });
  await directOrRequest(req, res, p, 'close', {}, reason);
});

// A44
campaignRouter.post('/:id/requests', permit('campaign.request'), async (req, res) => {
  const body = parse(
    z.object({
      type: z.enum(REQUEST_TYPES),
      changes: z.record(z.string(), z.unknown()).default({}),
      reason: reasonField,
      dryRun: z.boolean().default(false), // correction: admin age preview dekhe
    }),
    req.body,
  );
  const p = await productOf(req);
  if (body.type === 'correction') {
    // A55: locked period
    const { changes, current } = await checkCorrection(p.id, body.changes);
    if (!isAdmin(req)) {
      res.status(202).json(await createRequest(req, p, 'correction', changes, current, body.reason));
      return;
    }
    if (body.dryRun) {
      res.json(await previewCorrection(req, p, changes));
      return;
    }
    await assertStepUp(req);
    const now = await clockNow();
    const settlement = await prisma.$transaction((tx) => runCorrection(tx, req, p, changes, body.reason, now), { maxWait: 10_000, timeout: 60_000 });
    invalidateCatalog(p.id);
    res.json({ settlement });
    return;
  }
  if (body.type === 'change_terms') {
    const keys = Object.keys(body.changes);
    const unknown = keys.filter((k) => !(GATED as readonly string[]).includes(k));
    if (!keys.length || unknown.length) {
      throw validationError(unknown.length ? Object.fromEntries(unknown.map((k) => [`changes.${k}`, 'This field cannot be requested.'])) : { changes: 'Choose what to change.' });
    }
  }
  await directOrRequest(req, res, p, body.type, body.type === 'resume' || body.type === 'close' ? {} : body.changes, body.reason);
});

export const companyRequestsRouter = Router(); // /api/company/requests

const statusQuery = z.enum(['pending', 'approved', 'rejected', 'cancelled', 'expired']).optional();

// A45
companyRequestsRouter.get('/', async (req, res) => {
  const { status } = parse(z.object({ status: statusQuery }), req.query);
  const rows = await prisma.changeRequest.findMany({ where: { companyId: req.company!.id, status }, orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }], take: 500 });
  res.json(await requestDtos(rows));
});

companyRequestsRouter.delete('/:id', permit('campaign.request'), async (req, res) => {
  const row = await prisma.changeRequest.findFirst({ where: { id: String(req.params.id), companyId: req.company!.id } });
  if (!row) throw notFoundError('This request does not exist.');
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.changeRequest.updateMany({ where: { id: row.id, status: 'pending' }, data: { status: 'cancelled', decidedBy: actorOf(req), decidedAt: new Date() } });
    if (claimed.count !== 1) throw new ApiError(409, 'already_decided', 'This request is already decided.');
    await record(tx, req, { action: 'request.cancel', entity: 'ChangeRequest', entityId: row.id });
  });
  res.status(204).end();
});

export const adminRequestsRouter = Router(); // /api/admin/requests
adminRequestsRouter.use(permit('request.decide'));

// A46: purono pending age
adminRequestsRouter.get('/', async (req, res) => {
  const q = parse(tableQuery.extend({ status: statusQuery, type: z.enum(REQUEST_TYPES).optional(), companyId: z.string().max(64).optional() }), req.query);
  const where: Prisma.ChangeRequestWhereInput = { status: q.status, type: q.type, companyId: q.companyId };
  const [rows, total] = await Promise.all([
    // "pending" enum-er age ashte status filter chhara-o purono age
    prisma.changeRequest.findMany({ where, orderBy: [{ requestedAt: q.sort === '-requestedAt' ? 'desc' : 'asc' }, { id: 'asc' }], skip: offsetOf(q.cursor), take: q.limit }),
    prisma.changeRequest.count({ where }),
  ]);
  res.json(page(await requestDtos(rows), q, total));
});

const decided = () => new ApiError(409, 'already_decided', 'This request is already decided.');

async function findRequest(id: string) {
  const row = await prisma.changeRequest.findUnique({ where: { id } });
  if (!row) throw notFoundError('This request does not exist.');
  return row;
}

// A56
adminRequestsRouter.get('/:id/preview', async (req, res) => {
  const row = await findRequest(String(req.params.id));
  if (row.type !== 'correction') throw notFoundError('Only a correction has a preview.');
  if (row.status !== 'pending') throw decided();
  res.json(await previewCorrection(req, await findProduct(prisma, row.productId), row.changes as Correction));
});

adminRequestsRouter.get('/:id', async (req, res) => {
  const row = await findRequest(String(req.params.id));
  res.json({ ...(await requestDto(row)), settlement: row.settlement });
});

// A47
adminRequestsRouter.post('/:id/approve', async (req, res) => {
  const { reason } = parse(z.object({ reason: reasonField.nullish() }), req.body ?? {});
  const row = await findRequest(String(req.params.id));
  if (row.status !== 'pending') throw decided();
  if (['change_terms', 'close', 'correction'].includes(row.type)) await assertStepUp(req);
  const p = await findProduct(prisma, row.productId);
  const now = await clockNow();
  const applied = await prisma.$transaction(
    async (tx) => {
      const claimed = await tx.changeRequest.updateMany({
        where: { id: row.id, status: 'pending' },
        data: { status: 'approved', decidedBy: actorOf(req), decidedAt: new Date(), decisionReason: reason ?? null },
      });
      if (claimed.count !== 1) throw decided();
      const applied = await appliers[row.type]!(tx, req, p, row.changes as Record<string, unknown>, reason ?? row.reason, now, row.id);
      if (applied?.settlement) await tx.changeRequest.update({ where: { id: row.id }, data: { settlement: applied.settlement } });
      await record(tx, req, { action: 'request.approve', entity: 'ChangeRequest', entityId: row.id, label: p.name, companyId: p.companyId, reason });
      return applied;
    },
    { maxWait: 10_000, timeout: 60_000 },
  );
  invalidateCatalog(p.id);
  await applied?.after?.();
  void mailOwners(p.companyId, `Approved: ${row.type} (${p.name})`, reason ?? 'Your request is approved.');
  res.json(await requestDto(await findRequest(row.id)));
});

// A48
adminRequestsRouter.post('/:id/reject', async (req, res) => {
  const reason = reasonOf(req);
  const row = await findRequest(String(req.params.id));
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.changeRequest.updateMany({
      where: { id: row.id, status: 'pending' },
      data: { status: 'rejected', decidedBy: actorOf(req), decidedAt: new Date(), decisionReason: reason },
    });
    if (claimed.count !== 1) throw decided();
    await record(tx, req, { action: 'request.reject', entity: 'ChangeRequest', entityId: row.id, companyId: row.companyId, reason });
  });
  void mailOwners(row.companyId, `Not approved: your ${row.type} request`, reason);
  res.json(await requestDto(await findRequest(row.id)));
});

/* ------------------------------- system job ------------------------------- */

/** Doc 03 "What the system does on its own" ar request expiry / 24 ghonta reminder. Protita tick-e */
/**
 * Notification (0016, shudhu app-e): coming soon theke live hole "Notify me" deya (watchlist) investor ar company;
 * funding shesh hole invest kora investor ar company (koto uthlo).
 */
async function announce(
  tx: Prisma.TransactionClient,
  p: { id: string; slug: string; name: string; companyId: string },
  c: { id: string; poolCents: bigint },
  before: string,
  after: string,
) {
  const link = { kind: 'product' as const, id: p.slug };
  if (before === 'scheduled' && (after === 'live' || after === 'fully_funded')) {
    const watchers = await tx.watchlistItem.findMany({ where: { productId: p.id }, select: { userId: true } });
    await sendToMany(tx, watchers.map((w) => w.userId), { type: 'product_live', title: `${p.name.slice(0, 40)} is live`, body: 'You asked us to tell you. You can invest now.', link }, `product_live:${c.id}`);
    await notifyCompany(tx, p.companyId, { type: 'product_live', title: `${p.name} is live`, body: 'Investors can invest now.', productId: p.id }, `product_live:${c.id}`);
  }
  if (after === 'closed' && before !== 'closed') {
    const investors = await tx.listedInvestment.findMany({ where: { campaignId: c.id, status: { not: 'cancelled' } }, distinct: ['userId'], select: { userId: true } });
    await sendToMany(
      tx, investors.map((i) => i.userId),
      { type: 'funding_closed', title: `${p.name.slice(0, 40)}: funding closed`, body: 'You can follow each step on your investment page.', link },
      `funding_closed:${c.id}`,
    );
    await notifyCompany(tx, p.companyId, { type: 'funding_closed', title: `${p.name}: funding closed`, body: `${usd(c.poolCents)} was raised from ${investors.length} investors.`, productId: p.id }, `funding_closed:${c.id}`);
  }
}

export async function runLifecycleTick() {
  const now = await clockNow();
  const system: Actor = { kind: 'system', id: 'lifecycle', name: 'System', onBehalfOf: null };

  const candidates = await prisma.campaign.findMany({
    where: {
      OR: [
        { status: 'scheduled', startsAt: { lte: now } },
        { status: { in: ['scheduled', 'live', 'paused', 'fully_funded'] }, endsAt: { lte: now } },
        { status: { in: ['live', 'fully_funded'] } },
      ],
    },
    include: { product: { select: { id: true, slug: true, name: true, companyId: true } } },
  });
  let changed = 0;
  const touched = new Set<string>(); // status bodlano product: shudhu egulo catalog-e abar load
  for (const row of candidates) {
    const quick = effectiveStatus(timesOf(row), now.getTime());
    if (quick === row.status) continue;
    touched.add(row.productId);
    changed += await prisma.$transaction(async (tx) => {
      const c = await lockCampaign(tx, row.id);
      const status = effectiveStatus(timesOf(c), now.getTime());
      if (status === c.status || c.status === 'closed' || c.status === 'completed') return 0;
      await tx.campaign.update({
        where: { id: c.id },
        data:
          status === 'closed'
            ? { status, closedAt: c.endsAt, raisedAtCloseCents: c.raisedAtCloseCents ?? c.poolCents, pausedAt: null, pausedBy: Prisma.DbNull, pauseReason: null }
            : { status },
      });
      await record(
        tx,
        null,
        { action: 'campaign.status', entity: 'Campaign', entityId: c.id, label: row.product.name, companyId: row.product.companyId, changes: [{ field: 'status', before: c.status, after: status }] },
        system,
      );
      await announce(tx, row.product, c, c.status, status);
      return 1;
    });
  }

  const pending = await prisma.changeRequest.findMany({ where: { status: 'pending' } });
  const products = await findProducts(prisma, pending.map((r) => r.productId)); // ek query, ager moto request proti na
  for (const r of pending) {
    const p = products.get(r.productId);
    if (!p) {
      logger.error({ requestId: r.id, productId: r.productId }, 'pending request has no product');
      continue;
    }
    if (cannotApply(r.type, p, r.changes as Record<string, unknown>, now)) {
      const expired = await prisma.$transaction(async (tx) => {
        const claimed = await tx.changeRequest.updateMany({ where: { id: r.id, status: 'pending' }, data: { status: 'expired', decidedAt: new Date() } });
        if (claimed.count) await record(tx, null, { action: 'request.expire', entity: 'ChangeRequest', entityId: r.id, label: p.name, companyId: r.companyId }, system);
        return claimed.count;
      });
      if (expired) void mailOwners(r.companyId, `Expired: your ${r.type} request`, `The ${r.type} request for ${p.name} can no longer apply.`);
    } else if (!r.remindedAt && Date.now() - r.requestedAt.getTime() > 86_400_000) {
      const claimed = await prisma.changeRequest.updateMany({ where: { id: r.id, remindedAt: null }, data: { remindedAt: new Date() } });
      if (claimed.count) void mailAdmins(`Waiting over 24 hours: ${r.type} (${p.name})`, r.reason);
    }
  }
  if (changed) invalidateCatalog([...touched]);
  return { changed };
}
