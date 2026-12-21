/**
 * Company dashboard-er notification bell (0016). Shudhu app-er bhitore: email na (ager mail gulo jemon chilo theke jay).
 * `dedupeKey` (companyId-er sathe unique) tai job bar bar cholleo ekbar-i.
 */
import { Router } from 'express';
import { z } from 'zod';
import type { CompanyNotification, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { clockNow } from '../../lib/clock';
import { logger } from '../../lib/logger';
import { iso } from '../vestora/core/format';
import { parse } from '../vestora/core/errors';
import { usd } from '../investor-wallet/chain';
import { RUNNING } from '../invest/dto';
import { roundMoneyMany } from '../invest/round';
import { clip } from './service';

type Db = Prisma.TransactionClient | typeof prisma;

export const COMPANY_NOTIFICATION_TYPES = [
  'product_approved',
  'changes_requested',
  'product_live',
  'daily_investments',
  'funding_closed',
  'company_paid',
  'company_received',
  'payout_soon',
  'debt_created',
] as const;
export type CompanyNotificationType = (typeof COMPANY_NOTIFICATION_TYPES)[number];

export type NewCompanyNotification = { type: CompanyNotificationType; title: string; body?: string; productId?: string | null };

type CompanyNotice = { companyId: string; n: NewCompanyNotification; dedupeKey?: string };

/** Onek notification ek `createMany`-te. `dedupeKey` dile ekbar-i (age thakle kichu hoy na) */
export async function notifyCompanies(db: Db, list: CompanyNotice[]) {
  if (!list.length) return;
  await db.companyNotification.createMany({
    data: list.map(({ companyId, n, dedupeKey }) => ({
      companyId, type: n.type, title: clip(n.title, 80), body: clip(n.body ?? '', 200), productId: n.productId ?? null, dedupeKey: dedupeKey ?? null,
    })),
    skipDuplicates: true,
  });
}

/** `dedupeKey` dile ekbar-i (age thakle kichu hoy na) */
export async function notifyCompany(db: Db, companyId: string, n: NewCompanyNotification, dedupeKey?: string) {
  await notifyCompanies(db, [{ companyId, n, dedupeKey }]);
}

const dto = (n: CompanyNotification) => ({
  id: n.id,
  type: n.type,
  title: n.title,
  body: n.body,
  productId: n.productId,
  createdAt: iso(n.createdAt),
  readAt: n.readAt && iso(n.readAt),
});

/* ---------------------------------- routes --------------------------------- */

export const companyNotificationsRouter = Router(); // /api/company/notifications

companyNotificationsRouter.get('/', async (req, res) => {
  const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(100).default(30) }), req.query);
  const companyId = req.company!.id;
  const [rows, unread] = await Promise.all([
    prisma.companyNotification.findMany({ where: { companyId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: q.limit }),
    prisma.companyNotification.count({ where: { companyId, readAt: null } }),
  ]);
  res.json({ data: rows.map(dto), unreadCount: unread });
});

companyNotificationsRouter.post('/read-all', async (req, res) => {
  await prisma.companyNotification.updateMany({ where: { companyId: req.company!.id, readAt: null }, data: { readAt: new Date() } });
  res.json({ unreadCount: 0 });
});

companyNotificationsRouter.post('/:id/read', async (req, res) => {
  const companyId = req.company!.id;
  await prisma.companyNotification.updateMany({ where: { id: String(req.params.id), companyId, readAt: null }, data: { readAt: new Date() } });
  res.json({ unreadCount: await prisma.companyNotification.count({ where: { companyId, readAt: null } }) });
});

/* ----------------------------------- jobs ---------------------------------- */

const DAY_MS = 86_400_000;
/** Bangladesh somoy (UTC+6)-er din, "2026-12-10" */
const bdDay = (t: number) => new Date(t + 6 * 3_600_000).toISOString().slice(0, 10);
const bdDayStart = (day: string) => Date.parse(`${day}T00:00:00+06:00`);

let lastDailyDay: string | null = null;

/**
 * Din-e ekbar, ager diner invest-er sharangsho: "12 investors put in $3,400 yesterday".
 * Prottek invest-e notification dile onek beshi hoye jay.
 */
export async function sendDailyInvestmentSummaries(): Promise<number> {
  const now = (await clockNow()).getTime();
  const today = bdDay(now);
  if (lastDailyDay === today) return 0;
  const yesterday = bdDay(now - DAY_MS);
  const from = new Date(bdDayStart(yesterday));
  const to = new Date(bdDayStart(today));
  const rows = await prisma.listedInvestment.groupBy({
    by: ['productId'],
    where: { createdAt: { gte: from, lt: to }, status: { not: 'cancelled' } },
    _sum: { amountCents: true },
    _count: true,
  });
  const products = await prisma.listedProduct.findMany({ where: { id: { in: rows.map((r) => r.productId) } }, select: { id: true, name: true, companyId: true } });
  const byId = new Map(products.map((p) => [p.id, p]));
  let sent = 0;
  for (const r of rows) {
    const p = byId.get(r.productId);
    if (!p) continue;
    const people = r._count === 1 ? '1 investment' : `${r._count} investments`;
    await notifyCompany(
      prisma,
      p.companyId,
      { type: 'daily_investments', title: `${p.name}: ${people} yesterday`, body: `${usd(r._sum.amountCents ?? 0n)} was invested on ${yesterday}.`, productId: p.id },
      `daily:${p.id}:${yesterday}`,
    );
    sent += 1;
  }
  lastDailyDay = today;
  return sent;
}

const PAYOUT_SOON_MS = 3 * DAY_MS;

/** Low risk-er payout 3 diner moddhe ar company ekhono puro ferot deyni: ekbar mone koriye deya */
export async function sendPayoutSoon(): Promise<number> {
  const now = await clockNow();
  const campaigns = await prisma.campaign.findMany({
    where: { payoutAt: { gt: now, lte: new Date(now.getTime() + PAYOUT_SOON_MS) }, status: { not: 'completed' }, investments: { some: { status: { in: [...RUNNING] } } } },
    include: { product: { select: { id: true, name: true, companyId: true, plans: true } } },
  });
  // Round money shob campaign-er 3 query-te (campaign proti 3-er bodole), notification ek createMany-te
  const money = await roundMoneyMany(prisma, campaigns.map((c) => ({ campaign: c, plan: c.product.plans[0] ?? 'low_risk' })));
  const short = campaigns.flatMap((c) => {
    const shortCents = money.get(c.id)!.shortCents;
    return shortCents > 0n ? [{ c, shortCents }] : [];
  });
  await notifyCompanies(
    prisma,
    short.map(({ c, shortCents }) => ({
      companyId: c.product.companyId,
      n: {
        type: 'payout_soon',
        title: `${c.product.name}: payout on ${c.payoutAt!.toISOString().slice(0, 10)}`,
        body: `Pay ${usd(shortCents)} to the admin before then. If you don't, the reserve fund pays and you owe it.`,
        productId: c.product.id,
      },
      dedupeKey: `payout_soon:${c.id}`,
    })),
  );
  return short.length;
}

export async function runCompanyNotificationTick() {
  const daily = await sendDailyInvestmentSummaries().catch((err) => (logger.error({ err }, 'daily summary failed'), 0));
  const soon = await sendPayoutSoon().catch((err) => (logger.error({ err }, 'payout soon failed'), 0));
  return { daily, soon };
}
