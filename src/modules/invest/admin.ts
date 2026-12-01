/**
 * Investor investment-er choto admin kaj (admin docs 07: A99-A101, A103, A104; docs 04: A54).
 * Puro admin app (staff login, step-up, A97/A98/A102/A105-A107) porer phase-e. Ekhon ADMIN token.
 *
 * `/adjust` docs-e nai: sales correction (A55-A62) banano hole oi flow eta-i call korbe.
 */
import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import type { ListedInvestment, Prisma } from '@prisma/client';
import { demoMode } from '../../config/env';
import { prisma } from '../../lib/prisma';
import { audit } from '../../lib/audit';
import { clockNow } from '../../lib/clock';
import { centsToNumber, CURRENCY } from '../../lib/cents';
import { runIdempotent } from '../../lib/idempotency';
import { cursorPageQuery, decodeCursor, pageOf } from '../../lib/pagination';
import { intervalMs, valueAt, type Series } from '../../lib/unitValue';
import { requireRole } from '../../middleware/auth';
import { invalidateCatalog } from '../browse/catalog';
import { newReference } from '../investor-wallet/core';
import { adminWalletTestRouter } from '../investor-wallet/test';
import { ApiError, notFoundError, parse } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { RUNNING, statusAt, toInvestments } from './dto';
import { AVAILABLE, post, RESERVE } from './ledger';
import {
  figuresOf,
  loadProduct,
  moveUnwithdrawnProfit,
  payIfReady,
  payoutTransaction,
  settleInvestment,
  windowOf,
  type Figures,
  type LoadedProduct,
} from './payout';
import type { Window } from './readiness';
import { cancelInvestment, investmentNotFound } from './service';

const idParam = z.object({ id: z.string().min(1).max(64) });
const REASON = 'Write the reason (up to 500 characters).';
const reason = z.string({ error: REASON }).trim().min(1, REASON).max(500, REASON);
const unitValue = z.number({ error: 'Enter a unit value.' }).min(0).max(1_000_000_000);

async function find(req: Request) {
  const row = await prisma.listedInvestment.findUnique({ where: { id: parse(idParam, req.params).id } });
  if (!row) throw investmentNotFound();
  return row;
}

const adminView = async (row: ListedInvestment) => ({
  ...(await toInvestments([row], await clockNow()))[0]!,
  investorId: row.userId,
  productId: row.productId,
  transactionFeePercent: row.feePercent,
  settlements: row.settlements ?? [],
});

const calculationDto = (f: Figures, periods: Window['periods']) => ({
  startUnitValue: f.startUnitValue,
  endUnitValue: f.endUnitValue,
  grossCents: centsToNumber(f.grossCents),
  profitCents: centsToNumber(f.profitCents),
  lowRiskFloorApplied: f.lowRiskFloorApplied,
  transactionFeeCents: centsToNumber(f.transactionFeeCents),
  payoutCents: centsToNumber(f.payoutCents),
  periodsUsed: periods.length
    ? { from: iso(new Date(periods[0]!.start)), to: iso(new Date(periods.at(-1)!.end)), count: periods.length }
    : null,
});

const isoAll = (times: number[]) => times.map((t) => iso(new Date(t)));
const notCalculating = () => new ApiError(409, 'not_calculating', 'This investment is not waiting for a payout.');

function withSeries(loaded: LoadedProduct): LoadedProduct & { series: Series } {
  if (!loaded.series) throw new ApiError(409, 'unit_value_unavailable', 'This product has no unit value yet.');
  return { ...loaded, series: loaded.series };
}

export const adminPlanInvestmentsRouter = Router(); // /api/admin/investments (authenticate adminRouter-e)

/* -------------------------------- A100, A101 -------------------------------- */

const payoutBody = z.object({ useLatestData: z.boolean().default(false), reason, dryRun: z.boolean().default(false) });

// A100: atke thaka payout hate chalano
adminPlanInvestmentsRouter.post('/:id/payout', requireRole('ADMIN'), async (req, res) => {
  const input = parse(payoutBody, req.body);
  const row = await find(req);
  const now = await clockNow();
  const loaded = withSeries(await loadProduct(row.productId, now));
  const window = windowOf(loaded, row);
  const figures = figuresOf(row, window.startUnitValue, window.endUnitValue);

  const assertPayable = () => {
    // Flag kora row release chhara kokhono use hoy na
    if (window.flagged.length) throw new ApiError(409, 'data_flagged', 'Some sales periods are flagged. Release them first.');
    if (window.missing.length && !input.useLatestData) {
      throw new ApiError(409, 'data_missing', 'Some sales periods are missing. Use the latest data to treat them as no sales.');
    }
  };

  if (input.dryRun) {
    if (statusAt(row, now) !== 'calculating') throw notCalculating();
    res.json({
      calculation: calculationDto(figures, window.periods),
      missingPeriods: isoAll(window.missing),
      flaggedPeriods: isoAll(window.flagged),
    });
    return;
  }

  const adminId = req.auth!.id;
  const result = await runIdempotent(req, async (tx) => {
    const fresh = await tx.listedInvestment.findUniqueOrThrow({ where: { id: row.id } });
    if (statusAt(fresh, now) !== 'calculating') throw notCalculating();
    assertPayable();
    if (window.missing.length) {
      const campaign = await tx.campaign.findUniqueOrThrow({ where: { id: row.campaignId } });
      const widthOf = new Map(window.periods.map((p) => [p.start, p.end - p.start]));
      await tx.salesRow.createMany({
        data: window.missing.map((start) => ({
          productId: row.productId,
          period: new Date(start),
          interval: widthOf.get(start) === intervalMs('1h') ? '1h' : '1d',
          unitsSold: 0,
          revenueCents: 0n,
          profitCents: 0n,
          poolCents: campaign.poolCents,
          lockedAt: now,
        })),
        skipDuplicates: true,
      });
    }
    const paid = await settleInvestment(tx, row.id, { loaded, figures, periods: window.periods, now, actorId: adminId });
    if (!paid) throw notCalculating();
    await audit(tx, {
      actorId: adminId,
      action: 'payout.run',
      entity: 'ListedInvestment',
      entityId: row.id,
      meta: { reason: input.reason, useLatestData: input.useLatestData, zeroPeriods: isoAll(window.missing) },
      ip: req.ip,
    });
    return { status: 200, body: { id: row.id } };
  });
  if (!result.replayed) invalidateCatalog();
  const after = await prisma.listedInvestment.findUniqueOrThrow({ where: { id: row.id } });
  res.json({ ...(await adminView(after)), calculation: calculationDto(figures, window.periods) });
});

// A101: jekono somoy cancel (active). Notification nai
adminPlanInvestmentsRouter.post('/:id/cancel', requireRole('ADMIN'), async (req, res) => {
  const input = parse(z.object({ reason }), req.body);
  const { id } = await find(req);
  const adminId = req.auth!.id;
  const now = await clockNow();
  await prisma.$transaction(async (tx) => {
    await cancelInvestment(tx, id, { adminId }, now);
    await audit(tx, { actorId: adminId, action: 'investment.cancel', entity: 'ListedInvestment', entityId: id, meta: { reason: input.reason }, ip: req.ip });
  }, payoutTransaction);
  invalidateCatalog();
  res.json(await adminView(await prisma.listedInvestment.findUniqueOrThrow({ where: { id } })));
});

/* ------------------------------ payout_adjustment --------------------------- */

const adjustBody = z.object({ endUnitValue: unitValue, reason, dryRun: z.boolean().default(false) });

/**
 * Pay howa investment abar hisab (admin docs 07, "Settling a correction").
 * Kom peyechile reserve theke jog. Beshi peyechile Available-e ja ache tototuku fera; baki platform bohon kore.
 * Balance kokhono negative hoy na.
 */
adminPlanInvestmentsRouter.post('/:id/adjust', requireRole('ADMIN'), async (req, res) => {
  const input = parse(adjustBody, req.body);
  const row = await find(req);
  const adminId = req.auth!.id;
  const now = await clockNow();
  const notPaid = () => new ApiError(409, 'not_paid_out', 'Only a paid-out investment can be corrected.');

  const plan = async (db: Prisma.TransactionClient | typeof prisma) => {
    const current = await db.listedInvestment.findUniqueOrThrow({ where: { id: row.id } });
    if (current.status !== 'paid_out') throw notPaid();
    const figures = figuresOf(current, current.startUnitValue, input.endUnitValue);
    const difference = figures.payoutCents - current.payoutCents!;
    const wallet = await db.investorWallet.findUnique({ where: { userId: current.userId } });
    const available = wallet?.availableCents ?? 0n;
    const owed = difference < 0n ? -difference : 0n;
    const taken = owed < available ? owed : available;
    return { current, figures, difference, taken, notRecovered: owed - taken };
  };
  const summary = (p: Awaited<ReturnType<typeof plan>>) => ({
    currency: CURRENCY,
    oldPayoutCents: centsToNumber(p.current.payoutCents!),
    newPayoutCents: centsToNumber(p.figures.payoutCents),
    differenceCents: centsToNumber(p.difference),
    takenCents: centsToNumber(p.taken),
    notRecoveredCents: centsToNumber(p.notRecovered),
  });

  if (input.dryRun) {
    res.json(summary(await plan(prisma)));
    return;
  }

  const result = await runIdempotent(req, async (tx) => {
    // Lock order: investment, tarpor wallet
    await tx.$queryRaw`SELECT id FROM listed_investments WHERE id = ${row.id} FOR UPDATE`;
    await tx.$queryRaw`SELECT "userId" FROM investor_wallets WHERE "userId" = ${row.userId} FOR UPDATE`;
    const p = await plan(tx);
    const { current, figures, difference } = p;
    const change = difference > 0n ? difference : -p.taken;
    if (difference === 0n) return { status: 200, body: summary(p) };

    const entry = { ...summary(p), at: iso(now), by: adminId, cause: 'correction', reason: input.reason };
    const history = (current.settlements as Prisma.JsonArray | null) ?? [];
    await tx.listedInvestment.update({
      where: { id: row.id },
      data: {
        endUnitValue: figures.endUnitValue,
        profitCents: figures.profitCents,
        transactionFeeCents: figures.transactionFeeCents,
        payoutCents: figures.payoutCents,
        settlements: [...history, entry],
      },
    });
    if (change !== 0n) {
      await tx.investorWallet.update({ where: { userId: row.userId }, data: { availableCents: { increment: change } } });
      await moveUnwithdrawnProfit(tx, row.userId, change);
      await tx.walletTransaction.create({
        data: {
          userId: row.userId,
          type: 'payout_adjustment',
          status: 'completed',
          amountCents: change,
          reference: newReference('ADJ'),
          investmentId: row.id,
          createdAt: now,
          completedAt: now,
        },
      });
    }
    await post(tx, { userId: row.userId, investmentId: row.id, productId: row.productId, at: now, actorId: adminId }, [
      change > 0n
        ? { type: 'settlement', from: RESERVE, to: AVAILABLE, amountCents: change }
        : { type: 'settlement', from: AVAILABLE, to: RESERVE, amountCents: -change },
      ...(p.notRecovered > 0n
        ? [
            {
              type: 'not_recovered' as const,
              from: RESERVE,
              to: AVAILABLE,
              amountCents: 0n,
              memoCents: p.notRecovered,
              note: 'Overpayment that could not be taken back',
            },
          ]
        : []),
    ]);
    await audit(tx, { actorId: adminId, action: 'payout.adjust', entity: 'ListedInvestment', entityId: row.id, meta: entry, ip: req.ip });
    return { status: 200, body: summary(p) };
  });
  res.status(result.status).json(result.body);
});

/* ----------------------------------- A99 ------------------------------------ */

const STUCK_AFTER_MS = 2 * 3_600_000;
const stuckCursor = z.object({ at: z.iso.datetime(), id: z.string() });

export const adminPayoutsRouter = Router(); // /api/admin/payouts
adminPayoutsRouter.get('/stuck', requireRole('ADMIN'), async (req, res) => {
  const q = parse(cursorPageQuery, req.query);
  const after = q.cursor ? decodeCursor(q.cursor, stuckCursor) : null;
  const now = await clockNow();
  const rows = await prisma.listedInvestment.findMany({
    where: {
      status: { in: [...RUNNING] },
      maturesAt: { lt: new Date(now.getTime() - STUCK_AFTER_MS) },
      ...(after ? { OR: [{ maturesAt: { gt: new Date(after.at) } }, { maturesAt: new Date(after.at), id: { gt: after.id } }] } : {}),
    },
    include: { user: { select: { username: true, kycCheck: { select: { fullName: true } } } }, product: { select: { name: true, company: { select: { name: true } } } } },
    orderBy: [{ maturesAt: 'asc' }, { id: 'asc' }],
    take: q.limit + 1,
  });
  const page = pageOf(rows, q.limit, (i) => ({ at: i.maturesAt.toISOString(), id: i.id }));
  const products = new Map<string, LoadedProduct>();
  const data = [];
  for (const i of page.data) {
    let loaded = products.get(i.productId);
    if (!loaded) products.set(i.productId, (loaded = await loadProduct(i.productId, now)));
    const window = loaded.series ? windowOf({ ...loaded, series: loaded.series }, i) : null;
    data.push({
      investmentId: i.id,
      product: { id: i.productId, name: i.product.name, companyName: i.product.company.name },
      investorName: i.user.kycCheck?.fullName ?? i.user.username,
      amountCents: centsToNumber(i.amountCents),
      maturesAt: iso(i.maturesAt),
      reason: window?.missing.length ? 'data_missing' : window?.flagged.length ? 'data_flagged' : 'error',
      missingPeriods: isoAll(window?.missing ?? []),
      flaggedPeriods: isoAll(window?.flagged ?? []),
    });
  }
  res.json({ data, nextCursor: page.nextCursor });
});

/* ------------------------------------ A54 ----------------------------------- */

export const adminSalesRouter = Router(); // /api/admin/products
adminSalesRouter.post('/:id/sales/:period/release', requireRole('ADMIN'), async (req, res) => {
  const params = parse(z.object({ id: z.string().min(1).max(100), period: z.iso.datetime({ error: 'Use the period start, like 2026-12-01T14:00:00Z.' }) }), req.params);
  const input = parse(z.object({ reason }), req.body);
  const product = await prisma.listedProduct.findFirst({ where: { OR: [{ id: params.id }, { slug: params.id }] }, select: { id: true } });
  if (!product) throw notFoundError('We could not find that product.');
  const key = { productId_period: { productId: product.id, period: new Date(params.period) } };
  const existing = await prisma.salesRow.findUnique({ where: key });
  if (!existing) throw notFoundError('There is no sales row for that period.');
  const row = await prisma.$transaction(async (tx) => {
    const updated = await tx.salesRow.update({
      where: key,
      data: existing.releasedAt ? {} : { releasedAt: new Date(), releasedById: req.auth!.id },
    });
    await audit(tx, {
      actorId: req.auth!.id,
      action: 'sales.release',
      entity: 'SalesRow',
      entityId: `${product.id}|${params.period}`,
      meta: { reason: input.reason },
      ip: req.ip,
    });
    return updated;
  });
  res.json({
    period: iso(row.period),
    interval: row.interval,
    unitsSold: row.unitsSold,
    revenueCents: centsToNumber(row.revenueCents),
    profitCents: centsToNumber(row.profitCents),
    flag: row.flag,
    releasedAt: row.releasedAt && iso(row.releasedAt),
    lockedAt: row.lockedAt && iso(row.lockedAt),
  });
});

/* ------------------------------ A103, A104: test ---------------------------- */

/** Shudhu test environment (DEMO_MODE). Production-e shobar jonno 404 */
const testOnly: RequestHandler = (_req, _res, next) => {
  if (!demoMode) throw notFoundError('We could not find that.');
  next();
};

export const adminTestRouter = Router(); // /api/admin/test
adminTestRouter.use(testOnly, requireRole('ADMIN'));
adminTestRouter.use(adminWalletTestRouter); // A105 fake deposit, withdraw shesh kora

const running = (i: ListedInvestment) => {
  if (i.status !== 'active' && i.status !== 'calculating') throw new ApiError(409, 'not_active', 'This investment has ended.');
};

// A103: maturesAt = ekhon, tarpor normal niyom
adminTestRouter.post('/investments/:id/mature', async (req, res) => {
  const row = await find(req);
  running(row);
  const now = await clockNow();
  if (row.maturesAt > now) {
    await prisma.listedInvestment.updateMany({ where: { id: row.id, status: { in: [...RUNNING] } }, data: { maturesAt: now } });
  }
  await audit(prisma, { actorId: req.auth!.id, action: 'test.investment.mature', entity: 'ListedInvestment', entityId: row.id, ip: req.ip });
  const matured = await prisma.listedInvestment.findUniqueOrThrow({ where: { id: row.id } });
  await payIfReady(matured, await loadProduct(row.productId, now), now);
  invalidateCatalog();
  res.json(await adminView(await prisma.listedInvestment.findUniqueOrThrow({ where: { id: row.id } })));
});

// A104: data-r opekkha na kore ekhuni pay
adminTestRouter.post('/investments/:id/pay-out-now', async (req, res) => {
  const input = parse(z.object({ endUnitValue: unitValue.optional() }), req.body);
  const row = await find(req);
  running(row);
  const now = await clockNow();
  const loaded = withSeries(await loadProduct(row.productId, now));
  const window = windowOf(loaded, row, now);
  const figures = figuresOf(row, window.startUnitValue, input.endUnitValue ?? valueAt(loaded.series, now.getTime()));
  await prisma.$transaction(async (tx) => {
    await tx.listedInvestment.updateMany({
      where: { id: row.id, status: { in: [...RUNNING] }, maturesAt: { gt: now } },
      data: { maturesAt: now },
    });
    // Test payout kono sales period lock kore na
    const paid = await settleInvestment(tx, row.id, { loaded, figures, periods: [], now, actorId: req.auth!.id });
    if (!paid) throw new ApiError(409, 'not_active', 'This investment has ended.');
    await audit(tx, { actorId: req.auth!.id, action: 'test.investment.pay_out_now', entity: 'ListedInvestment', entityId: row.id, ip: req.ip });
  }, payoutTransaction);
  invalidateCatalog();
  res.json(await adminView(await prisma.listedInvestment.findUniqueOrThrow({ where: { id: row.id } })));
});
