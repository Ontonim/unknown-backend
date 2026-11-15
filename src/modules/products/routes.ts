import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { clockNow } from '../../lib/clock';
import { amountField, profitOf } from '../../lib/money';
import { taka, toMarket, toStaff, toUser } from '../../lib/events';
import { authenticate, requireRole } from '../../middleware/auth';
import { AppError } from '../../middleware/errors';
import { DAY_MS } from '../../lib/accrual';
import { moveFunds } from '../wallet/service';
import { pageQuery, toProductDto } from './shared';
import { toInvestmentDto } from '../investments/dto';

/** Public marketplace: /api/products */
export const productsRouter = Router();

const idParam = z.object({ id: z.string().min(1).max(64) });

/** Invest neya jay emon product (OPEN) + target pura hoye jaowa (FUNDED). Login lage na. */
productsRouter.get('/', async (req, res) => {
  const q = pageQuery
    .extend({
      q: z.string().trim().min(1).max(60).optional(),
      sort: z.enum(['newest', 'profit', 'ending']).default('newest'),
    })
    .parse(req.query);
  const rows = await prisma.product.findMany({
    where: {
      status: { in: ['OPEN', 'FUNDED'] },
      frozen: false,
      company: { status: 'APPROVED' },
      ...(q.q ? { OR: [{ title: { contains: q.q, mode: 'insensitive' } }, { company: { name: { contains: q.q, mode: 'insensitive' } } }] } : {}),
    },
    include: { company: { select: { name: true } } },
    take: q.limit + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    orderBy:
      q.sort === 'profit'
        ? [{ profitBp: 'desc' }, { id: 'desc' }]
        : q.sort === 'ending'
          ? [{ fundingEndsAt: { sort: 'asc', nulls: 'last' } }, { id: 'desc' }]
          : [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const hasMore = rows.length > q.limit;
  const items = (hasMore ? rows.slice(0, q.limit) : rows).map((p) => toProductDto(p, p.company));
  res.json({ items, nextCursor: hasMore ? items[items.length - 1].id : null });
});

productsRouter.get('/:id', async (req, res) => {
  const { id } = idParam.parse(req.params);
  const p = await prisma.product.findUnique({ where: { id }, include: { company: { select: { name: true, description: true, address: true } } } });
  if (!p || !['OPEN', 'FUNDED', 'CLOSED', 'SETTLED'].includes(p.status)) throw new AppError(404, 'NOT_FOUND', 'Product not found');
  res.json({ ...toProductDto(p, p.company), company: p.company });
});

const investSchema = z.object({ amount: amountField(1) });

/**
 * Invest. Je-kono user, joto khushi (min..max per investment), onek product-e, bar bar.
 * Taka user-er Available theke product escrow-te jay. Maturity (durationDays por) auto Available-e ashe.
 */
productsRouter.post('/:id/invest', authenticate, requireRole('USER'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const { amount } = investSchema.parse(req.body);
  const userId = req.auth!.id;

  const p = await prisma.product.findUnique({ where: { id }, include: { company: { select: { status: true, userId: true } } } });
  if (!p) throw new AppError(404, 'NOT_FOUND', 'Product not found');
  if (p.status !== 'OPEN') throw new AppError(400, 'NOT_OPEN', `Product is ${p.status}, investment is not open`);
  if (p.frozen) throw new AppError(400, 'PRODUCT_FROZEN', 'This product is temporarily frozen');
  if (p.company.status !== 'APPROVED') throw new AppError(400, 'COMPANY_NOT_ACTIVE', 'Company is not active');

  const now = await clockNow();
  if (p.fundingEndsAt && p.fundingEndsAt <= now) throw new AppError(400, 'FUNDING_CLOSED', 'Funding period has ended');

  const remaining = p.targetAmount - p.raisedAmount;
  if (amount > remaining) throw new AppError(400, 'EXCEEDS_REMAINING', `Only ${Number(remaining) / 100} Taka remaining`);
  if (amount > p.maxInvest) throw new AppError(400, 'ABOVE_MAX', `Maximum per investment is ${Number(p.maxInvest) / 100} Taka`);
  if (amount < p.minInvest && amount !== remaining) {
    throw new AppError(400, 'BELOW_MIN', `Minimum per investment is ${Number(p.minInvest) / 100} Taka`);
  }

  const profit = profitOf(amount, p.profitBp / 100);
  const inv = await prisma.$transaction(async (tx) => {
    // Race-safe: shudhu jodi remaining thake ar ekhono OPEN
    const claimed = await tx.product.updateMany({
      where: { id, status: 'OPEN', frozen: false, raisedAmount: { lte: p.targetAmount - amount } },
      data: { raisedAmount: { increment: amount } },
    });
    if (claimed.count === 0) throw new AppError(409, 'PRODUCT_CHANGED', 'Remaining amount changed, please retry');

    const created = await tx.investment.create({
      data: {
        userId,
        productId: id,
        amount,
        profitAmount: profit,
        payableAmount: amount + profit,
        profitBp: p.profitBp,
        durationDays: p.durationDays,
        startedAt: now,
        maturesAt: new Date(now.getTime() + p.durationDays * DAY_MS),
      },
    });
    await moveFunds(tx, {
      userId,
      from: 'AVAILABLE',
      to: 'ESCROW',
      amount,
      type: 'INVEST',
      productId: id,
      refType: 'Investment',
      refId: created.id,
      memo: `Invest in ${p.title}`,
      createdBy: userId,
    });
    // Target pura hole FUNDED
    await tx.product.updateMany({ where: { id, status: 'OPEN', raisedAmount: p.targetAmount }, data: { status: 'FUNDED', closedAt: now } });
    return created;
  });

  toUser(userId, 'invest:created', undefined, 'info', id);
  toUser(p.company.userId, 'invest:new', `New investment of ${taka(amount)} in "${p.title}" by ${req.auth!.username}`, 'success', id);
  toStaff('invest:new', undefined, 'info', id);
  toMarket('product:raised', id);
  res.status(201).json(toInvestmentDto({ ...inv, product: { id: p.id, title: p.title, images: p.images, company: undefined } }, now));
});
