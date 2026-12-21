import { Router } from 'express';
import { z } from 'zod';
import { Prisma, type WithdrawRequest } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { audit } from '../../lib/audit';
import { amountField, MIN_WITHDRAW_TAKA, poishaToTaka } from '../../lib/money';
import { authenticate, requireRole } from '../../middleware/auth';
import { AppError } from '../../middleware/errors';
import { moveFunds } from '../wallet/service';
import { taka, toStaff, toUser } from '../../lib/events';

const methodSchema = z.enum(['BKASH', 'NAGAD', 'ROCKET', 'BANK']);
const pageQuery = z.object({
  status: z.enum(['PENDING', 'PAID', 'REJECTED', 'CANCELLED']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(64).optional(),
});
const idParam = z.object({ id: z.string().min(1).max(64) });

const toDto = (w: WithdrawRequest) => ({
  id: w.id,
  amount: poishaToTaka(w.amount),
  method: w.method,
  accountNumber: w.accountNumber,
  status: w.status,
  payoutTrxId: w.payoutTrxId,
  rejectReason: w.rejectReason,
  reviewedAt: w.reviewedAt,
  createdAt: w.createdAt,
});

/** PENDING theke newStatus-e jabe (ekbar-i). Na hole 404/409. */
async function claimPending(
  tx: Prisma.TransactionClient,
  id: string,
  data: Prisma.WithdrawRequestUpdateManyMutationInput,
  extraWhere: Prisma.WithdrawRequestWhereInput = {},
) {
  // Claim ar notun row EK query-te; na hole tokhon-i kharap path-er jonno pora
  const [claimed] = await tx.withdrawRequest.updateManyAndReturn({ where: { id, status: 'PENDING', ...extraWhere }, data });
  if (claimed) return claimed;
  const exists = await tx.withdrawRequest.findFirst({ where: { id, ...extraWhere }, select: { status: true } });
  if (!exists) throw new AppError(404, 'NOT_FOUND', 'Cash-out request not found');
  throw new AppError(409, 'ALREADY_REVIEWED', `Cash-out request is already ${exists.status}`);
}

/* ============================== USER / COMPANY ============================== */

export const withdrawalsRouter = Router();
withdrawalsRouter.use(authenticate, requireRole('USER', 'COMPANY'));

const createSchema = z.object({
  amount: amountField(MIN_WITHDRAW_TAKA),
  method: methodSchema,
  accountNumber: z.string().trim().min(5).max(40).regex(/^[0-9+\- ]+$/, 'Invalid account number'),
});

/**
 * Cash out request. Taka Available theke "Pending cash out"-e lock hoy (tai double-spend hoy na).
 * Ekshathe maximum 1 ta pending request.
 */
withdrawalsRouter.post('/', async (req, res) => {
  const b = createSchema.parse(req.body);
  const userId = req.auth!.id;

  const created = await prisma
    .$transaction(async (tx) => {
      const w = await tx.withdrawRequest.create({
        data: { userId, amount: b.amount, method: b.method, accountNumber: b.accountNumber },
      });
      await moveFunds(tx, {
        userId,
        from: 'AVAILABLE',
        to: 'LOCKED',
        amount: b.amount,
        type: 'WITHDRAW_LOCK',
        refType: 'WithdrawRequest',
        refId: w.id,
        memo: `Cash out request ${b.method}`,
        createdBy: userId,
      });
      return w;
    })
    .catch((e) => {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new AppError(409, 'PENDING_EXISTS', 'You already have a pending cash-out request. Cancel it or wait for admin.');
      }
      throw e;
    });
  toStaff('withdraw:new', `New cash out request ${taka(created.amount)} from ${req.auth!.username}`, 'info');
  res.status(201).json(toDto(created));
});

/** Amar cash-out list */
withdrawalsRouter.get('/', async (req, res) => {
  const q = pageQuery.parse(req.query);
  const rows = await prisma.withdrawRequest.findMany({
    where: { userId: req.auth!.id, ...(q.status ? { status: q.status } : {}) },
    take: q.limit + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const hasMore = rows.length > q.limit;
  const items = (hasMore ? rows.slice(0, q.limit) : rows).map(toDto);
  res.json({ items, nextCursor: hasMore ? items[items.length - 1].id : null });
});

/** Admin dhorar age nije cancel: taka Available-e fire ashe */
withdrawalsRouter.post('/:id/cancel', async (req, res) => {
  const { id } = idParam.parse(req.params);
  const userId = req.auth!.id;
  const w = await prisma.$transaction(async (tx) => {
    const w = await claimPending(tx, id, { status: 'CANCELLED' }, { userId });
    await moveFunds(tx, {
      userId,
      from: 'LOCKED',
      to: 'AVAILABLE',
      amount: w.amount,
      type: 'WITHDRAW_RELEASE',
      refType: 'WithdrawRequest',
      refId: w.id,
      memo: 'Cash out cancelled',
      createdBy: userId,
    });
    return w;
  });
  toStaff('withdraw:cancelled');
  res.json(toDto(w));
});

/* ================================== ADMIN =================================== */

export const adminWithdrawalsRouter = Router(); // /api/admin/withdrawals

adminWithdrawalsRouter.get('/', requireRole('ADMIN', 'MODERATOR'), async (req, res) => {
  const q = pageQuery.extend({ q: z.string().trim().min(1).max(50).optional() }).parse(req.query);
  const rows = await prisma.withdrawRequest.findMany({
    where: {
      ...(q.status ? { status: q.status } : {}),
      ...(q.q ? { OR: [{ user: { username: { contains: q.q.toLowerCase() } } }, { user: { publicId: q.q } }] } : {}),
    },
    include: { user: { select: { id: true, publicId: true, username: true, role: true } } },
    take: q.limit + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const hasMore = rows.length > q.limit;
  const items = (hasMore ? rows.slice(0, q.limit) : rows).map((w) => ({ ...toDto(w), user: w.user }));
  res.json({ items, nextCursor: hasMore ? items[items.length - 1].id : null });
});

/** Pay: admin (demo-te) taka dilo, payout trxId dey. Locked taka system theke ber hoye jay. */
adminWithdrawalsRouter.post('/:id/pay', requireRole('ADMIN'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const { trxId } = z
    .object({
      trxId: z
        .string()
        .trim()
        .min(4)
        .max(40)
        .regex(/^[A-Za-z0-9]+$/)
        .transform((v) => v.toUpperCase()),
    })
    .parse(req.body);
  const adminId = req.auth!.id;

  const w = await prisma.$transaction(async (tx) => {
    const w = await claimPending(tx, id, { status: 'PAID', payoutTrxId: trxId, reviewedById: adminId, reviewedAt: new Date() });
    await moveFunds(tx, {
      userId: w.userId,
      from: 'LOCKED',
      to: 'EXTERNAL',
      amount: w.amount,
      type: 'WITHDRAW_PAID',
      refType: 'WithdrawRequest',
      refId: w.id,
      memo: `Cash out paid ${w.method} ${trxId}`,
      createdBy: adminId,
    });
    await audit(tx, {
      actorId: adminId,
      action: 'WITHDRAW_PAID',
      entity: 'WithdrawRequest',
      entityId: w.id,
      meta: { userId: w.userId, amountPoisha: w.amount.toString(), trxId },
      ip: req.ip,
    });
    return w;
  });
  toUser(w.userId, 'withdraw:paid', `Cash out of ${taka(w.amount)} was paid to ${w.method} ${w.accountNumber}.`, 'success');
  toStaff('withdraw:reviewed');
  res.json(toDto(w));
});

/** Reject: taka user-er Available-e fire jay */
adminWithdrawalsRouter.post('/:id/reject', requireRole('ADMIN'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const { reason } = z.object({ reason: z.string().trim().min(3).max(300) }).parse(req.body);
  const adminId = req.auth!.id;

  const w = await prisma.$transaction(async (tx) => {
    const w = await claimPending(tx, id, { status: 'REJECTED', rejectReason: reason, reviewedById: adminId, reviewedAt: new Date() });
    await moveFunds(tx, {
      userId: w.userId,
      from: 'LOCKED',
      to: 'AVAILABLE',
      amount: w.amount,
      type: 'WITHDRAW_RELEASE',
      refType: 'WithdrawRequest',
      refId: w.id,
      memo: 'Cash out rejected',
      createdBy: adminId,
    });
    await audit(tx, { actorId: adminId, action: 'WITHDRAW_REJECTED', entity: 'WithdrawRequest', entityId: w.id, meta: { reason }, ip: req.ip });
    return w;
  });
  toUser(w.userId, 'withdraw:rejected', `Cash out of ${taka(w.amount)} was rejected: ${reason}. The money is back in your wallet.`, 'warning');
  toStaff('withdraw:reviewed');
  res.json(toDto(w));
});
