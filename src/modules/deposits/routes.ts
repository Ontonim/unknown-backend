import { Router } from 'express';
import { z } from 'zod';
import { Prisma, type DepositRequest } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { audit } from '../../lib/audit';
import { amountField, MIN_DEPOSIT_TAKA, poishaToTaka } from '../../lib/money';
import { authenticate, requireRole } from '../../middleware/auth';
import { AppError } from '../../middleware/errors';
import { mobileField } from '../auth/schema';
import { moveFunds } from '../wallet/service';
import { taka, toStaff, toUser } from '../../lib/events';

const MAX_PENDING_PER_USER = 10;

const methodSchema = z.enum(['BKASH', 'NAGAD', 'ROCKET', 'BANK']);
const pageQuery = z.object({
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(64).optional(),
});

const toDto = (d: DepositRequest) => ({
  id: d.id,
  amount: poishaToTaka(d.amount),
  method: d.method,
  trxId: d.trxId,
  senderNumber: d.senderNumber,
  status: d.status,
  rejectReason: d.rejectReason,
  note: d.note,
  reviewedAt: d.reviewedAt,
  createdAt: d.createdAt,
});

/* ============================== USER / COMPANY ============================== */

export const depositsRouter = Router();
depositsRouter.use(authenticate, requireRole('USER', 'COMPANY'));

const createSchema = z.object({
  amount: amountField(MIN_DEPOSIT_TAKA),
  method: methodSchema,
  // Demo transaction id: user nije dey (real payment nai). Ekbar use hole abar use kora jay na.
  trxId: z
    .string()
    .trim()
    .min(6, 'Transaction ID must be at least 6 characters')
    .max(40)
    .regex(/^[A-Za-z0-9]+$/, 'Only letters and numbers allowed')
    .transform((v) => v.toUpperCase()),
  senderNumber: mobileField.optional(),
});

/** Cash in request. Joto taka khushi (min 1 tk). Admin approve korle Available balance-e jog hoy. */
depositsRouter.post('/', async (req, res) => {
  const b = createSchema.parse(req.body);
  const userId = req.auth!.id;

  const pending = await prisma.depositRequest.count({ where: { userId, status: 'PENDING' } });
  if (pending >= MAX_PENDING_PER_USER) {
    throw new AppError(429, 'TOO_MANY_PENDING', `You already have ${MAX_PENDING_PER_USER} pending deposit requests`);
  }

  const created = await prisma.depositRequest
    .create({ data: { userId, amount: b.amount, method: b.method, trxId: b.trxId, senderNumber: b.senderNumber } })
    .catch((e) => {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new AppError(409, 'TRX_ID_USED', 'This transaction ID was already submitted');
      }
      throw e;
    });
  toStaff('deposit:new', `New deposit request ${taka(created.amount)} from ${req.auth!.username}`, 'info');
  res.status(201).json(toDto(created));
});

/** Amar deposit request list */
depositsRouter.get('/', async (req, res) => {
  const q = pageQuery.parse(req.query);
  const rows = await prisma.depositRequest.findMany({
    where: { userId: req.auth!.id, ...(q.status ? { status: q.status } : {}) },
    take: q.limit + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const hasMore = rows.length > q.limit;
  const items = (hasMore ? rows.slice(0, q.limit) : rows).map(toDto);
  res.json({ items, nextCursor: hasMore ? items[items.length - 1].id : null });
});

/* ================================== ADMIN =================================== */

export const adminDepositsRouter = Router(); // /api/admin/deposits (authenticate already applied by adminRouter)

adminDepositsRouter.get('/', requireRole('ADMIN', 'MODERATOR'), async (req, res) => {
  const q = pageQuery.extend({ q: z.string().trim().min(1).max(50).optional() }).parse(req.query);
  const rows = await prisma.depositRequest.findMany({
    where: {
      ...(q.status ? { status: q.status } : {}),
      ...(q.q
        ? { OR: [{ trxId: q.q.toUpperCase() }, { user: { username: { contains: q.q.toLowerCase() } } }, { user: { publicId: q.q } }] }
        : {}),
    },
    include: { user: { select: { id: true, publicId: true, username: true, role: true } } },
    take: q.limit + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const hasMore = rows.length > q.limit;
  const items = (hasMore ? rows.slice(0, q.limit) : rows).map((d) => ({ ...toDto(d), user: d.user }));
  res.json({ items, nextCursor: hasMore ? items[items.length - 1].id : null });
});

const idParam = z.object({ id: z.string().min(1).max(64) });

/** Approve: user-er Available balance-e taka jog hoy (ekhi transaction-e ledger entry shoho). Double-approve hoy na. */
adminDepositsRouter.post('/:id/approve', requireRole('ADMIN'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const { note } = z.object({ note: z.string().trim().max(300).optional() }).parse(req.body ?? {});
  const adminId = req.auth!.id;

  const result = await prisma.$transaction(async (tx) => {
    const claimed = await tx.depositRequest.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: 'APPROVED', reviewedById: adminId, reviewedAt: new Date(), note },
    });
    if (claimed.count === 0) {
      const exists = await tx.depositRequest.findUnique({ where: { id }, select: { status: true } });
      if (!exists) throw new AppError(404, 'NOT_FOUND', 'Deposit request not found');
      throw new AppError(409, 'ALREADY_REVIEWED', `Deposit is already ${exists.status}`);
    }
    const d = await tx.depositRequest.findUniqueOrThrow({ where: { id } });
    await moveFunds(tx, {
      userId: d.userId,
      from: 'EXTERNAL',
      to: 'AVAILABLE',
      amount: d.amount,
      type: 'DEPOSIT',
      refType: 'DepositRequest',
      refId: d.id,
      memo: `Deposit ${d.method} ${d.trxId}`,
      createdBy: adminId,
    });
    await audit(tx, {
      actorId: adminId,
      action: 'DEPOSIT_APPROVED',
      entity: 'DepositRequest',
      entityId: d.id,
      meta: { userId: d.userId, amountPoisha: d.amount.toString(), trxId: d.trxId },
      ip: req.ip,
    });
    return d;
  });
  toUser(result.userId, 'deposit:approved', `Deposit of ${taka(result.amount)} approved. It is now in your wallet.`, 'success');
  toStaff('deposit:reviewed');
  res.json(toDto(result));
});

/** Reject (karon dite hobe). Kono taka move hoy na. */
adminDepositsRouter.post('/:id/reject', requireRole('ADMIN'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const { reason } = z.object({ reason: z.string().trim().min(3).max(300) }).parse(req.body);
  const adminId = req.auth!.id;

  const result = await prisma.$transaction(async (tx) => {
    const claimed = await tx.depositRequest.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: 'REJECTED', reviewedById: adminId, reviewedAt: new Date(), rejectReason: reason },
    });
    if (claimed.count === 0) {
      const exists = await tx.depositRequest.findUnique({ where: { id }, select: { status: true } });
      if (!exists) throw new AppError(404, 'NOT_FOUND', 'Deposit request not found');
      throw new AppError(409, 'ALREADY_REVIEWED', `Deposit is already ${exists.status}`);
    }
    const d = await tx.depositRequest.findUniqueOrThrow({ where: { id } });
    await audit(tx, { actorId: adminId, action: 'DEPOSIT_REJECTED', entity: 'DepositRequest', entityId: id, meta: { reason }, ip: req.ip });
    return d;
  });
  toUser(result.userId, 'deposit:rejected', `Deposit of ${taka(result.amount)} was rejected: ${reason}`, 'warning');
  toStaff('deposit:reviewed');
  res.json(toDto(result));
});
