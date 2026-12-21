import { Router } from 'express';
import { z } from 'zod';
import type { Request } from 'express';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { audit } from '../../lib/audit';
import { clockNow } from '../../lib/clock';
import { logger } from '../../lib/logger';
import { amountField, poishaToTaka, splitInstallments } from '../../lib/money';
import { requireRole } from '../../middleware/auth';
import { AppError } from '../../middleware/errors';
import { moveFunds } from '../wallet/service';
import { taka, toMarket, toStaff, toUser, type Level } from '../../lib/events';
import { assertProductRules, listInvestors, pageQuery, productBase, productFinance, toOwnerProductDto } from './shared';
import { settleProduct } from '../../jobs/settlement';

/** /api/admin/products  (authenticate adminRouter-e ache) */
export const adminProductsRouter = Router();

const idParam = z.object({ id: z.string().min(1).max(64) });
const reasonBody = z.object({ reason: z.string().trim().min(3).max(300) });
const statusEnum = z.enum(['DRAFT', 'PENDING_REVIEW', 'OPEN', 'FUNDED', 'CLOSED', 'REJECTED', 'CANCELLED', 'SETTLED']);

const include = { company: { select: { id: true, name: true, status: true } } } as const;

adminProductsRouter.get('/', requireRole('ADMIN', 'MODERATOR'), async (req, res) => {
  const q = pageQuery
    .extend({
      status: statusEnum.optional(),
      atRisk: z.enum(['true', 'false']).optional(),
      q: z.string().trim().min(1).max(60).optional(),
    })
    .parse(req.query);
  const rows = await prisma.product.findMany({
    where: {
      ...(q.status ? { status: q.status } : {}),
      ...(q.atRisk ? { atRisk: q.atRisk === 'true' } : {}),
      ...(q.q ? { OR: [{ title: { contains: q.q, mode: 'insensitive' } }, { company: { name: { contains: q.q, mode: 'insensitive' } } }] } : {}),
    },
    include,
    take: q.limit + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const hasMore = rows.length > q.limit;
  const items = (hasMore ? rows.slice(0, q.limit) : rows).map((p) => ({ ...toOwnerProductDto(p), company: p.company }));
  res.json({ items, nextCursor: hasMore ? items[items.length - 1].id : null });
});

/** Product-er puro hisab: koto invest, company koto pelo, escrow-te koto, shortfall... */
adminProductsRouter.get('/:id', requireRole('ADMIN', 'MODERATOR'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const p = await prisma.product.findUnique({ where: { id }, include });
  if (!p) throw new AppError(404, 'NOT_FOUND', 'Product not found');
  res.json({ ...toOwnerProductDto(p, await productFinance(p)), company: p.company });
});

/** Kon user koto invest korlo */
adminProductsRouter.get('/:id/investors', requireRole('ADMIN', 'MODERATOR'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const q = pageQuery.parse(req.query);
  res.json(await listInvestors(id, q.limit, q.cursor));
});

async function load(id: string) {
  const p = await prisma.product.findUnique({ where: { id }, include: { company: { select: { userId: true, status: true } } } });
  if (!p) throw new AppError(404, 'NOT_FOUND', 'Product not found');
  return p;
}

/** Product-er owner company, staff ar marketplace-ke janiye dao ({title} message-e product-er nam hoye jay) */
async function notifyProduct(id: string, type: string, ownerMsg: string, level: Level, extraUsers: { userId: string; message: string }[] = []) {
  const p = await prisma.product.findUnique({ where: { id }, select: { title: true, company: { select: { userId: true } } } });
  if (!p) return;
  toUser(p.company.userId, type, ownerMsg.replace('{title}', `"${p.title}"`), level, id);
  for (const u of extraUsers) toUser(u.userId, `${type}:investor`, u.message.replace('{title}', `"${p.title}"`), 'info', id);
  toStaff(type, undefined, 'info', id);
  toMarket(type, id);
}

const out = async (id: string) => {
  const p = await prisma.product.findUniqueOrThrow({ where: { id }, include });
  return { ...toOwnerProductDto(p, await productFinance(p)), company: p.company };
};

const adminUpdateProductSchema = productBase
  .partial()
  .extend({
    status: statusEnum.optional(),
    frozen: z.boolean().optional(),
    rejectReason: z.string().trim().max(300).nullable().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, 'At least one field must be provided for update');

/** Edit/update product: shudhu ADMIN (problem/correction ba company report-e update) */
adminProductsRouter.patch('/:id', requireRole('ADMIN'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const b = adminUpdateProductSchema.parse(req.body);
  const adminId = req.auth!.id;

  const p = await load(id);
  // Ei status gulo taka shorae: nijer route diye-i korte hobe
  if (b.status !== undefined && b.status !== p.status && ['CANCELLED', 'SETTLED', 'REJECTED'].includes(b.status)) {
    throw new AppError(409, 'INVALID_STATE', 'Use the cancel, reject or settle action: this status moves money.');
  }

  const data: Prisma.ProductUpdateInput = {};
  if (b.title !== undefined) data.title = b.title;
  if (b.description !== undefined) data.description = b.description;
  if (b.images !== undefined) data.images = b.images;
  if (b.minInvest !== undefined) data.minInvest = b.minInvest;
  if (b.maxInvest !== undefined) data.maxInvest = b.maxInvest;
  if (b.targetAmount !== undefined) data.targetAmount = b.targetAmount;
  if (b.profitPercent !== undefined) data.profitBp = Math.round(b.profitPercent * 100);
  if (b.durationDays !== undefined) data.durationDays = b.durationDays;
  if (b.fundingEndsAt !== undefined) data.fundingEndsAt = b.fundingEndsAt ?? null;
  if (b.status !== undefined) data.status = b.status;
  if (b.frozen !== undefined) data.frozen = b.frozen;
  if (b.rejectReason !== undefined) data.rejectReason = b.rejectReason;

  assertProductRules({
    minInvest: (data.minInvest as bigint | undefined) ?? p.minInvest,
    maxInvest: (data.maxInvest as bigint | undefined) ?? p.maxInvest,
    targetAmount: (data.targetAmount as bigint | undefined) ?? p.targetAmount,
    fundingEndsAt: data.fundingEndsAt as Date | undefined,
  });

  await prisma.$transaction(async (tx) => {
    await tx.product.update({
      where: { id },
      data,
    });
    await audit(tx, {
      actorId: adminId,
      action: 'PRODUCT_UPDATED_BY_ADMIN',
      entity: 'Product',
      entityId: id,
      meta: b as unknown as Prisma.InputJsonValue,
      ip: req.ip,
    });
  });

  await notifyProduct(id, 'product:updated', '{title} was updated by administrator.', 'info');
  res.json(await out(id));
});

/** Approve: PENDING_REVIEW -> OPEN. Invest neya shuru. */
adminProductsRouter.post('/:id/approve', requireRole('ADMIN'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const adminId = req.auth!.id;
  const p0 = await load(id);
  if (p0.company.status !== 'APPROVED') throw new AppError(400, 'COMPANY_NOT_ACTIVE', 'Company is not approved');
  if (p0.fundingEndsAt && p0.fundingEndsAt.getTime() <= Date.now()) throw new AppError(400, 'INVALID_PRODUCT', 'fundingEndsAt is in the past');
  const now = await clockNow();
  await prisma.$transaction(async (tx) => {
    const r = await tx.product.updateMany({
      where: { id, status: 'PENDING_REVIEW' },
      data: { status: 'OPEN', openedAt: now, reviewedById: adminId, reviewedAt: now, rejectReason: null },
    });
    if (r.count === 0) throw new AppError(409, 'INVALID_STATE', `Product is ${p0.status}, cannot approve`);
    await audit(tx, { actorId: adminId, action: 'PRODUCT_APPROVED', entity: 'Product', entityId: id, ip: req.ip });
  });
  await notifyProduct(id, 'product:approved', '{title} was approved and is now open for investment.', 'success');
  res.json(await out(id));
});

/** Reject: reserve company-ke ferot, company edit kore abar submit korte pare */
adminProductsRouter.post('/:id/reject', requireRole('ADMIN'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const { reason } = reasonBody.parse(req.body);
  const adminId = req.auth!.id;
  const p0 = await load(id);
  await prisma.$transaction(async (tx) => {
    const r = await tx.product.updateMany({
      where: { id, status: 'PENDING_REVIEW' },
      data: { status: 'REJECTED', rejectReason: reason, reviewedById: adminId, reviewedAt: new Date(), reserveAmount: 0n },
    });
    if (r.count === 0) throw new AppError(409, 'INVALID_STATE', `Product is ${p0.status}, cannot reject`);
    const cur = await tx.product.findUniqueOrThrow({ where: { id } });
    if (p0.reserveAmount > 0n) {
      await moveFunds(tx, {
        userId: p0.company.userId,
        from: 'ESCROW',
        to: 'AVAILABLE',
        amount: p0.reserveAmount,
        type: 'RESERVE_RETURN',
        productId: id,
        refType: 'Product',
        refId: cur.id,
        memo: 'Product rejected: reserve returned',
        createdBy: adminId,
      });
    }
    await audit(tx, { actorId: adminId, action: 'PRODUCT_REJECTED', entity: 'Product', entityId: id, meta: { reason }, ip: req.ip });
  });
  await notifyProduct(id, 'product:rejected', `{title} was rejected: ${reason}. Your reserve is back in your wallet.`, 'warning');
  res.json(await out(id));
});

/** Freeze/Unfreeze: notun invest ar auto payout dui-i bondho (fraud sondeho hole) */
async function setFrozen(req: Request, frozen: boolean) {
  const { id } = idParam.parse(req.params);
  const { reason } = reasonBody.parse(req.body);
  await prisma.$transaction(async (tx) => {
    const r = await tx.product.updateMany({ where: { id, frozen: !frozen }, data: { frozen } });
    if (r.count === 0) {
      const exists = await tx.product.findUnique({ where: { id }, select: { id: true } });
      if (!exists) throw new AppError(404, 'NOT_FOUND', 'Product not found');
      throw new AppError(409, 'INVALID_STATE', frozen ? 'Product is already frozen' : 'Product is not frozen');
    }
    await audit(tx, { actorId: req.auth!.id, action: frozen ? 'PRODUCT_FROZEN' : 'PRODUCT_UNFROZEN', entity: 'Product', entityId: id, meta: { reason }, ip: req.ip });
  });
  await notifyProduct(id, frozen ? 'product:frozen' : 'product:unfrozen', frozen ? `{title} was frozen: ${reason}` : '{title} was unfrozen.', frozen ? 'warning' : 'success');
  return out(id);
}
adminProductsRouter.post('/:id/freeze', requireRole('ADMIN'), async (req, res) => res.json(await setFrozen(req, true)));
adminProductsRouter.post('/:id/unfreeze', requireRole('ADMIN'), async (req, res) => res.json(await setFrozen(req, false)));

/** Notun invest bondho (OPEN -> CLOSED). Ager investment gulo cholte thake. */
adminProductsRouter.post('/:id/close', requireRole('ADMIN'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  await prisma.$transaction(async (tx) => {
    const r = await tx.product.updateMany({ where: { id, status: 'OPEN' }, data: { status: 'CLOSED', closedAt: new Date() } });
    if (r.count === 0) throw new AppError(409, 'INVALID_STATE', 'Only OPEN product can be closed');
    await audit(tx, { actorId: req.auth!.id, action: 'PRODUCT_CLOSED', entity: 'Product', entityId: id, ip: req.ip });
  });
  await notifyProduct(id, 'product:closed', '{title} is closed for new investments.', 'info');
  res.json(await out(id));
});

/**
 * Release: user-der invest kora taka (escrow) theke company-r wallet-e dey. `amount` na dile releasable shob.
 * Release kora taka-r jonno company-ke maturity-r age fund-repayment korte hobe, na hole product AT_RISK.
 */
adminProductsRouter.post('/:id/release', requireRole('ADMIN'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const { amount } = z.object({ amount: amountField(1).optional() }).parse(req.body ?? {});
  const adminId = req.auth!.id;
  const p0 = await load(id);
  if (!['OPEN', 'FUNDED', 'CLOSED'].includes(p0.status)) throw new AppError(409, 'INVALID_STATE', `Product is ${p0.status}, cannot release`);
  if (p0.frozen) throw new AppError(400, 'PRODUCT_FROZEN', 'Product is frozen');
  if (p0.company.status !== 'APPROVED') throw new AppError(400, 'COMPANY_NOT_ACTIVE', 'Company is not approved');

  const releasable = p0.raisedAmount - p0.releasedAmount;
  const amt = amount ?? releasable;
  if (amt <= 0n) throw new AppError(400, 'NOTHING_TO_RELEASE', 'No money to release');
  if (amt > releasable) throw new AppError(400, 'EXCEEDS_RELEASABLE', `Maximum releasable is ${Number(releasable) / 100} Taka`);

  await prisma.$transaction(async (tx) => {
    // optimistic: releasedAmount ager moto thakle tobe
    const r = await tx.product.updateMany({
      where: { id, releasedAmount: p0.releasedAmount, raisedAmount: { gte: p0.releasedAmount + amt }, frozen: false },
      data: { releasedAmount: { increment: amt } },
    });
    if (r.count === 0) throw new AppError(409, 'PRODUCT_CHANGED', 'Product changed, please retry');
    await moveFunds(tx, {
      userId: p0.company.userId,
      from: 'ESCROW',
      to: 'AVAILABLE',
      amount: amt,
      type: 'FUND_RELEASE',
      productId: id,
      refType: 'Product',
      refId: id,
      memo: 'Funds released to company',
      createdBy: adminId,
    });
    await audit(tx, { actorId: adminId, action: 'FUNDS_RELEASED', entity: 'Product', entityId: id, meta: { amountPoisha: amt.toString() }, ip: req.ip });
  });
  await notifyProduct(id, 'product:released', `${taka(amt)} was released to your wallet from {title}.`, 'success');
  res.json(await out(id));
});

/**
 * Cancel: shob ACTIVE investment-er principal user-der Available-e ferot (REFUNDED), baki escrow company-ke.
 * Escrow-te principal-er jonno taka na thakle (company-ke release kora hoyeche) 409 + shortfall dey:
 * company age fund-repayment korbe, tarpor abar cancel.
 */
adminProductsRouter.post('/:id/cancel', requireRole('ADMIN'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const { reason } = reasonBody.parse(req.body);
  const adminId = req.auth!.id;
  const p0 = await load(id);
  if (!['OPEN', 'FUNDED', 'CLOSED'].includes(p0.status)) throw new AppError(409, 'INVALID_STATE', `Product is ${p0.status}, cannot cancel`);

  const refunded = await prisma.$transaction(
    async (tx) => {
      const claimed = await tx.product.updateMany({
        where: { id, status: { in: ['OPEN', 'FUNDED', 'CLOSED'] } },
        data: { status: 'CANCELLED', closedAt: new Date(), atRisk: false },
      });
      if (claimed.count === 0) throw new AppError(409, 'INVALID_STATE', 'Product changed, please retry');
      const active = await tx.investment.findMany({ where: { productId: id, status: 'ACTIVE' }, orderBy: { createdAt: 'asc' } });
      const need = active.reduce((s, i) => s + i.amount, 0n);
      const cur = await tx.product.findUniqueOrThrow({ where: { id } });
      if (cur.escrow < need) {
        throw new AppError(409, 'ESCROW_SHORTFALL', `Escrow is short by ${Number(need - cur.escrow) / 100} Taka. Company must fund repayment first.`);
      }
      // Shob investment ek updateMany-te (row proti update-er bodole). Wallet-er moveFunds ekhono row proti (wallet/service.ts)
      await tx.investment.updateMany({ where: { id: { in: active.map((i) => i.id) } }, data: { status: 'REFUNDED', paidAt: new Date() } });
      for (const i of active) {
        await moveFunds(tx, {
          userId: i.userId,
          from: 'ESCROW',
          to: 'AVAILABLE',
          amount: i.amount,
          type: 'INVEST_REFUND',
          productId: id,
          refType: 'Investment',
          refId: i.id,
          memo: 'Product cancelled: principal refunded',
          createdBy: adminId,
        });
      }
      const left = (await tx.product.findUniqueOrThrow({ where: { id } })).escrow;
      if (left > 0n) {
        await moveFunds(tx, {
          userId: p0.company.userId,
          from: 'ESCROW',
          to: 'AVAILABLE',
          amount: left,
          type: 'ESCROW_RETURN',
          productId: id,
          refType: 'Product',
          refId: id,
          memo: 'Product cancelled: remaining escrow returned',
          createdBy: adminId,
        });
      }
      await audit(tx, { actorId: adminId, action: 'PRODUCT_CANCELLED', entity: 'Product', entityId: id, meta: { reason, refunded: active.length }, ip: req.ip });
      return active.map((i) => ({ userId: i.userId, amount: i.amount }));
    },
    { timeout: 60_000, maxWait: 10_000 },
  );
  await notifyProduct(
    id,
    'product:cancelled',
    `{title} was cancelled: ${reason}`,
    'warning',
    refunded.map((r) => ({ userId: r.userId, message: `{title} was cancelled. ${taka(r.amount)} was refunded to your wallet.` })),
  );
  res.json({ ...(await out(id)), refundedInvestments: refunded.length });
});

const bulkSettleSchema = z.object({
  mode: z.enum(['FULL', 'ACCRUED', 'PRINCIPAL']),
  days: z.number().int().min(0).max(365).optional(),
  reason: z.string().trim().min(3, 'Reason must be at least 3 characters').max(300),
});

/** Bulk early settle all active investments of a product: shudhu ADMIN */
adminProductsRouter.post('/:id/settle-investments-early', requireRole('ADMIN'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = bulkSettleSchema.parse(req.body);
  const adminId = req.auth!.id;
  const now = await clockNow();

  const p = await load(id);
  const activeInvestments = await prisma.investment.findMany({
    where: { productId: id, status: 'ACTIVE' },
    include: { user: { select: { id: true, username: true } } },
    orderBy: { createdAt: 'asc' },
  });

  if (activeInvestments.length === 0) {
    throw new AppError(400, 'NO_ACTIVE_INVESTMENTS', 'No active investments found to settle for this product');
  }

  // Calculate payouts for each
  const payouts = activeInvestments.map((inv) => {
    const elapsedMs = Math.max(0, now.getTime() - inv.startedAt.getTime());
    const actualDaysElapsed = Math.min(inv.durationDays, Math.floor(elapsedMs / 86_400_000));
    const targetDays = body.days !== undefined ? Math.min(inv.durationDays, Math.max(0, body.days)) : actualDaysElapsed;
    const parts = splitInstallments(inv.profitAmount, inv.durationDays);
    let earnedProfit = 0n;
    for (let i = 0; i < targetDays; i++) earnedProfit += parts[i];

    let amt = inv.payableAmount;
    let prof = inv.profitAmount;
    if (body.mode === 'ACCRUED') {
      amt = inv.amount + earnedProfit;
      prof = earnedProfit;
    } else if (body.mode === 'PRINCIPAL') {
      amt = inv.amount;
      prof = 0n;
    }
    return { inv, payoutAmount: amt, profitAmount: prof, targetDays };
  });

  const totalRequired = payouts.reduce((sum, item) => sum + item.payoutAmount, 0n);
  const curProduct = await prisma.product.findUniqueOrThrow({ where: { id } });
  if (curProduct.escrow < totalRequired) {
    throw new AppError(
      400,
      'ESCROW_INSUFFICIENT',
      `Product escrow only has ${poishaToTaka(curProduct.escrow)} Taka. Need ${poishaToTaka(totalRequired)} Taka.`,
    );
  }

  await prisma.$transaction(async (tx) => {
    for (const item of payouts) {
      // Claim: onno request/scheduler agei pay kore thakle puro batch rollback (double payout na)
      const claimed = await tx.investment.updateMany({
        where: { id: item.inv.id, status: 'ACTIVE' },
        data: {
          status: 'PAID',
          paidAt: now,
          payableAmount: item.payoutAmount,
          profitAmount: item.profitAmount,
        },
      });
      if (claimed.count !== 1) throw new AppError(409, 'INVALID_STATE', 'Investments changed while settling. Try again.');

      await moveFunds(tx, {
        userId: item.inv.userId,
        from: 'ESCROW',
        to: 'AVAILABLE',
        amount: item.payoutAmount,
        type: 'INVEST_PAYOUT',
        productId: id,
        refType: 'Investment',
        refId: item.inv.id,
        memo: `Bulk early settlement (${body.mode}, ${item.targetDays} days): ${body.reason}`,
        createdBy: adminId,
      });
    }

    await audit(tx, {
      actorId: adminId,
      action: 'PRODUCT_INVESTMENTS_SETTLED_EARLY',
      entity: 'Product',
      entityId: id,
      meta: {
        mode: body.mode,
        count: payouts.length,
        totalPayoutPoisha: totalRequired.toString(),
        totalPayoutTaka: poishaToTaka(totalRequired),
        reason: body.reason,
      },
      ip: req.ip,
    });
  });

  // Settle job pore abar chesta kore; ekhane fail hole response atkabo na, kintu log korbo (silent catch na)
  await settleProduct(id).catch((err: unknown) => {
    logger.error({ err, productId: id }, 'settle after bulk early settlement failed');
    return false;
  });

  for (const item of payouts) {
    toUser(
      item.inv.userId,
      'invest:paid',
      `"${p.title}" early settlement: ${taka(item.payoutAmount)} was added to your wallet (${body.mode}).`,
      'success',
      id,
    );
  }
  toStaff('product:investments_settled', `Admin settled ${payouts.length} investments early for "${p.title}"`, 'info', id);

  res.json({
    success: true,
    message: `Successfully settled ${payouts.length} investments early`,
    settledCount: payouts.length,
    totalPayout: poishaToTaka(totalRequired),
    mode: body.mode,
  });
});
