import { Router } from 'express';
import { z } from 'zod';
import { Prisma, type CompanyProfile, type CompanyStatus } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { audit } from '../../lib/audit';
import { authenticate, requireRole } from '../../middleware/auth';
import { AppError } from '../../middleware/errors';
import { mobileField, passwordField, usernameField } from '../auth/schema';
import { companyProductsRouter } from '../products/company';
import { taka, toMarket, toStaff, toUser } from '../../lib/events';
import { poishaToTaka, takaToPoisha } from '../../lib/money';
import { ensureWallet, getWalletSummary, moveFunds, toLedgerDto } from '../wallet/service';
import { hashPassword } from '../../lib/password';
import { revokeAllSessions } from '../auth/service';
import { disconnectUser } from '../../lib/realtime';
import { randomInt } from 'node:crypto';

const toDto = (c: CompanyProfile) => ({
  id: c.id,
  name: c.name,
  registrationNo: c.registrationNo,
  address: c.address,
  phone: c.phone,
  description: c.description,
  documents: c.documents,
  status: c.status,
  rejectReason: c.rejectReason,
  reviewedAt: c.reviewedAt,
  createdAt: c.createdAt,
  updatedAt: c.updatedAt,
});

/* ================================== COMPANY ================================== */

export const companyRouter = Router();
companyRouter.use(authenticate, requireRole('COMPANY'));
companyRouter.use('/products', companyProductsRouter);

const applySchema = z.object({
  name: z.string().trim().min(2).max(100),
  registrationNo: z.string().trim().min(3).max(50).optional(),
  address: z.string().trim().min(5).max(300),
  phone: mobileField.optional(),
  description: z.string().trim().max(1000).optional(),
  documents: z.array(z.url().max(500)).max(5).default([]),
});

/**
 * Company hoyar jonno apply. Admin approve korle company listing korte parbe (Phase 4).
 * REJECTED hole abar apply (update) kora jay. PENDING-e thakleo info edit kora jay.
 */
companyRouter.post('/apply', async (req, res) => {
  const b = applySchema.parse(req.body);
  const userId = req.auth!.id;

  const existing = await prisma.companyProfile.findUnique({ where: { userId } });
  if (existing && (existing.status === 'APPROVED' || existing.status === 'SUSPENDED')) {
    throw new AppError(409, 'ALREADY_APPROVED', `Your company is already ${existing.status}`);
  }

  const data = {
    name: b.name,
    registrationNo: b.registrationNo ?? null,
    address: b.address,
    phone: b.phone ?? null,
    description: b.description ?? null,
    documents: b.documents,
    status: 'PENDING' as const,
    rejectReason: null,
    reviewedById: null,
    reviewedAt: null,
  };
  const saved = await (existing
    ? prisma.companyProfile.update({ where: { userId }, data })
    : prisma.companyProfile.create({ data: { ...data, userId } })
  ).catch((e) => {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      throw new AppError(409, 'REGISTRATION_NO_TAKEN', 'This registration number is already used');
    }
    throw e;
  });
  toStaff('company:new', `${saved.name} applied to become a company`, 'info');
  res.status(existing ? 200 : 201).json(toDto(saved));
});

/** Amar company-r status (apply kori ni hole profile: null) */
companyRouter.get('/me', async (req, res) => {
  const c = await prisma.companyProfile.findUnique({ where: { userId: req.auth!.id } });
  res.json({ profile: c ? toDto(c) : null });
});

/* ================================== ADMIN =================================== */

export const adminCompaniesRouter = Router(); // /api/admin/companies

const listQuery = z.object({
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED']).optional(),
  q: z.string().trim().min(1).max(50).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(64).optional(),
});
const idParam = z.object({ id: z.string().min(1).max(64) });
const userSelect = { select: { id: true, publicId: true, username: true, mobile: true, status: true } } as const;

adminCompaniesRouter.get('/', requireRole('ADMIN', 'MODERATOR'), async (req, res) => {
  const q = listQuery.parse(req.query);
  const rows = await prisma.companyProfile.findMany({
    where: {
      ...(q.status ? { status: q.status } : {}),
      ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { user: { username: { contains: q.q.toLowerCase() } } }] } : {}),
    },
    include: { user: userSelect },
    take: q.limit + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const hasMore = rows.length > q.limit;
  const items = (hasMore ? rows.slice(0, q.limit) : rows).map((c) => ({ ...toDto(c), user: c.user }));
  res.json({ items, nextCursor: hasMore ? items[items.length - 1].id : null });
});

adminCompaniesRouter.get('/:id', requireRole('ADMIN', 'MODERATOR'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const c = await prisma.companyProfile.findUnique({ where: { id }, include: { user: userSelect } });
  if (!c) throw new AppError(404, 'NOT_FOUND', 'Company not found');

  const [wallet, productsAgg, productsByStatus, recentProducts, recentLedger, atRiskCount] = await Promise.all([
    getWalletSummary(c.userId),
    prisma.product.aggregate({
      where: { companyId: id },
      _count: { _all: true },
      _sum: { targetAmount: true, raisedAmount: true, releasedAmount: true, reserveAmount: true, escrow: true },
    }),
    prisma.product.groupBy({
      by: ['status'],
      where: { companyId: id },
      _count: { _all: true },
    }),
    prisma.product.findMany({
      where: { companyId: id },
      take: 10,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        title: true,
        status: true,
        targetAmount: true,
        raisedAmount: true,
        releasedAmount: true,
        escrow: true,
        profitBp: true,
        durationDays: true,
        frozen: true,
        atRisk: true,
        createdAt: true,
      },
    }),
    prisma.ledgerEntry.findMany({
      where: { userId: c.userId },
      take: 10,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }),
    prisma.product.count({ where: { companyId: id, atRisk: true } }), // age Promise.all-er pore alada RTT
  ]);

  res.json({
    ...toDto(c),
    user: c.user,
    wallet,
    productsSummary: {
      totalCount: productsAgg._count._all,
      atRiskCount,
      byStatus: Object.fromEntries(productsByStatus.map((s) => [s.status, s._count._all])),
      totalTarget: poishaToTaka(productsAgg._sum.targetAmount ?? 0n),
      totalRaised: poishaToTaka(productsAgg._sum.raisedAmount ?? 0n),
      totalReleased: poishaToTaka(productsAgg._sum.releasedAmount ?? 0n),
      totalReserve: poishaToTaka(productsAgg._sum.reserveAmount ?? 0n),
      totalEscrow: poishaToTaka(productsAgg._sum.escrow ?? 0n),
    },
    recentProducts: recentProducts.map((p) => ({
      id: p.id,
      title: p.title,
      status: p.status,
      targetAmount: poishaToTaka(p.targetAmount),
      raisedAmount: poishaToTaka(p.raisedAmount),
      releasedAmount: poishaToTaka(p.releasedAmount),
      escrow: poishaToTaka(p.escrow),
      profitPercent: p.profitBp / 100,
      durationDays: p.durationDays,
      frozen: p.frozen,
      atRisk: p.atRisk,
      createdAt: p.createdAt,
    })),
    recentLedger: recentLedger.map(toLedgerDto),
  });
});

/** from status-e thaklei to status-e jete dey (race/double click safe) */
async function transition(
  req: import('express').Request,
  id: string,
  from: CompanyStatus[],
  to: CompanyStatus,
  action: string,
  reason?: string,
) {
  const adminId = req.auth!.id;
  const row = await prisma.$transaction(async (tx) => {
    // Claim ar notun row ek query-te (age updateMany + shesh-e findUniqueOrThrow)
    const [r] = await tx.companyProfile.updateManyAndReturn({
      where: { id, status: { in: from } },
      data: { status: to, rejectReason: reason ?? null, reviewedById: adminId, reviewedAt: new Date() },
    });
    if (!r) {
      const c = await tx.companyProfile.findUnique({ where: { id }, select: { status: true } });
      if (!c) throw new AppError(404, 'NOT_FOUND', 'Company not found');
      throw new AppError(409, 'INVALID_STATE', `Company is ${c.status}, cannot ${action.toLowerCase()}`);
    }
    await audit(tx, { actorId: adminId, action: `COMPANY_${action}`, entity: 'CompanyProfile', entityId: id, meta: reason ? { reason } : undefined, ip: req.ip });
    return r;
  });
  const msg: Record<string, [string, 'success' | 'warning' | 'info']> = {
    APPROVED: [`${row.name} was approved. You can list products now.`, 'success'],
    REJECTED: [`${row.name} was rejected: ${row.rejectReason}`, 'warning'],
    SUSPENDED: [`${row.name} was suspended: ${row.rejectReason}`, 'warning'],
    REACTIVATED: [`${row.name} was reactivated.`, 'success'],
  };
  const [text, level] = msg[action] ?? [undefined, 'info' as const];
  toUser(row.userId, `company:${action.toLowerCase()}`, text, level);
  toStaff('company:reviewed');
  toMarket('company:changed');
  return row;
}

adminCompaniesRouter.post('/:id/approve', requireRole('ADMIN'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(toDto(await transition(req, id, ['PENDING'], 'APPROVED', 'APPROVED')));
});

adminCompaniesRouter.post('/:id/reject', requireRole('ADMIN'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const { reason } = z.object({ reason: z.string().trim().min(3).max(300) }).parse(req.body);
  res.json(toDto(await transition(req, id, ['PENDING'], 'REJECTED', 'REJECTED', reason)));
});

/** Fraud/problem hole company suspend (Phase 4+ e tar notun listing/invest bondho hobe) */
adminCompaniesRouter.post('/:id/suspend', requireRole('ADMIN'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const { reason } = z.object({ reason: z.string().trim().min(3).max(300) }).parse(req.body);
  res.json(toDto(await transition(req, id, ['APPROVED'], 'SUSPENDED', 'SUSPENDED', reason)));
});

adminCompaniesRouter.post('/:id/reactivate', requireRole('ADMIN'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(toDto(await transition(req, id, ['SUSPENDED'], 'APPROVED', 'REACTIVATED')));
});

const adminUpdateCompanySchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    registrationNo: z.string().trim().min(3).max(50).optional(),
    address: z.string().trim().min(5).max(300).optional(),
    phone: mobileField.optional(),
    description: z.string().trim().max(1000).optional(),
    documents: z.array(z.url().max(500)).max(10).optional(),
    status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED']).optional(),
    rejectReason: z.string().trim().max(300).nullable().optional(),
    // Owner User account updates:
    ownerUsername: usernameField.optional(),
    ownerMobile: mobileField.optional(),
    ownerStatus: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, 'At least one field must be provided for update');

/** Company profile & owner account edit/update: shudhu ADMIN */
adminCompaniesRouter.patch('/:id', requireRole('ADMIN'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = adminUpdateCompanySchema.parse(req.body);
  const adminId = req.auth!.id;

  const target = await prisma.companyProfile.findUnique({
    where: { id },
    include: { user: userSelect },
  });
  if (!target) throw new AppError(404, 'NOT_FOUND', 'Company not found');

  // Tin-ta clash check ek shathe (3 → 1 RTT); error-er kram age-r moto (registration, username, mobile)
  const [regClash, nameClash, mobileClash] = await Promise.all([
    body.registrationNo && body.registrationNo !== target.registrationNo
      ? prisma.companyProfile.findUnique({ where: { registrationNo: body.registrationNo }, select: { id: true } })
      : null,
    body.ownerUsername && body.ownerUsername !== target.user.username
      ? prisma.user.findUnique({ where: { username: body.ownerUsername }, select: { id: true } })
      : null,
    body.ownerMobile && body.ownerMobile !== target.user.mobile
      ? prisma.user.findUnique({ where: { mobile: body.ownerMobile }, select: { id: true } })
      : null,
  ]);
  if (regClash) throw new AppError(409, 'REGISTRATION_NO_TAKEN', 'Registration number already in use');
  if (nameClash) throw new AppError(409, 'USERNAME_TAKEN', 'Username already in use');
  if (mobileClash) throw new AppError(409, 'MOBILE_TAKEN', 'Mobile number already in use');

  const refreshed = await prisma.$transaction(async (tx) => {
    const companyData: Prisma.CompanyProfileUpdateInput = {};
    if (body.name !== undefined) companyData.name = body.name;
    if (body.registrationNo !== undefined) companyData.registrationNo = body.registrationNo || null;
    if (body.address !== undefined) companyData.address = body.address;
    if (body.phone !== undefined) companyData.phone = body.phone || null;
    if (body.description !== undefined) companyData.description = body.description || null;
    if (body.documents !== undefined) companyData.documents = body.documents;
    if (body.status !== undefined) {
      companyData.status = body.status;
      companyData.reviewedById = adminId;
      companyData.reviewedAt = new Date();
    }
    if (body.rejectReason !== undefined) companyData.rejectReason = body.rejectReason;

    // User age: tahole company update-er include-e notun user ashe, shesh-e alada abar porha lage na
    if (body.ownerUsername || body.ownerMobile || body.ownerStatus) {
      const userData: Prisma.UserUpdateInput = {};
      if (body.ownerUsername) userData.username = body.ownerUsername;
      if (body.ownerMobile) userData.mobile = body.ownerMobile;
      if (body.ownerStatus) userData.status = body.ownerStatus;

      await tx.user.update({
        where: { id: target.userId },
        data: userData,
      });
    }

    const updated = await tx.companyProfile.update({
      where: { id },
      data: companyData,
      include: { user: userSelect },
    });

    await audit(tx, {
      actorId: adminId,
      action: 'COMPANY_UPDATED',
      entity: 'CompanyProfile',
      entityId: id,
      meta: body as unknown as Prisma.InputJsonValue,
      ip: req.ip,
    });
    return updated;
  });

  if (body.ownerUsername || body.ownerMobile || body.ownerStatus === 'SUSPENDED') {
    await revokeAllSessions(target.userId);
    if (body.ownerStatus === 'SUSPENDED') {
      disconnectUser(target.userId);
    }
  }

  toUser(target.userId, 'company:updated', 'Your company details were updated by administrator.', 'info');
  toStaff('company:updated', `Admin updated company "${body.name ?? target.name}"`, 'info');
  toMarket('company:changed');

  res.json({ ...toDto(refreshed), user: refreshed.user });
});

const resetCompanyPasswordSchema = z.object({
  newPassword: passwordField.optional(),
});

/** Reset company password: shudhu ADMIN (company login credentials vule gele) */
adminCompaniesRouter.post('/:id/reset-password', requireRole('ADMIN'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = resetCompanyPasswordSchema.parse(req.body ?? {});
  const adminId = req.auth!.id;

  const target = await prisma.companyProfile.findUnique({
    where: { id },
    include: { user: { select: { id: true, username: true, publicId: true } } },
  });
  if (!target) throw new AppError(404, 'NOT_FOUND', 'Company not found');

  const newPassword = body.newPassword || `Reset@${randomInt(100000, 999999)}`;
  const hash = await hashPassword(newPassword);

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: target.userId },
      data: { passwordHash: hash },
    });
    await audit(tx, {
      actorId: adminId,
      action: 'COMPANY_PASSWORD_RESET',
      entity: 'CompanyProfile',
      entityId: id,
      meta: { manual: !!body.newPassword, companyName: target.name },
      ip: req.ip,
    });
  });

  await revokeAllSessions(target.userId);
  disconnectUser(target.userId);

  toUser(target.userId, 'auth:password_reset', 'Your company account password was reset by administrator. Please log in with your new password.', 'warning');
  toStaff('company:password_reset', `Admin reset password for company "${target.name}" (${target.user.username})`, 'info');

  res.json({
    success: true,
    message: 'Company password reset successfully. The company owner must log in again with the new password.',
    companyName: target.name,
    username: target.user.username,
    newPassword,
  });
});

const balanceAmountField = z
  .number({ error: 'Amount must be a number' })
  .refine((v) => Number.isFinite(v), 'Invalid amount')
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'Maximum 2 decimal places allowed')
  .refine((v) => v >= 0, 'Amount cannot be negative')
  .refine((v) => v <= 10_000_000, 'Maximum amount is 10,000,000 Taka')
  .transform(takaToPoisha);

const adjustBalanceSchema = z
  .object({
    action: z.enum(['CREDIT', 'DEBIT', 'SET']),
    amount: balanceAmountField,
    reason: z.string().trim().min(3, 'Reason must be at least 3 characters').max(300),
  })
  .refine(
    (d) => (d.action === 'SET' ? d.amount >= 0n : d.amount > 0n),
    'Amount must be greater than 0 for CREDIT or DEBIT',
  );

/** Company wallet balance adjust/update: shudhu ADMIN (problem/report solve korar jonno) */
adminCompaniesRouter.post('/:id/adjust-balance', requireRole('ADMIN'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = adjustBalanceSchema.parse(req.body);
  const adminId = req.auth!.id;

  const target = await prisma.companyProfile.findUnique({
    where: { id },
    include: { user: { select: { id: true, username: true } } },
  });
  if (!target) throw new AppError(404, 'NOT_FOUND', 'Company not found');

  const companyUserId = target.userId;

  const summary = await prisma.$transaction(async (tx) => {
    await ensureWallet(tx, companyUserId);
    const w = await tx.wallet.findUniqueOrThrow({ where: { userId: companyUserId } });

    let moveAmount = 0n;
    let moveType: 'CREDIT' | 'DEBIT' | 'NONE' = 'NONE';

    if (body.action === 'CREDIT') {
      moveAmount = body.amount;
      moveType = 'CREDIT';
    } else if (body.action === 'DEBIT') {
      if (w.available < body.amount) {
        throw new AppError(
          400,
          'INSUFFICIENT_FUNDS',
          `Cannot debit ${poishaToTaka(body.amount)} Taka. Company only has ${poishaToTaka(w.available)} Taka available.`,
        );
      }
      moveAmount = body.amount;
      moveType = 'DEBIT';
    } else if (body.action === 'SET') {
      if (body.amount > w.available) {
        moveAmount = body.amount - w.available;
        moveType = 'CREDIT';
      } else if (body.amount < w.available) {
        moveAmount = w.available - body.amount;
        moveType = 'DEBIT';
      }
    }

    if (moveType === 'CREDIT' && moveAmount > 0n) {
      await moveFunds(tx, {
        userId: companyUserId,
        from: 'EXTERNAL',
        to: 'AVAILABLE',
        amount: moveAmount,
        type: 'DEPOSIT',
        refType: 'CompanyAdjustment',
        refId: adminId,
        memo: `Admin company credit: ${body.reason}`,
        createdBy: adminId,
      });
    } else if (moveType === 'DEBIT' && moveAmount > 0n) {
      await moveFunds(tx, {
        userId: companyUserId,
        from: 'AVAILABLE',
        to: 'EXTERNAL',
        amount: moveAmount,
        type: 'WITHDRAW_PAID',
        refType: 'CompanyAdjustment',
        refId: adminId,
        memo: `Admin company debit: ${body.reason}`,
        createdBy: adminId,
      });
    }

    await audit(tx, {
      actorId: adminId,
      action: 'COMPANY_WALLET_ADJUSTED',
      entity: 'Wallet',
      entityId: companyUserId,
      meta: {
        companyId: id,
        companyName: target.name,
        action: body.action,
        requestedAmountTaka: poishaToTaka(body.amount),
        effectiveMoveType: moveType,
        moveAmountPoisha: moveAmount.toString(),
        reason: body.reason,
      },
      ip: req.ip,
    });

    const updatedWallet = await tx.wallet.findUniqueOrThrow({ where: { userId: companyUserId } });
    return {
      available: poishaToTaka(updatedWallet.available),
      pendingCashOut: poishaToTaka(updatedWallet.locked),
      total: poishaToTaka(updatedWallet.available + updatedWallet.locked),
      currency: 'BDT',
    };
  });

  toUser(
    companyUserId,
    'wallet:adjusted',
    `Your company wallet balance was updated by administrator (${body.action} ${taka(body.amount)}): ${body.reason}`,
    'info',
  );
  toStaff(
    'wallet:adjusted',
    `Admin adjusted balance for company "${target.name}" (${body.action} ${taka(body.amount)})`,
    'info',
  );

  res.json({
    success: true,
    message: 'Company wallet balance adjusted successfully',
    companyName: target.name,
    wallet: summary,
  });
});
