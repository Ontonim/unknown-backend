/**
 * Onek manush-ke ek shathe pathano notification (doc 08, admin docs 03, 04 A63).
 * `dedupeKey` (userId-er sathe unique) tai job bar bar ba dui server-e cholleo ekbar-i jay.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { logger } from '../../lib/logger';
import { clockNow } from '../../lib/clock';
import { effectiveStatus } from '../browse/campaign';
import { timesOf } from '../invest/service';
import { RUNNING } from '../invest/dto';
import { notificationRow, type NewNotification } from './service';

const BATCH = 500;
export const CLOSING_SOON_MS = 24 * 3_600_000;

/** Ek-i message onek jon-ke. Age-i paowa user bad. Koyjon pelo ferot dey. */
export async function sendToMany(db: Prisma.TransactionClient | typeof prisma, userIds: string[], message: Omit<NewNotification, 'userId'>, dedupeKey: string) {
  let sent = 0;
  for (let i = 0; i < userIds.length; i += BATCH) {
    const data = userIds.slice(i, i + BATCH).map((userId) => ({ ...notificationRow({ ...message, userId }), dedupeKey }));
    sent += (await db.notification.createMany({ data, skipDuplicates: true })).count;
  }
  return sent;
}

/**
 * `closing_soon`: campaign "live" ar 24 ghontar moddhe shesh. Watch kore kintu running investment nai emon investor.
 * Product proti ekbar (`endsAt` sorleo abar na).
 */
export async function sendClosingSoon(): Promise<number> {
  const now = await clockNow();
  const campaigns = await prisma.campaign.findMany({
    where: {
      status: { in: ['scheduled', 'live', 'fully_funded'] },
      endsAt: { gt: now, lte: new Date(now.getTime() + CLOSING_SOON_MS) },
      product: { publishedAt: { lte: new Date() } },
    },
    include: { product: { select: { id: true, slug: true, name: true } } },
  });
  let sent = 0;
  for (const c of campaigns) {
    if (effectiveStatus(timesOf(c), now.getTime()) !== 'live') continue;
    const dedupeKey = `closing_soon:${c.product.id}`;
    const watchers = await prisma.watchlistItem.findMany({
      where: {
        productId: c.product.id,
        user: {
          listedInvestments: { none: { productId: c.product.id, status: { in: [...RUNNING] } } },
          notifications: { none: { dedupeKey } },
        },
      },
      select: { userId: true },
    });
    sent += await sendToMany(
      prisma,
      watchers.map((w) => w.userId),
      {
        type: 'closing_soon',
        title: `${c.product.name.slice(0, 48)} closes soon`,
        body: 'Investing closes within 24 hours.',
        link: { kind: 'product', id: c.product.slug },
      },
      dedupeKey,
    );
  }
  if (sent) logger.info({ sent }, 'closing soon notifications');
  return sent;
}

/** `company_update`: running investment ache ba watch kore emon shobai. `tx`-e update toirir sathe */
export async function notifyCompanyUpdate(
  tx: Prisma.TransactionClient,
  update: { id: string; title: string; body: string },
  product: { id: string; slug: string; company: { name: string } },
): Promise<number> {
  const users = await tx.user.findMany({
    where: {
      OR: [
        { watchlist: { some: { productId: product.id } } },
        { listedInvestments: { some: { productId: product.id, status: { in: [...RUNNING] } } } },
      ],
    },
    select: { id: true },
  });
  return sendToMany(
    tx,
    users.map((u) => u.id),
    {
      type: 'company_update',
      title: `${product.company.name}: ${update.title}`,
      body: update.body.replace(/\s+/g, ' '),
      link: { kind: 'product', id: product.slug },
    },
    `company_update:${update.id}`,
  );
}
