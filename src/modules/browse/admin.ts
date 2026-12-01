/**
 * Campaign pause ar resume (admin docs 03: A42, A43), admin-er hoye. Company app (owner pause, resume request)
 * porer phase-e, tai path `/api/admin/products/{id}/campaign/...`.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import type { Campaign } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { audit } from '../../lib/audit';
import { clockNow } from '../../lib/clock';
import { centsToNumber } from '../../lib/cents';
import { requireRole } from '../../middleware/auth';
import { lockCampaign, timesOf } from '../invest/service';
import { sendToMany } from '../notifications/jobs';
import { ApiError, notFoundError, parse } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { effectiveStatus } from './campaign';
import { invalidateCatalog } from './catalog';

const REASON = 'Write the reason (up to 500 characters).';
const reasonBody = z.object({ reason: z.string({ error: REASON }).trim().min(1, REASON).max(500, REASON) });

async function findProduct(req: Request) {
  const key = String(req.params.id);
  const product = await prisma.listedProduct.findFirst({
    where: { OR: [{ id: key }, { slug: key }] },
    include: { campaigns: { orderBy: { round: 'desc' }, take: 1, select: { id: true } } },
  });
  if (!product?.campaigns[0]) throw notFoundError('We could not find that product.');
  return { ...product, campaignId: product.campaigns[0].id };
}

const dto = (p: { id: string; slug: string; name: string }, c: Campaign, now: Date) => ({
  id: p.id,
  slug: p.slug,
  name: p.name,
  campaign: {
    status: effectiveStatus(timesOf(c), now.getTime()),
    currency: 'USD',
    poolCents: centsToNumber(c.poolCents),
    targetCapCents: centsToNumber(c.targetCapCents),
    startsAt: iso(c.startsAt),
    endsAt: iso(c.endsAt),
  },
});

const wrongStatus = () => new ApiError(409, 'invalid_campaign_status', "The campaign can't do that from its current status.");

export const adminCampaignRouter = Router(); // /api/admin/products

// A42: sathe sathe; dubar pause = ek-i answer
adminCampaignRouter.post('/:id/campaign/pause', requireRole('ADMIN'), async (req, res) => {
  const { reason } = parse(reasonBody, req.body);
  const product = await findProduct(req);
  const now = await clockNow();
  const campaign = await prisma.$transaction(async (tx) => {
    const c = await lockCampaign(tx, product.campaignId);
    const status = effectiveStatus(timesOf(c), now.getTime());
    if (status === 'paused') return c;
    if (status !== 'live' && status !== 'fully_funded') throw wrongStatus();
    await audit(tx, { actorId: req.auth!.id, action: 'campaign.pause', entity: 'Campaign', entityId: c.id, meta: { reason }, ip: req.ip });
    return tx.campaign.update({ where: { id: c.id }, data: { status: 'paused' } });
  });
  invalidateCatalog();
  res.json(dto(product, campaign, now));
});

// A43: sudhu "paused" theke; watcher-ra campaign_resumed pay
adminCampaignRouter.post('/:id/campaign/resume', requireRole('ADMIN'), async (req, res) => {
  const { reason } = parse(reasonBody, req.body);
  const product = await findProduct(req);
  const now = await clockNow();
  const campaign = await prisma.$transaction(
    async (tx) => {
      const c = await lockCampaign(tx, product.campaignId);
      if (c.status !== 'paused') throw wrongStatus();
      if (c.endsAt <= now) throw new ApiError(409, 'campaign_ended', 'This campaign has ended. Change its end date first.');
      const updated = await tx.campaign.update({
        where: { id: c.id },
        data: { status: c.poolCents >= c.targetCapCents ? 'fully_funded' : 'live' },
      });
      const watchers = await tx.watchlistItem.findMany({ where: { productId: product.id }, select: { userId: true } });
      await sendToMany(
        tx,
        watchers.map((w) => w.userId),
        {
          type: 'campaign_resumed',
          title: `${product.name.slice(0, 46)} is open again`,
          body: updated.status === 'live' ? 'The pause has ended. You can invest again.' : 'The pause has ended. It is fully funded for now.',
          link: { kind: 'product', id: product.slug },
        },
        `campaign_resumed:${c.id}:${now.getTime()}`,
      );
      await audit(tx, { actorId: req.auth!.id, action: 'campaign.resume', entity: 'Campaign', entityId: c.id, meta: { reason }, ip: req.ip });
      return updated;
    },
    { maxWait: 10_000, timeout: 30_000 },
  );
  invalidateCatalog();
  res.json(dto(product, campaign, now));
});
