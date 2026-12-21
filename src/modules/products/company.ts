import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { amountField } from '../../lib/money';
import { AppError } from '../../middleware/errors';
import { moveFunds } from '../wallet/service';
import { taka, toStaff, toUser } from '../../lib/events';
import { assertProductRules, financeOf, financeRows, listInvestors, pageQuery, productBase, reserveFor, toOwnerProductDto } from './shared';

/** /api/company/products  (companyRouter-er authenticate + COMPANY role agei apply hoyeche) */
export const companyProductsRouter = Router();

const idParam = z.object({ id: z.string().min(1).max(64) });

async function approvedCompany(userId: string) {
  const c = await prisma.companyProfile.findUnique({ where: { userId } });
  if (!c) throw new AppError(403, 'COMPANY_NOT_APPLIED', 'Apply for company approval first');
  if (c.status !== 'APPROVED') throw new AppError(403, 'COMPANY_NOT_APPROVED', `Your company is ${c.status}`);
  return c;
}

/** Relation filter: company porha ar product porha ek query-te (2 → 1 RTT) */
async function ownProduct(userId: string, id: string) {
  const p = await prisma.product.findFirst({ where: { id, company: { userId } } });
  if (!p) throw new AppError(404, 'NOT_FOUND', 'Product not found');
  return p;
}

const toData = (b: z.infer<typeof productBase>) => ({
  title: b.title,
  description: b.description,
  images: b.images,
  minInvest: b.minInvest,
  maxInvest: b.maxInvest,
  targetAmount: b.targetAmount,
  profitBp: Math.round(b.profitPercent * 100),
  durationDays: b.durationDays,
  fundingEndsAt: b.fundingEndsAt ?? null,
});

/** Notun product (DRAFT). Submit korar age edit kora jay. */
companyProductsRouter.post('/', async (req, res) => {
  const b = productBase.parse(req.body);
  const company = await approvedCompany(req.auth!.id);
  const data = toData(b);
  assertProductRules(data);
  const p = await prisma.product.create({ data: { ...data, companyId: company.id } });
  res.status(201).json(toOwnerProductDto(p));
});

const statusEnum = z.enum(['DRAFT', 'PENDING_REVIEW', 'OPEN', 'FUNDED', 'CLOSED', 'REJECTED', 'CANCELLED', 'SETTLED']);

companyProductsRouter.get('/', async (req, res) => {
  const q = pageQuery.extend({ status: statusEnum.optional() }).parse(req.query);
  // Company na thakle relation filter-e khali list ashe (age alada company porha, 2 → 1 RTT)
  const rows = await prisma.product.findMany({
    where: { company: { userId: req.auth!.id }, ...(q.status ? { status: q.status } : {}) },
    take: q.limit + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const hasMore = rows.length > q.limit;
  const items = (hasMore ? rows.slice(0, q.limit) : rows).map((p) => toOwnerProductDto(p));
  res.json({ items, nextCursor: hasMore ? items[items.length - 1].id : null });
});

/** Product + finance (koto invest, release, escrow, shortfall...) */
companyProductsRouter.get('/:id', async (req, res) => {
  const { id } = idParam.parse(req.params);
  // Finance-er query shudhu id lage, tai product-er shathe ek shathe (4 → 1 RTT). Onner product hole 404, finance fele dewa
  const [p, rows] = await Promise.all([ownProduct(req.auth!.id, id), financeRows(id)]);
  res.json(toOwnerProductDto(p, financeOf(p, rows)));
});

/** Kon user koto invest korse */
companyProductsRouter.get('/:id/investors', async (req, res) => {
  const { id } = idParam.parse(req.params);
  const q = pageQuery.parse(req.query);
  const p = await ownProduct(req.auth!.id, id);
  res.json(await listInvestors(p.id, q.limit, q.cursor));
});

/** Edit: shudhu DRAFT ba REJECTED */
companyProductsRouter.patch('/:id', async (req, res) => {
  const { id } = idParam.parse(req.params);
  const b = productBase.partial().parse(req.body);
  const p = await ownProduct(req.auth!.id, id);
  if (p.status !== 'DRAFT' && p.status !== 'REJECTED') {
    throw new AppError(409, 'NOT_EDITABLE', `Product is ${p.status}; only DRAFT or REJECTED can be edited`);
  }
  const data = {
    ...(b.title !== undefined ? { title: b.title } : {}),
    ...(b.description !== undefined ? { description: b.description } : {}),
    ...(b.images !== undefined ? { images: b.images } : {}),
    ...(b.minInvest !== undefined ? { minInvest: b.minInvest } : {}),
    ...(b.maxInvest !== undefined ? { maxInvest: b.maxInvest } : {}),
    ...(b.targetAmount !== undefined ? { targetAmount: b.targetAmount } : {}),
    ...(b.profitPercent !== undefined ? { profitBp: Math.round(b.profitPercent * 100) } : {}),
    ...(b.durationDays !== undefined ? { durationDays: b.durationDays } : {}),
    ...(b.fundingEndsAt !== undefined ? { fundingEndsAt: b.fundingEndsAt } : {}),
  };
  assertProductRules({
    minInvest: data.minInvest ?? p.minInvest,
    maxInvest: data.maxInvest ?? p.maxInvest,
    targetAmount: data.targetAmount ?? p.targetAmount,
    fundingEndsAt: data.fundingEndsAt,
  });
  // Claim ar notun row ek query-te (age updateMany + findUniqueOrThrow)
  const [updated] = await prisma.product.updateManyAndReturn({ where: { id, status: p.status }, data });
  if (!updated) throw new AppError(409, 'NOT_EDITABLE', 'Product changed, please retry');
  res.json(toOwnerProductDto(updated));
});

/**
 * Admin review-er jonno submit. Target-er total profit-er soman RESERVE company wallet theke escrow-te lock hoy
 * (company default korle user-der payout-e kaje lage). Wallet-e taka na thakle age deposit korte hobe.
 */
companyProductsRouter.post('/:id/submit', async (req, res) => {
  const { id } = idParam.parse(req.params);
  // Duto ek shathe (2 → 1 RTT); allSettled tai error-er kram age-r moto: company-r error age, tarpor 404
  const [company, own] = await Promise.allSettled([approvedCompany(req.auth!.id), ownProduct(req.auth!.id, id)]);
  if (company.status === 'rejected') throw company.reason;
  if (own.status === 'rejected') throw own.reason;
  const p0 = own.value;
  if (p0.fundingEndsAt && p0.fundingEndsAt.getTime() <= Date.now()) {
    throw new AppError(400, 'INVALID_PRODUCT', 'fundingEndsAt is in the past, edit the product first');
  }
  const reserve = reserveFor(p0);

  const p = await prisma.$transaction(async (tx) => {
    const claimed = await tx.product.updateMany({
      where: { id, status: { in: ['DRAFT', 'REJECTED'] } },
      data: { status: 'PENDING_REVIEW', rejectReason: null, reserveAmount: reserve },
    });
    if (claimed.count === 0) throw new AppError(409, 'INVALID_STATE', 'Only DRAFT or REJECTED product can be submitted');
    if (reserve > 0n) {
      await moveFunds(tx, {
        userId: req.auth!.id,
        from: 'AVAILABLE',
        to: 'ESCROW',
        amount: reserve,
        type: 'RESERVE_LOCK',
        productId: id,
        refType: 'Product',
        refId: id,
        memo: 'Reserve locked for product review',
        createdBy: req.auth!.id,
      });
    }
    return tx.product.findUniqueOrThrow({ where: { id } });
  });
  toStaff('product:submitted', `"${p.title}" was submitted for review`, 'info', p.id);
  toUser(req.auth!.id, 'wallet:changed');
  res.json(toOwnerProductDto(p));
});

/** Review-er age submit uthiye newa (reserve fire ashe, abar DRAFT) */
companyProductsRouter.post('/:id/cancel-submission', async (req, res) => {
  const { id } = idParam.parse(req.params);
  await ownProduct(req.auth!.id, id);
  const p = await prisma.$transaction(async (tx) => {
    const cur = await tx.product.findUniqueOrThrow({ where: { id } });
    const claimed = await tx.product.updateMany({ where: { id, status: 'PENDING_REVIEW' }, data: { status: 'DRAFT', reserveAmount: 0n } });
    if (claimed.count === 0) throw new AppError(409, 'INVALID_STATE', 'Product is not waiting for review');
    if (cur.reserveAmount > 0n) {
      await moveFunds(tx, {
        userId: req.auth!.id,
        from: 'ESCROW',
        to: 'AVAILABLE',
        amount: cur.reserveAmount,
        type: 'RESERVE_RETURN',
        productId: id,
        refType: 'Product',
        refId: id,
        memo: 'Submission cancelled',
        createdBy: req.auth!.id,
      });
    }
    return tx.product.findUniqueOrThrow({ where: { id } });
  });
  toStaff('product:withdrawn', undefined, 'info', p.id);
  toUser(req.auth!.id, 'wallet:changed');
  res.json(toOwnerProductDto(p));
});

/**
 * Repayment joma: company wallet -> product escrow. Maturity-r age escrow-te payout-er taka thaka lagbe
 * (obligations <= escrow), na hole product AT_RISK hoy. `shortfall` (GET /:id-te) = koto taka lagbe.
 */
companyProductsRouter.post('/:id/fund-repayment', async (req, res) => {
  const { id } = idParam.parse(req.params);
  const { amount } = z.object({ amount: amountField(1) }).parse(req.body);
  const p0 = await ownProduct(req.auth!.id, id);
  if (!['OPEN', 'FUNDED', 'CLOSED'].includes(p0.status)) {
    throw new AppError(409, 'INVALID_STATE', `Product is ${p0.status}; repayment can be funded for OPEN, FUNDED or CLOSED products`);
  }
  await prisma.$transaction((tx) =>
    moveFunds(tx, {
      userId: req.auth!.id,
      from: 'AVAILABLE',
      to: 'ESCROW',
      amount,
      type: 'REPAYMENT_FUND',
      productId: id,
      refType: 'Product',
      refId: id,
      memo: 'Repayment funded',
      createdBy: req.auth!.id,
    }),
  );
  const [p, rows] = await Promise.all([prisma.product.findUniqueOrThrow({ where: { id } }), financeRows(id)]);
  toStaff('product:repayment', `Repayment funds ${taka(amount)} added to "${p.title}"`, 'info', p.id);
  toUser(req.auth!.id, 'wallet:changed');
  res.json(toOwnerProductDto(p, financeOf(p, rows)));
});
