/**
 * A63-er choto rup (admin docs 04): admin company-r hoye product update post kore; shathe shathe publish hoy,
 * investor ar watcher `company_update` pay. Company app (company nije post kora, edit) porer phase-e.
 * A111 (admin docs 08): admin-er message, `platform_message` notification. Step-up porer phase-e.
 */
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { runIdempotent } from '../../lib/idempotency';
import { cursorPageQuery, decodeCursor, pageOf } from '../../lib/pagination';
import type { Prisma } from '@prisma/client';
import { RUNNING } from '../invest/dto';
import { audit } from '../../lib/audit';
import { requireRole } from '../../middleware/auth';
import { notFoundError, parse, validationError } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { notifyCompanyUpdate, sendToMany } from './jobs';
import { LINK_ID } from './service';

/** Plain text (doc 09): HTML tag na */
const plain = (min: number, max: number, message: string) =>
  z
    .string({ error: message })
    .trim()
    .min(min, message)
    .max(max, message)
    .refine((v) => !/<\/?[a-z!][^>]*>/i.test(v), 'Use plain text, without HTML.');

const updateBody = z.object({
  title: plain(3, 80, 'Write a title of 3 to 80 characters.'),
  body: plain(10, 5000, 'Write 10 to 5,000 characters.'),
});

export const adminUpdatesRouter = Router(); // /api/admin/products

adminUpdatesRouter.post('/:id/updates', requireRole('ADMIN'), async (req, res) => {
  const input = parse(updateBody, req.body);
  const key = String(req.params.id);
  const product = await prisma.listedProduct.findFirst({
    where: { OR: [{ id: key }, { slug: key }] },
    select: { id: true, slug: true, company: { select: { name: true } } },
  });
  if (!product) throw notFoundError('We could not find that product.');

  const result = await prisma.$transaction(
    async (tx) => {
      const update = await tx.listingUpdate.create({ data: { productId: product.id, ...input } });
      const notified = await notifyCompanyUpdate(tx, update, product);
      await audit(tx, { actorId: req.auth!.id, action: 'content.update_post', entity: 'ListingUpdate', entityId: update.id, ip: req.ip });
      return { update, notified };
    },
    { maxWait: 10_000, timeout: 30_000 },
  );
  const { update, notified } = result;
  res.status(201).json({ id: update.id, title: update.title, body: update.body, postedAt: iso(update.postedAt), editedAt: null, notified });
});

/* ------------------------------ A111: messages ----------------------------- */

/** Doc 09: plain text, kono protishruti na */
const words = (max: number, message: string) =>
  plain(1, max, message).refine((v) => !/guaranteed|risk.?free|safe returns/i.test(v), "Don't promise results.");

const slugId = z.string({ error: 'Choose where it opens.' }).regex(LINK_ID, 'Choose where it opens.');
const linkField = z.discriminatedUnion(
  'kind',
  [
    z.object({ kind: z.enum(['product', 'investment', 'transaction']), id: slugId }),
    z.object({ kind: z.enum(['kyc', 'security', 'none']) }),
  ],
  { error: 'Choose where it opens.' },
);

const PRODUCT = 'Choose a product.';
const productId = z.string({ error: PRODUCT }).min(1, PRODUCT).max(100, PRODUCT);
const audienceField = z.discriminatedUnion(
  'type',
  [
    z.object({ type: z.enum(['all', 'kyc_not_started', 'kyc_rejected']) }),
    z.object({ type: z.enum(['product_investors', 'product_watchers']), productId }),
    z.object({ type: z.literal('investors'), investorIds: z.array(z.string().max(64)).min(1, 'Choose investors.').max(1000, 'Choose up to 1,000 investors.') }),
  ],
  { error: 'Choose who gets it.' },
);

const messageBody = z.object({
  audience: audienceField,
  title: words(60, 'Write a title of up to 60 characters.'),
  body: words(140, 'Write a message of up to 140 characters.'),
  link: linkField.default({ kind: 'none' }),
  dryRun: z.boolean().default(false),
});

async function recipients(db: Prisma.TransactionClient | typeof prisma, audience: z.infer<typeof audienceField>) {
  const where: Prisma.UserWhereInput = { role: 'USER', status: 'ACTIVE' };
  if (audience.type === 'kyc_not_started') where.kycStatus = 'not_started';
  if (audience.type === 'kyc_rejected') where.kycStatus = 'rejected';
  if (audience.type === 'investors') where.id = { in: audience.investorIds };
  if (audience.type === 'product_investors' || audience.type === 'product_watchers') {
    const product = await db.listedProduct.findFirst({
      where: { OR: [{ id: audience.productId }, { slug: audience.productId }] },
      select: { id: true },
    });
    if (!product) throw validationError({ 'audience.productId': PRODUCT });
    if (audience.type === 'product_watchers') where.watchlist = { some: { productId: product.id } };
    else where.listedInvestments = { some: { productId: product.id, status: { in: [...RUNNING] } } };
  }
  return (await db.user.findMany({ where, select: { id: true } })).map((u) => u.id);
}

export const adminMessagesRouter = Router(); // /api/admin/messages
adminMessagesRouter.use(requireRole('ADMIN'));

adminMessagesRouter.post('/', async (req, res) => {
  const input = parse(messageBody, req.body);
  if (input.dryRun) {
    res.json({ recipientCount: (await recipients(prisma, input.audience)).length });
    return;
  }
  // Pathano message ferano jay na, tai Idempotency-Key: retry-te dubar jay na
  const result = await runIdempotent(req, async (tx) => {
    const { dryRun: _dryRun, ...message } = input;
    const entry = await tx.auditLog.create({ data: { actorId: req.auth!.id, action: 'message.send', entity: 'Message', ip: req.ip } });
    const sent = await sendToMany(
      tx,
      await recipients(tx, input.audience),
      { type: 'platform_message', title: input.title, body: input.body, link: input.link },
      `message:${entry.id}`,
    );
    await tx.auditLog.update({ where: { id: entry.id }, data: { meta: { ...message, recipientCount: sent } } });
    return { status: 201, body: { id: entry.id, ...message, recipientCount: sent, sentBy: req.auth!.username, sentAt: iso(entry.createdAt) } };
  });
  res.status(result.status).json(result.body);
});

const sentCursor = z.object({ at: z.iso.datetime(), id: z.string() });

adminMessagesRouter.get('/', async (req, res) => {
  const q = parse(cursorPageQuery, req.query);
  const after = q.cursor ? decodeCursor(q.cursor, sentCursor) : null;
  const rows = await prisma.auditLog.findMany({
    where: {
      action: 'message.send',
      ...(after ? { OR: [{ createdAt: { lt: new Date(after.at) } }, { createdAt: new Date(after.at), id: { lt: after.id } }] } : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: q.limit + 1,
  });
  const page = pageOf(rows, q.limit, (r) => ({ at: r.createdAt.toISOString(), id: r.id }));
  const staff = await prisma.user.findMany({ where: { id: { in: page.data.flatMap((r) => r.actorId ?? []) } }, select: { id: true, username: true } });
  const nameOf = new Map(staff.map((u) => [u.id, u.username]));
  res.json({
    data: page.data.map((r) => ({
      id: r.id,
      ...(r.meta as Prisma.JsonObject),
      sentBy: nameOf.get(r.actorId ?? '') ?? null,
      sentAt: iso(r.createdAt),
    })),
    nextCursor: page.nextCursor,
  });
});
