import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { accrualAt } from '../../lib/accrual';
import { clockNow } from '../../lib/clock';
import { poishaToTaka as t } from '../../lib/money';
import { authenticate, requireRole } from '../../middleware/auth';
import { AppError } from '../../middleware/errors';
import { getWalletSummary } from '../wallet/service';
import { toInvestmentDto, toScheduleDto } from './dto';

const productInclude = { product: { select: { id: true, title: true, images: true, company: { select: { name: true } } } } } as const;

/* --------------------------- /api/legacy/investments -------------------------- */

export const investmentsRouter = Router();
investmentsRouter.use(authenticate, requireRole('USER'));

investmentsRouter.get('/', async (req, res) => {
  const q = z
    .object({
      status: z.enum(['ACTIVE', 'PAID', 'REFUNDED']).optional(),
      limit: z.coerce.number().int().min(1).max(100).default(20),
      cursor: z.string().max(64).optional(),
    })
    .parse(req.query);
  const now = await clockNow();
  const rows = await prisma.investment.findMany({
    where: { userId: req.auth!.id, ...(q.status ? { status: q.status } : {}) },
    include: productInclude,
    take: q.limit + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
  });
  const hasMore = rows.length > q.limit;
  const items = (hasMore ? rows.slice(0, q.limit) : rows).map((i) => toInvestmentDto(i, now));
  res.json({ items, nextCursor: hasMore ? items[items.length - 1].id : null });
});

investmentsRouter.get('/:id', async (req, res) => {
  const { id } = z.object({ id: z.string().min(1).max(64) }).parse(req.params);
  const i = await prisma.investment.findFirst({ where: { id, userId: req.auth!.id }, include: productInclude });
  if (!i) throw new AppError(404, 'NOT_FOUND', 'Investment not found');
  res.json(toInvestmentDto(i, await clockNow()));
});

/** Din-ba-din schedule: protidin koto jog hobe, ekhon porjonto koto, kon din earned */
investmentsRouter.get('/:id/schedule', async (req, res) => {
  const { id } = z.object({ id: z.string().min(1).max(64) }).parse(req.params);
  const i = await prisma.investment.findFirst({ where: { id, userId: req.auth!.id } });
  if (!i) throw new AppError(404, 'NOT_FOUND', 'Investment not found');
  res.json({ investmentId: i.id, payableAmount: t(i.payableAmount), days: toScheduleDto(i, await clockNow()) });
});

/* ---------------------------- /api/legacy/portfolio --------------------------- */

export const portfolioRouter = Router();
portfolioRouter.use(authenticate, requireRole('USER'));

/**
 * User-er account-er pura chhobi.
 *  hold.accruedSoFar : running investment-e ekhon porjonto jomeche (protidin barche, withdraw kora jay na)
 *  accountTotal      : available + pendingCashOut + hold.accruedSoFar  ("ekhon account-e koto")
 *  projectedTotal    : shob running investment maturity hole koto hobe
 */
portfolioRouter.get('/summary', async (req, res) => {
  const userId = req.auth!.id;
  const now = await clockNow();
  const [wallet, active, paid, counts] = await Promise.all([
    getWalletSummary(userId),
    // Shudhu hisab-er field (puro row na): 5000 row porjonto data onek kom
    prisma.investment.findMany({
      where: { userId, status: 'ACTIVE' },
      select: { amount: true, payableAmount: true, durationDays: true, startedAt: true, maturesAt: true, status: true },
      take: 5000,
    }),
    prisma.investment.aggregate({ where: { userId, status: 'PAID' }, _sum: { amount: true, profitAmount: true, payableAmount: true }, _count: { _all: true } }),
    prisma.investment.count({ where: { userId } }),
  ]);

  let principal = 0n;
  let payable = 0n;
  let accrued = 0n;
  let daily = 0n;
  let next: Date | null = null;
  for (const i of active) {
    const a = accrualAt(i, now);
    principal += i.amount;
    payable += i.payableAmount;
    accrued += a.accrued;
    if (a.next) {
      daily += a.dailyAmount;
      if (!next || i.maturesAt < next) next = i.maturesAt;
    }
  }
  const walletTotal = BigInt(Math.round(wallet.total * 100));
  res.json({
    wallet: { available: wallet.available, pendingCashOut: wallet.pendingCashOut },
    hold: {
      runningInvestments: active.length,
      principal: t(principal),
      accruedSoFar: t(accrued), // "ekhon porjonto jomeche"
      payableAtMaturity: t(payable), // "7 din por mot pabe"
      remaining: t(payable - accrued),
      dailyIncrease: t(daily), // protidin koto barche
      nextMaturityAt: next,
    },
    accountTotal: t(walletTotal + accrued),
    projectedTotal: t(walletTotal + payable),
    lifetime: {
      investments: counts,
      completed: paid._count._all,
      totalReturned: t(paid._sum.payableAmount ?? 0n),
      profitEarned: t(paid._sum.profitAmount ?? 0n),
    },
    currency: 'BDT',
    serverTime: now,
  });
});
