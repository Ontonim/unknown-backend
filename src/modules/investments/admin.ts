import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { audit } from '../../lib/audit';
import { clockNow } from '../../lib/clock';
import { poishaToTaka, takaToPoisha, splitInstallments } from '../../lib/money';
import { requireRole } from '../../middleware/auth';
import { AppError } from '../../middleware/errors';
import { moveFunds } from '../wallet/service';
import { taka, toStaff, toUser } from '../../lib/events';
import { settleProduct } from '../../jobs/settlement';
import { accrualAt, DAY_MS } from '../../lib/accrual';
import { toInvestmentDto, toScheduleDto } from './dto';

export const adminInvestmentsRouter = Router();

const idParam = z.object({ id: z.string().min(1).max(64) });

const listQuery = z.object({
  status: z.enum(['ACTIVE', 'PAID', 'REFUNDED']).optional(),
  productId: z.string().min(1).max(64).optional(),
  userId: z.string().min(1).max(64).optional(),
  q: z.string().trim().min(1).max(60).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(64).optional(),
});

const invInclude = {
  user: { select: { id: true, publicId: true, username: true, mobile: true, status: true } },
  product: {
    select: {
      id: true,
      title: true,
      images: true,
      status: true,
      escrow: true,
      profitBp: true,
      durationDays: true,
      company: { select: { id: true, name: true } },
    },
  },
} as const;

/** List all investments: ADMIN, MODERATOR */
adminInvestmentsRouter.get('/', requireRole('ADMIN', 'MODERATOR'), async (req, res) => {
  const q = listQuery.parse(req.query);
  const now = await clockNow();

  const rows = await prisma.investment.findMany({
    where: {
      ...(q.status ? { status: q.status } : {}),
      ...(q.productId ? { productId: q.productId } : {}),
      ...(q.userId ? { userId: q.userId } : {}),
      ...(q.q
        ? {
            OR: [
              { user: { username: { contains: q.q.toLowerCase() } } },
              { user: { publicId: q.q } },
              { product: { title: { contains: q.q, mode: 'insensitive' } } },
            ],
          }
        : {}),
    },
    include: invInclude,
    take: q.limit + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
  });

  const hasMore = rows.length > q.limit;
  const items = (hasMore ? rows.slice(0, q.limit) : rows).map((i) => ({
    ...toInvestmentDto(i, now),
    user: i.user,
    product: {
      id: i.product.id,
      title: i.product.title,
      status: i.product.status,
      escrow: poishaToTaka(i.product.escrow),
      company: i.product.company?.name ?? null,
    },
  }));

  res.json({ items, nextCursor: hasMore ? items[items.length - 1].id : null });
});

/** Helper: calculate early payout amounts for different modes */
function computeEarlyPayout(
  inv: {
    amount: bigint;
    profitAmount: bigint;
    payableAmount: bigint;
    durationDays: number;
    startedAt: Date;
    maturesAt: Date;
  },
  now: Date,
  mode: 'FULL' | 'ACCRUED' | 'PRINCIPAL' | 'CUSTOM',
  options?: { days?: number; customAmount?: bigint },
) {
  const elapsedMs = Math.max(0, now.getTime() - inv.startedAt.getTime());
  const actualDaysElapsed = Math.min(inv.durationDays, Math.floor(elapsedMs / DAY_MS));
  const profitParts = splitInstallments(inv.profitAmount, inv.durationDays);

  let targetDays = actualDaysElapsed;
  if (options?.days !== undefined) {
    targetDays = Math.min(inv.durationDays, Math.max(0, options.days));
  }

  let earnedProfit = 0n;
  for (let i = 0; i < targetDays; i++) {
    earnedProfit += profitParts[i];
  }

  let payoutAmount = 0n;
  let profitPaid = 0n;

  if (mode === 'FULL') {
    payoutAmount = inv.payableAmount;
    profitPaid = inv.profitAmount;
    targetDays = inv.durationDays;
  } else if (mode === 'ACCRUED') {
    profitPaid = earnedProfit;
    payoutAmount = inv.amount + earnedProfit;
  } else if (mode === 'PRINCIPAL') {
    profitPaid = 0n;
    payoutAmount = inv.amount;
    targetDays = 0;
  } else if (mode === 'CUSTOM') {
    if (!options?.customAmount || options.customAmount <= 0n) {
      throw new AppError(400, 'INVALID_AMOUNT', 'Custom amount must be positive');
    }
    payoutAmount = options.customAmount;
    profitPaid = payoutAmount > inv.amount ? payoutAmount - inv.amount : 0n;
  }

  return {
    payoutAmount,
    profitPaid,
    targetDays,
    actualDaysElapsed,
  };
}

/** Get single investment full detail & early payout preview options: ADMIN, MODERATOR */
adminInvestmentsRouter.get('/:id', requireRole('ADMIN', 'MODERATOR'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const now = await clockNow();

  const inv = await prisma.investment.findUnique({
    where: { id },
    include: invInclude,
  });
  if (!inv) throw new AppError(404, 'NOT_FOUND', 'Investment not found');

  const accruedCalc = computeEarlyPayout(inv, now, 'ACCRUED');
  const fullCalc = computeEarlyPayout(inv, now, 'FULL');

  res.json({
    investment: toInvestmentDto(inv, now),
    user: inv.user,
    product: {
      id: inv.product.id,
      title: inv.product.title,
      status: inv.product.status,
      escrow: poishaToTaka(inv.product.escrow),
      company: inv.product.company?.name ?? null,
    },
    schedule: toScheduleDto(inv, now),
    earlyPayoutPreview: {
      actualDaysElapsed: accruedCalc.actualDaysElapsed,
      totalDurationDays: inv.durationDays,
      productEscrowAvailable: poishaToTaka(inv.product.escrow),
      options: {
        FULL: {
          description: `Full ${inv.durationDays} days return (Principal + full profit)`,
          principal: poishaToTaka(inv.amount),
          profit: poishaToTaka(fullCalc.profitPaid),
          totalPayout: poishaToTaka(fullCalc.payoutAmount),
          canAfford: inv.product.escrow >= fullCalc.payoutAmount,
        },
        ACCRUED: {
          description: `Accrued return for ${accruedCalc.actualDaysElapsed} elapsed days (Principal + pro-rated profit)`,
          days: accruedCalc.actualDaysElapsed,
          principal: poishaToTaka(inv.amount),
          profit: poishaToTaka(accruedCalc.profitPaid),
          totalPayout: poishaToTaka(accruedCalc.payoutAmount),
          canAfford: inv.product.escrow >= accruedCalc.payoutAmount,
        },
        PRINCIPAL_ONLY: {
          description: 'Refund principal investment only (0 profit)',
          principal: poishaToTaka(inv.amount),
          profit: 0,
          totalPayout: poishaToTaka(inv.amount),
          canAfford: inv.product.escrow >= inv.amount,
        },
      },
    },
  });
});

const earlySettleSchema = z
  .object({
    mode: z.enum(['FULL', 'ACCRUED', 'PRINCIPAL', 'CUSTOM']),
    days: z.number().int().min(0).max(365).optional(),
    customAmount: z
      .number()
      .min(0.01)
      .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'Max 2 decimal places')
      .transform(takaToPoisha)
      .optional(),
    reason: z.string().trim().min(3, 'Reason must be at least 3 characters').max(300),
  })
  .refine((d) => (d.mode === 'CUSTOM' ? !!d.customAmount : true), 'customAmount is required when mode is CUSTOM');

/** Settle investment early: shudhu ADMIN (FULL 7 days return, ACCRUED days return, PRINCIPAL, or CUSTOM) */
adminInvestmentsRouter.post('/:id/settle-early', requireRole('ADMIN'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = earlySettleSchema.parse(req.body);
  const adminId = req.auth!.id;
  const now = await clockNow();

  const inv = await prisma.investment.findUnique({
    where: { id },
    include: {
      user: { select: { id: true, username: true, publicId: true } },
      product: { select: { id: true, title: true, status: true, escrow: true, frozen: true } },
    },
  });
  if (!inv) throw new AppError(404, 'NOT_FOUND', 'Investment not found');
  if (inv.status !== 'ACTIVE') {
    throw new AppError(409, 'INVALID_STATE', `Investment is already ${inv.status}, cannot settle early`);
  }
  if (inv.product.frozen) {
    throw new AppError(400, 'PRODUCT_FROZEN', 'Product is frozen, unfreeze first');
  }

  const { payoutAmount, profitPaid, targetDays, actualDaysElapsed } = computeEarlyPayout(inv, now, body.mode, {
    days: body.days,
    customAmount: body.customAmount,
  });

  if (payoutAmount <= 0n) {
    throw new AppError(400, 'INVALID_AMOUNT', 'Payout amount must be positive');
  }

  if (inv.product.escrow < payoutAmount) {
    throw new AppError(
      400,
      'ESCROW_INSUFFICIENT',
      `Product escrow only has ${poishaToTaka(inv.product.escrow)} Taka. Need ${poishaToTaka(payoutAmount)} Taka. Company must fund repayment first.`,
    );
  }

  await prisma.$transaction(async (tx) => {
    const claimed = await tx.investment.updateMany({
      where: { id, status: 'ACTIVE' },
      data: {
        status: 'PAID',
        paidAt: now,
        payableAmount: payoutAmount,
        profitAmount: profitPaid,
      },
    });
    if (claimed.count === 0) {
      throw new AppError(409, 'ALREADY_PAID', 'Investment is no longer ACTIVE');
    }

    await moveFunds(tx, {
      userId: inv.userId,
      from: 'ESCROW',
      to: 'AVAILABLE',
      amount: payoutAmount,
      type: 'INVEST_PAYOUT',
      productId: inv.productId,
      refType: 'Investment',
      refId: inv.id,
      memo: `Early settlement (${body.mode}, ${targetDays} days): ${body.reason}`,
      createdBy: adminId,
    });

    await audit(tx, {
      actorId: adminId,
      action: 'INVESTMENT_EARLY_SETTLED',
      entity: 'Investment',
      entityId: id,
      meta: {
        mode: body.mode,
        targetDays,
        actualDaysElapsed,
        payoutPoisha: payoutAmount.toString(),
        profitPoisha: profitPaid.toString(),
        payoutTaka: poishaToTaka(payoutAmount),
        reason: body.reason,
      },
      ip: req.ip,
    });
  });

  // If this was the last active investment, automatically settle the product
  await settleProduct(inv.productId).catch(() => false);

  toUser(
    inv.userId,
    'invest:paid',
    `"${inv.product.title}" early settlement: ${taka(payoutAmount)} was added to your wallet (${body.mode} mode: ${targetDays} days).`,
    'success',
    inv.productId,
  );
  toStaff(
    'invest:early_settled',
    `Admin settled investment of ${taka(payoutAmount)} early (${body.mode}) for user "${inv.user.username}"`,
    'info',
    inv.productId,
  );

  res.json({
    success: true,
    message: 'Investment early settlement completed successfully',
    mode: body.mode,
    daysPaid: targetDays,
    payoutAmount: poishaToTaka(payoutAmount),
    profitPaid: poishaToTaka(profitPaid),
    principalReturned: poishaToTaka(inv.amount),
  });
});

const rescheduleSchema = z.object({
  maturesAt: z.coerce.date().refine((d) => !isNaN(d.getTime()), 'Invalid date format'),
  durationDays: z.number().int().min(1).max(365).optional(),
  reason: z.string().trim().min(3, 'Reason must be at least 3 characters').max(300),
});

/** Reschedule / change maturity date of an investment: shudhu ADMIN */
adminInvestmentsRouter.patch('/:id/reschedule', requireRole('ADMIN'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = rescheduleSchema.parse(req.body);
  const adminId = req.auth!.id;
  const now = await clockNow();

  const inv = await prisma.investment.findUnique({
    where: { id },
    include: {
      user: { select: { id: true, username: true, publicId: true } },
      product: { select: { id: true, title: true, status: true } },
    },
  });
  if (!inv) throw new AppError(404, 'NOT_FOUND', 'Investment not found');
  if (inv.status !== 'ACTIVE') {
    throw new AppError(409, 'INVALID_STATE', `Investment is ${inv.status}, only ACTIVE investments can be rescheduled`);
  }

  if (body.maturesAt.getTime() <= inv.startedAt.getTime()) {
    throw new AppError(400, 'INVALID_DATE', 'maturesAt cannot be earlier than investment startedAt');
  }

  await prisma.$transaction(async (tx) => {
    await tx.investment.update({
      where: { id },
      data: {
        maturesAt: body.maturesAt,
        ...(body.durationDays !== undefined ? { durationDays: body.durationDays } : {}),
      },
    });

    await audit(tx, {
      actorId: adminId,
      action: 'INVESTMENT_RESCHEDULED',
      entity: 'Investment',
      entityId: id,
      meta: {
        oldMaturesAt: inv.maturesAt,
        newMaturesAt: body.maturesAt,
        oldDurationDays: inv.durationDays,
        newDurationDays: body.durationDays ?? inv.durationDays,
        reason: body.reason,
      },
      ip: req.ip,
    });
  });

  const updated = await prisma.investment.findUniqueOrThrow({
    where: { id },
    include: { product: { select: { id: true, title: true, images: true, company: { select: { name: true } } } } },
  });

  const formattedDate = body.maturesAt.toISOString().split('T')[0];
  toUser(
    inv.userId,
    'invest:rescheduled',
    `Your investment in "${inv.product.title}" maturity date was rescheduled to ${formattedDate}: ${body.reason}`,
    'info',
    inv.productId,
  );
  toStaff(
    'invest:rescheduled',
    `Admin rescheduled investment for user "${inv.user.username}" to ${formattedDate}`,
    'info',
    inv.productId,
  );

  res.json({
    success: true,
    message: 'Investment maturity date rescheduled successfully',
    investment: toInvestmentDto(updated, now),
  });
});

