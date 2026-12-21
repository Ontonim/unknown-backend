import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { poishaToTaka } from '../../lib/money';
import { requireRole } from '../../middleware/auth';
import { AppError } from '../../middleware/errors';
import { getWalletSummary, listLedger } from '../wallet/service';

export const adminFinanceRouter = Router(); // /api/admin/finance  (authenticate already applied)

type TopProductRow = { id: string; title: string; invested: bigint; investments: bigint };

/**
 * Admin-er "shob taka-r hisab". `balanced: true` mane:
 *   (shob deposit approve) - (shob cash-out paid) == (shob wallet-er available + locked) + (shob product-er escrow)
 * false hole kothao taka ulta-palta hoyeche (investigate koro).
 */
adminFinanceRouter.get('/summary', requireRole('ADMIN', 'MODERATOR'), async (_req, res) => {
  const [ledger, wallets, escrowAgg, depositsPending, withdrawalsPending, companiesPending, productsPending] = await Promise.all([
    prisma.ledgerEntry.groupBy({ by: ['type'], _sum: { amount: true }, _count: { _all: true } }),
    prisma.wallet.aggregate({ _sum: { available: true, locked: true }, _count: { _all: true } }),
    prisma.product.aggregate({ _sum: { escrow: true } }),
    prisma.depositRequest.aggregate({ where: { status: 'PENDING' }, _sum: { amount: true }, _count: { _all: true } }),
    prisma.withdrawRequest.aggregate({ where: { status: 'PENDING' }, _sum: { amount: true }, _count: { _all: true } }),
    prisma.companyProfile.count({ where: { status: 'PENDING' } }),
    prisma.product.count({ where: { status: 'PENDING_REVIEW' } }),
  ]);
  const sum = (t: string) => ledger.find((l) => l.type === t)?._sum.amount ?? 0n;
  const deposited = sum('DEPOSIT');
  const paidOut = sum('WITHDRAW_PAID');
  const available = wallets._sum.available ?? 0n;
  const locked = wallets._sum.locked ?? 0n;
  const escrow = escrowAgg._sum.escrow ?? 0n;

  res.json({
    totalDeposited: poishaToTaka(deposited),
    totalPaidOut: poishaToTaka(paidOut),
    inWalletsAvailable: poishaToTaka(available),
    inWalletsPendingCashOut: poishaToTaka(locked),
    inEscrow: poishaToTaka(escrow), // admin-er kache hold kora (product escrow)
    wallets: wallets._count._all,
    pending: {
      deposits: { count: depositsPending._count._all, amount: poishaToTaka(depositsPending._sum.amount ?? 0n) },
      cashOuts: { count: withdrawalsPending._count._all, amount: poishaToTaka(withdrawalsPending._sum.amount ?? 0n) },
      companies: companiesPending,
      products: productsPending,
    },
    balanced: deposited - paidOut === available + locked + escrow,
  });
});

/** Je-kono user/company-er wallet + ledger (admin/moderator) */
adminFinanceRouter.get('/users/:id/wallet', requireRole('ADMIN', 'MODERATOR'), async (req, res) => {
  const { id } = z.object({ id: z.string().min(1).max(64) }).parse(req.params);
  const q = z
    .object({ limit: z.coerce.number().int().min(1).max(100).default(20), cursor: z.string().max(64).optional() })
    .parse(req.query);
  // Tin-ta ek shathe (3 → 1 RTT). User na thakle wallet/ledger-er result fele dewa hoy, kichu dekhano hoy na
  const [user, wallet, ledger] = await Promise.all([
    prisma.user.findUnique({ where: { id }, select: { id: true, publicId: true, username: true, role: true } }),
    getWalletSummary(id),
    listLedger(id, q.limit, q.cursor),
  ]);
  if (!user) throw new AppError(404, 'NOT_FOUND', 'User not found');
  res.json({ user, wallet, ledger });
});

/** Audit log: kon admin ki korse */
adminFinanceRouter.get('/audit', requireRole('ADMIN'), async (req, res) => {
  const q = z
    .object({
      action: z.string().trim().max(50).optional(),
      entity: z.string().trim().max(50).optional(),
      limit: z.coerce.number().int().min(1).max(100).default(20),
      cursor: z.string().max(64).optional(),
    })
    .parse(req.query);
  const rows = await prisma.auditLog.findMany({
    where: { ...(q.action ? { action: q.action } : {}), ...(q.entity ? { entity: q.entity } : {}) },
    take: q.limit + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const hasMore = rows.length > q.limit;
  const items = hasMore ? rows.slice(0, q.limit) : rows;
  res.json({ items, nextCursor: hasMore ? items[items.length - 1].id : null });
});

/**
 * Admin dashboard: kon user koto invest korlo, company koto pelo, admin-er kache koto, ki ki at-risk.
 */
adminFinanceRouter.get('/dashboard', requireRole('ADMIN', 'MODERATOR'), async (_req, res) => {
  const [activeInv, paidInv, refundedInv, products, byStatus, released, atRisk, top, dueSoon] = await Promise.all([
    prisma.investment.aggregate({ where: { status: 'ACTIVE' }, _sum: { amount: true, payableAmount: true, profitAmount: true }, _count: { _all: true } }),
    prisma.investment.aggregate({ where: { status: 'PAID' }, _sum: { amount: true, payableAmount: true, profitAmount: true }, _count: { _all: true } }),
    prisma.investment.aggregate({ where: { status: 'REFUNDED' }, _sum: { amount: true }, _count: { _all: true } }),
    prisma.product.aggregate({ _sum: { escrow: true, raisedAmount: true, releasedAmount: true, reserveAmount: true } }),
    prisma.product.groupBy({ by: ['status'], _count: { _all: true } }),
    prisma.ledgerEntry.aggregate({ where: { type: 'FUND_RELEASE' }, _sum: { amount: true } }),
    prisma.product.findMany({
      where: { atRisk: true },
      select: { id: true, title: true, escrow: true, frozen: true, company: { select: { name: true } } },
      take: 50,
    }),
    // Top 5 product title shoho ek query-te (age groupBy-r por alada product.findMany, ek RTT beshi)
    prisma.$queryRaw<TopProductRow[]>`
      SELECT p."id", p."title", SUM(i."amount")::bigint AS "invested", COUNT(*)::bigint AS "investments"
      FROM "investments" i JOIN "products" p ON p."id" = i."productId"
      GROUP BY p."id", p."title"
      ORDER BY "invested" DESC
      LIMIT 5`,
    prisma.investment.aggregate({
      where: { status: 'ACTIVE', maturesAt: { lte: new Date(Date.now() + 86_400_000) } },
      _sum: { payableAmount: true },
      _count: { _all: true },
    }),
  ]);
  const t = poishaToTaka;
  res.json({
    investments: {
      active: { count: activeInv._count._all, principal: t(activeInv._sum.amount ?? 0n), payable: t(activeInv._sum.payableAmount ?? 0n), profitOwed: t(activeInv._sum.profitAmount ?? 0n) },
      paid: { count: paidInv._count._all, totalPaidToUsers: t(paidInv._sum.payableAmount ?? 0n), profitPaid: t(paidInv._sum.profitAmount ?? 0n) },
      refunded: { count: refundedInv._count._all, amount: t(refundedInv._sum.amount ?? 0n) },
    },
    products: {
      byStatus: Object.fromEntries(byStatus.map((s) => [s.status, s._count._all])),
      totalRaised: t(products._sum.raisedAmount ?? 0n),
      releasedToCompanies: t(released._sum.amount ?? 0n),
      reservesHeld: t(products._sum.reserveAmount ?? 0n),
      inEscrow: t(products._sum.escrow ?? 0n),
    },
    maturingNext24h: { count: dueSoon._count._all, amount: t(dueSoon._sum.payableAmount ?? 0n) },
    atRiskProducts: atRisk.map((p) => ({ id: p.id, title: p.title, company: p.company.name, escrow: t(p.escrow), frozen: p.frozen })),
    topProducts: top.map((x) => ({ id: x.id, title: x.title, investments: Number(x.investments), invested: t(x.invested) })),
  });
});
