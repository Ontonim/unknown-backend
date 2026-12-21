import { z } from 'zod';
import type { Product } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { amountField, poishaToTaka, profitOf } from '../../lib/money';
import { AppError } from '../../middleware/errors';

export const t = poishaToTaka;

/** Company-r input. Taka (max 2 decimal) -> poisha, profitPercent -> basis points */
export const productBase = z.object({
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().min(10).max(5000),
  images: z.array(z.url().max(500)).max(8).default([]),
  minInvest: amountField(1),
  maxInvest: amountField(1),
  targetAmount: amountField(1),
  profitPercent: z
    .number()
    .min(0.01)
    .max(100)
    .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'Maximum 2 decimal places allowed'),
  durationDays: z.number().int().min(1).max(365),
  fundingEndsAt: z.coerce.date().optional(),
});

export function assertProductRules(p: { minInvest: bigint; maxInvest: bigint; targetAmount: bigint; fundingEndsAt?: Date | null }) {
  if (p.minInvest > p.maxInvest) throw new AppError(400, 'INVALID_PRODUCT', 'minInvest cannot be greater than maxInvest');
  if (p.maxInvest > p.targetAmount) throw new AppError(400, 'INVALID_PRODUCT', 'maxInvest cannot be greater than targetAmount');
  if (p.fundingEndsAt && p.fundingEndsAt.getTime() <= Date.now()) {
    throw new AppError(400, 'INVALID_PRODUCT', 'fundingEndsAt must be in the future');
  }
}

export const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(64).optional(),
});

/** Reserve = target-er total profit. Submit-e company wallet theke escrow-te lock hoy. */
export const reserveFor = (p: { targetAmount: bigint; profitBp: number }) => profitOf(p.targetAmount, p.profitBp / 100);

/** Public/marketplace DTO */
export function toProductDto(p: Product, company?: { name: string } | null) {
  const remaining = p.targetAmount - p.raisedAmount;
  return {
    id: p.id,
    title: p.title,
    description: p.description,
    images: p.images,
    company: company ? { name: company.name } : undefined,
    minInvest: t(p.minInvest),
    maxInvest: t(p.maxInvest),
    targetAmount: t(p.targetAmount),
    raisedAmount: t(p.raisedAmount),
    remainingAmount: t(remaining),
    fundedPercent: p.targetAmount > 0n ? Math.floor(Number((p.raisedAmount * 10000n) / p.targetAmount)) / 100 : 0,
    profitPercent: p.profitBp / 100,
    durationDays: p.durationDays,
    // 100 tk invest korle koto pabe (UI preview)
    exampleReturn: { invest: 100, receive: t(100_00n + profitOf(100_00n, p.profitBp / 100)), afterDays: p.durationDays },
    status: p.status,
    fundingEndsAt: p.fundingEndsAt,
    frozen: p.frozen,
    openedAt: p.openedAt,
    createdAt: p.createdAt,
  };
}

/** Company + Admin DTO: public info + review/finance info */
export function toOwnerProductDto(p: Product, fin?: ReturnType<typeof financeOf>) {
  return {
    ...toProductDto(p),
    rejectReason: p.rejectReason,
    reviewedAt: p.reviewedAt,
    closedAt: p.closedAt,
    atRisk: p.atRisk,
    reserveRequired: t(reserveFor(p)),
    reserveAmount: t(p.reserveAmount),
    releasedAmount: t(p.releasedAmount),
    escrow: t(p.escrow),
    ...(fin ? { finance: fin } : {}),
  };
}

/**
 * Product-er taka-r obostha.
 *  obligations = ekhono ACTIVE shob investment-er payable (maturity-te user-ra jeta pabe)
 *  shortfall   = obligations - escrow (company ke eta fund-repayment korte hobe)
 *  releasable  = admin company-ke ekhono jeta dite pare (invested - already released)
 */
export const productFinance = async (p: Product) => financeOf(p, await financeRows(p.id));

/**
 * Finance-er DB kaj: char-ta ek shathe (1 RTT). Shudhu productId lage, tai product porar shathe-o chalano jay.
 * investorCount = COUNT(DISTINCT): age groupBy shob userId memory-te anto (O(U) data), ekhon ek-ta shongkhya.
 */
export const financeRows = (productId: string) =>
  Promise.all([
    prisma.investment.aggregate({ where: { productId, status: 'ACTIVE' }, _sum: { payableAmount: true, amount: true }, _count: { _all: true } }),
    prisma.investment.aggregate({ where: { productId, status: 'PAID' }, _sum: { payableAmount: true }, _count: { _all: true } }),
    prisma.investment.findFirst({ where: { productId, status: 'ACTIVE' }, orderBy: { maturesAt: 'asc' }, select: { maturesAt: true } }),
    prisma.$queryRaw<[{ n: bigint }]>`SELECT COUNT(DISTINCT "userId") AS "n" FROM "investments" WHERE "productId" = ${productId}`,
  ]);

/** Hisab (DB chhara) */
export function financeOf(p: Product, [active, paid, next, [{ n: investors }]]: Awaited<ReturnType<typeof financeRows>>) {
  const obligations = active._sum.payableAmount ?? 0n;
  const shortfall = obligations > p.escrow ? obligations - p.escrow : 0n;
  return {
    investorCount: Number(investors),
    activeInvestments: active._count._all,
    activePrincipal: t(active._sum.amount ?? 0n),
    obligations: t(obligations),
    escrow: t(p.escrow),
    shortfall: t(shortfall),
    releasable: t(p.raisedAmount - p.releasedAmount),
    released: t(p.releasedAmount),
    paidToInvestors: t(paid._sum.payableAmount ?? 0n),
    paidInvestments: paid._count._all,
    nextMaturityAt: next?.maturesAt ?? null,
  };
}

export async function listInvestors(productId: string, limit: number, cursor?: string) {
  const rows = await prisma.investment.findMany({
    where: { productId },
    include: { user: { select: { publicId: true, username: true } } },
    take: limit + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const hasMore = rows.length > limit;
  const items = (hasMore ? rows.slice(0, limit) : rows).map((i) => ({
    id: i.id,
    user: i.user,
    amount: t(i.amount),
    payable: t(i.payableAmount),
    status: i.status,
    startedAt: i.startedAt,
    maturesAt: i.maturesAt,
    paidAt: i.paidAt,
  }));
  return { items, nextCursor: hasMore ? items[items.length - 1].id : null };
}
