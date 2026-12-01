import { Router } from 'express';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { cacheGetOrSet } from '../../lib/cache';
import { hashPassword } from '../../lib/password';
import { authenticate, requireRole } from '../../middleware/auth';
import { AppError } from '../../middleware/errors';
import { mobileField, passwordField, roleSchema, usernameField } from '../auth/schema';
import { revokeAllSessions, toPublicUser } from '../auth/service';
import { randomInt } from 'node:crypto';
import { disconnectUser } from '../../lib/realtime';
import { poishaToTaka, takaToPoisha } from '../../lib/money';
import { ensureWallet, getWalletSummary, moveFunds, toLedgerDto } from '../wallet/service';
import { audit } from '../../lib/audit';
import { taka, toStaff, toUser } from '../../lib/events';
import { adminDepositsRouter } from '../deposits/routes';
import { adminWithdrawalsRouter } from '../withdrawals/routes';
import { adminCompaniesRouter } from '../company/routes';
import { adminFinanceRouter } from './finance';
import { adminProductsRouter } from '../products/admin';
import { adminSettlementRouter, adminDemoRouter } from './demo';
import { adminInvestmentsRouter } from '../investments/admin';
import { adminKycRouter } from '../kyc/admin';
import { adminCryptoWithdrawalsRouter, adminNetworksRouter } from '../investor-wallet/admin';
import { adminPayoutsRouter, adminPlanInvestmentsRouter, adminSalesRouter, adminTestRouter } from '../invest/admin';
import { adminMessagesRouter, adminUpdatesRouter } from '../notifications/admin';
import { adminCampaignRouter } from '../browse/admin';

export const adminRouter = Router();

// Ei router-er shob endpoint-e login lagbe
adminRouter.use(authenticate);

// Phase 2-3: taka ar company review (role guard protita route-e ache)
adminRouter.use('/deposits', adminDepositsRouter);
adminRouter.use('/withdrawals', adminWithdrawalsRouter);
adminRouter.use('/companies', adminCompaniesRouter);
adminRouter.use('/finance', adminFinanceRouter);
adminRouter.use('/products', adminProductsRouter);
adminRouter.use('/settlement', adminSettlementRouter);
adminRouter.use('/demo', adminDemoRouter);
adminRouter.use('/investments', adminInvestmentsRouter);
adminRouter.use('/kyc', adminKycRouter);
adminRouter.use('/crypto/withdrawals', adminCryptoWithdrawalsRouter);
adminRouter.use('/settings/networks', adminNetworksRouter);
// Investor investment (admin docs 07, A54). '/investments' ar '/products'-e purono BDT route-o ache, path alada
adminRouter.use('/investments', adminPlanInvestmentsRouter);
adminRouter.use('/payouts', adminPayoutsRouter);
adminRouter.use('/products', adminSalesRouter);
adminRouter.use('/products', adminUpdatesRouter); // company update + notification
adminRouter.use('/products', adminCampaignRouter); // campaign pause, resume (A42, A43)
adminRouter.use('/messages', adminMessagesRouter); // A111
adminRouter.use('/test', adminTestRouter);

const listQuery = z.object({
  role: roleSchema.optional(),
  status: z.enum(['PENDING_OTP', 'ACTIVE', 'SUSPENDED']).optional(),
  q: z.string().trim().min(1).max(50).optional(), // username ba publicId
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(64).optional(),
});

/** User list: ADMIN ar MODERATOR dekhte pabe. Cursor pagination. */
adminRouter.get('/users', requireRole('ADMIN', 'MODERATOR'), async (req, res) => {
  const q = listQuery.parse(req.query);
  const rows = await prisma.user.findMany({
    where: {
      ...(q.role ? { role: q.role } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.q ? { OR: [{ username: { contains: q.q.toLowerCase() } }, { publicId: q.q }] } : {}),
    },
    take: q.limit + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const hasMore = rows.length > q.limit;
  const items = (hasMore ? rows.slice(0, q.limit) : rows).map(toPublicUser);
  res.json({ items, nextCursor: hasMore ? items[items.length - 1].id : null });
});

const ROLE_KEYS = ['USER', 'COMPANY', 'MODERATOR', 'ADMIN'] as const;
const STATUS_KEYS = ['PENDING_OTP', 'ACTIVE', 'SUSPENDED'] as const;

/** Dashboard-er count: total, role onujayi, status onujayi. 15 second cache (beshi admin dekhle DB-te chap pore na) */
adminRouter.get('/stats', requireRole('ADMIN', 'MODERATOR'), async (_req, res) => {
  const { data, cache } = await cacheGetOrSet('admin:stats', 15, async () => {
    const [byRole, byStatus] = await Promise.all([
      prisma.user.groupBy({ by: ['role'], _count: { _all: true } }),
      prisma.user.groupBy({ by: ['status'], _count: { _all: true } }),
    ]);
    const roles = Object.fromEntries(ROLE_KEYS.map((k) => [k, byRole.find((r) => r.role === k)?._count._all ?? 0]));
    const statuses = Object.fromEntries(STATUS_KEYS.map((k) => [k, byStatus.find((s) => s.status === k)?._count._all ?? 0]));
    return { total: Object.values(roles).reduce((a, b) => a + b, 0), byRole: roles, byStatus: statuses };
  });
  res.set('X-Cache', cache).json(data);
});

const staffSchema = z.object({
  username: usernameField,
  password: passwordField,
  mobile: mobileField,
  role: z.enum(['MODERATOR', 'ADMIN']),
});

/** Moderator/Admin account banano: shudhu ADMIN (public register diye eta hoy na) */
adminRouter.post('/staff', requireRole('ADMIN'), async (req, res) => {
  const body = staffSchema.parse(req.body);
  const clash = await prisma.user.findFirst({
    where: { OR: [{ username: body.username }, { mobile: body.mobile }] },
    select: { username: true },
  });
  if (clash) {
    throw new AppError(409, clash.username === body.username ? 'USERNAME_TAKEN' : 'MOBILE_TAKEN', 'Username or mobile already in use');
  }
  const user = await prisma.user.create({
    data: {
      publicId: String(randomInt(1_000_000_000, 10_000_000_000)),
      username: body.username,
      mobile: body.mobile,
      passwordHash: await hashPassword(body.password),
      role: body.role,
      status: 'ACTIVE', // staff-er OTP lage na
      mobileVerifiedAt: new Date(),
    },
  }).catch((e) => {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      throw new AppError(409, 'CONFLICT', 'Please retry');
    }
    throw e;
  });
  res.status(201).json(toPublicUser(user));
});

const statusSchema = z.object({ status: z.enum(['ACTIVE', 'SUSPENDED']) });

/** Suspend / Re-activate: shudhu ADMIN. Nijeke ba onno ADMIN-ke suspend kora jabe na (lockout thekate) */
adminRouter.patch('/users/:id/status', requireRole('ADMIN'), async (req, res) => {
  const { id } = z.object({ id: z.string().min(1).max(64) }).parse(req.params);
  const { status } = statusSchema.parse(req.body);

  const target = await prisma.user.findUnique({ where: { id } });
  if (!target) throw new AppError(404, 'NOT_FOUND', 'User not found');
  if (target.id === req.auth!.id) throw new AppError(400, 'INVALID', 'You cannot change your own status');
  if (target.role === 'ADMIN') throw new AppError(403, 'FORBIDDEN', 'Admin account cannot be suspended');
  if (target.status === 'PENDING_OTP') throw new AppError(400, 'INVALID', 'User has not verified mobile yet');

  const updated = await prisma.user.update({ where: { id }, data: { status } });
  await revokeAllSessions(id); // sob login bondho + auth cache clear
  disconnectUser(id); // live socket-o kete dao
  res.json(toPublicUser(updated));
});

/** User details: ADMIN ar MODERATOR dekhte pabe. Shob info, wallet, company, stats, ledger */
adminRouter.get('/users/:id', requireRole('ADMIN', 'MODERATOR'), async (req, res) => {
  const { id } = z.object({ id: z.string().min(1).max(64) }).parse(req.params);

  const user = await prisma.user.findUnique({
    where: { id },
    include: {
      company: true,
      wallet: true,
    },
  });
  if (!user) throw new AppError(404, 'NOT_FOUND', 'User not found');

  const [wallet, depositsAgg, withdrawalsAgg, investmentsAgg, recentLedger] = await Promise.all([
    getWalletSummary(user.id),
    prisma.depositRequest.aggregate({
      where: { userId: user.id },
      _count: { _all: true },
      _sum: { amount: true },
    }),
    prisma.withdrawRequest.aggregate({
      where: { userId: user.id },
      _count: { _all: true },
      _sum: { amount: true },
    }),
    prisma.investment.aggregate({
      where: { userId: user.id },
      _count: { _all: true },
      _sum: { amount: true, profitAmount: true, payableAmount: true },
    }),
    prisma.ledgerEntry.findMany({
      where: { userId: user.id },
      take: 10,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }),
  ]);

  const activeInvestmentsCount = await prisma.investment.count({
    where: { userId: user.id, status: 'ACTIVE' },
  });

  const pendingWithdrawalsCount = await prisma.withdrawRequest.count({
    where: { userId: user.id, status: 'PENDING' },
  });

  res.json({
    user: {
      ...toPublicUser(user),
      mobileVerifiedAt: user.mobileVerifiedAt,
      lastLoginAt: user.lastLoginAt,
      updatedAt: user.updatedAt,
    },
    wallet,
    company: user.company
      ? {
          id: user.company.id,
          name: user.company.name,
          registrationNo: user.company.registrationNo,
          address: user.company.address,
          phone: user.company.phone,
          description: user.company.description,
          documents: user.company.documents,
          status: user.company.status,
          rejectReason: user.company.rejectReason,
          reviewedAt: user.company.reviewedAt,
          createdAt: user.company.createdAt,
          updatedAt: user.company.updatedAt,
        }
      : null,
    stats: {
      deposits: {
        count: depositsAgg._count._all,
        totalAmount: poishaToTaka(depositsAgg._sum.amount ?? 0n),
      },
      withdrawals: {
        count: withdrawalsAgg._count._all,
        pendingCount: pendingWithdrawalsCount,
        totalAmount: poishaToTaka(withdrawalsAgg._sum.amount ?? 0n),
      },
      investments: {
        totalCount: investmentsAgg._count._all,
        activeCount: activeInvestmentsCount,
        totalInvested: poishaToTaka(investmentsAgg._sum.amount ?? 0n),
        totalProfit: poishaToTaka(investmentsAgg._sum.profitAmount ?? 0n),
        totalPayable: poishaToTaka(investmentsAgg._sum.payableAmount ?? 0n),
      },
    },
    recentLedger: recentLedger.map(toLedgerDto),
  });
});

const adminUpdateUserSchema = z
  .object({
    username: usernameField.optional(),
    mobile: mobileField.optional(),
    role: roleSchema.optional(),
    status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
    mobileVerified: z.boolean().optional(),
    // Company profile fields:
    companyName: z.string().trim().min(2).max(100).optional(),
    registrationNo: z.string().trim().min(3).max(50).optional(),
    companyAddress: z.string().trim().min(5).max(300).optional(),
    companyPhone: mobileField.optional(),
    companyDescription: z.string().trim().max(1000).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, 'At least one field must be provided for update');

/** User info edit/update: shudhu ADMIN */
adminRouter.patch('/users/:id', requireRole('ADMIN'), async (req, res) => {
  const { id } = z.object({ id: z.string().min(1).max(64) }).parse(req.params);
  const body = adminUpdateUserSchema.parse(req.body);
  const adminId = req.auth!.id;

  const target = await prisma.user.findUnique({
    where: { id },
    include: { company: true },
  });
  if (!target) throw new AppError(404, 'NOT_FOUND', 'User not found');

  // Protection: Admin cannot remove their own ADMIN role
  if (target.id === adminId && body.role && body.role !== 'ADMIN') {
    throw new AppError(400, 'INVALID', 'You cannot remove your own ADMIN role');
  }

  // Protection: Admin cannot suspend themselves
  if (target.id === adminId && body.status === 'SUSPENDED') {
    throw new AppError(400, 'INVALID', 'You cannot suspend your own account');
  }

  // Check username clash
  if (body.username && body.username !== target.username) {
    const clash = await prisma.user.findUnique({ where: { username: body.username } });
    if (clash) throw new AppError(409, 'USERNAME_TAKEN', 'Username already in use');
  }

  // Check mobile clash
  if (body.mobile && body.mobile !== target.mobile) {
    const clash = await prisma.user.findUnique({ where: { mobile: body.mobile } });
    if (clash) throw new AppError(409, 'MOBILE_TAKEN', 'Mobile already in use');
  }

  await prisma.$transaction(async (tx) => {
    const userUpdateData: Prisma.UserUpdateInput = {};
    if (body.username) userUpdateData.username = body.username;
    if (body.mobile) userUpdateData.mobile = body.mobile;
    if (body.role) userUpdateData.role = body.role;
    if (body.status) userUpdateData.status = body.status;
    if (body.mobileVerified !== undefined) {
      userUpdateData.mobileVerifiedAt = body.mobileVerified ? new Date() : null;
      if (body.mobileVerified && target.status === 'PENDING_OTP') {
        userUpdateData.status = 'ACTIVE';
      }
    }

    await tx.user.update({
      where: { id },
      data: userUpdateData,
    });

    if (
      body.companyName ||
      body.registrationNo ||
      body.companyAddress ||
      body.companyPhone ||
      body.companyDescription
    ) {
      if (target.company) {
        await tx.companyProfile.update({
          where: { userId: id },
          data: {
            ...(body.companyName ? { name: body.companyName } : {}),
            ...(body.registrationNo !== undefined ? { registrationNo: body.registrationNo || null } : {}),
            ...(body.companyAddress ? { address: body.companyAddress } : {}),
            ...(body.companyPhone !== undefined ? { phone: body.companyPhone || null } : {}),
            ...(body.companyDescription !== undefined ? { description: body.companyDescription || null } : {}),
          },
        });
      } else if (body.companyName && body.companyAddress) {
        await tx.companyProfile.create({
          data: {
            userId: id,
            name: body.companyName,
            address: body.companyAddress,
            registrationNo: body.registrationNo ?? null,
            phone: body.companyPhone ?? null,
            description: body.companyDescription ?? null,
            status: 'APPROVED',
          },
        });
      }
    }

    await audit(tx, {
      actorId: adminId,
      action: 'USER_UPDATED',
      entity: 'User',
      entityId: id,
      meta: body as unknown as Prisma.InputJsonValue,
      ip: req.ip,
    });
  });

  if (body.username || body.mobile || body.role || body.status === 'SUSPENDED') {
    await revokeAllSessions(id);
    if (body.status === 'SUSPENDED') {
      disconnectUser(id);
    }
  }

  toUser(id, 'user:updated', 'Your account details were updated by administrator.', 'info');
  toStaff('user:updated', `Admin updated user "${target.username}" (${target.publicId})`, 'info');

  const refreshed = await prisma.user.findUniqueOrThrow({
    where: { id },
    include: { company: true },
  });

  res.json({
    user: {
      ...toPublicUser(refreshed),
      mobileVerifiedAt: refreshed.mobileVerifiedAt,
      lastLoginAt: refreshed.lastLoginAt,
      updatedAt: refreshed.updatedAt,
    },
    company: refreshed.company,
  });
});

const resetPasswordSchema = z.object({
  newPassword: passwordField.optional(),
});

/** Reset user password: shudhu ADMIN (user password vule gele) */
adminRouter.post('/users/:id/reset-password', requireRole('ADMIN'), async (req, res) => {
  const { id } = z.object({ id: z.string().min(1).max(64) }).parse(req.params);
  const body = resetPasswordSchema.parse(req.body ?? {});
  const adminId = req.auth!.id;

  const target = await prisma.user.findUnique({ where: { id } });
  if (!target) throw new AppError(404, 'NOT_FOUND', 'User not found');

  const newPassword = body.newPassword || `Reset@${randomInt(100000, 999999)}`;
  const hash = await hashPassword(newPassword);

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id },
      data: { passwordHash: hash },
    });
    await audit(tx, {
      actorId: adminId,
      action: 'USER_PASSWORD_RESET',
      entity: 'User',
      entityId: id,
      meta: { manual: !!body.newPassword },
      ip: req.ip,
    });
  });

  await revokeAllSessions(id);
  disconnectUser(id);

  toUser(id, 'auth:password_reset', 'Your account password was reset by administrator. Please log in with your new password.', 'warning');
  toStaff('user:password_reset', `Admin reset password for user "${target.username}" (${target.publicId})`, 'info');

  res.json({
    success: true,
    message: 'Password reset successfully. The user must log in again with the new password.',
    username: target.username,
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

/** User wallet balance adjust/update: shudhu ADMIN (problem/report solve korar jonno) */
adminRouter.post('/users/:id/adjust-balance', requireRole('ADMIN'), async (req, res) => {
  const { id } = z.object({ id: z.string().min(1).max(64) }).parse(req.params);
  const body = adjustBalanceSchema.parse(req.body);
  const adminId = req.auth!.id;

  const target = await prisma.user.findUnique({ where: { id } });
  if (!target) throw new AppError(404, 'NOT_FOUND', 'User not found');

  const summary = await prisma.$transaction(async (tx) => {
    await ensureWallet(tx, id);
    const w = await tx.wallet.findUniqueOrThrow({ where: { userId: id } });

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
          `Cannot debit ${poishaToTaka(body.amount)} Taka. User only has ${poishaToTaka(w.available)} Taka available.`,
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
        userId: id,
        from: 'EXTERNAL',
        to: 'AVAILABLE',
        amount: moveAmount,
        type: 'DEPOSIT',
        refType: 'AdminAdjustment',
        refId: adminId,
        memo: `Admin credit: ${body.reason}`,
        createdBy: adminId,
      });
    } else if (moveType === 'DEBIT' && moveAmount > 0n) {
      await moveFunds(tx, {
        userId: id,
        from: 'AVAILABLE',
        to: 'EXTERNAL',
        amount: moveAmount,
        type: 'WITHDRAW_PAID',
        refType: 'AdminAdjustment',
        refId: adminId,
        memo: `Admin debit: ${body.reason}`,
        createdBy: adminId,
      });
    }

    await audit(tx, {
      actorId: adminId,
      action: 'WALLET_ADJUSTED',
      entity: 'Wallet',
      entityId: id,
      meta: {
        action: body.action,
        requestedAmountTaka: poishaToTaka(body.amount),
        effectiveMoveType: moveType,
        moveAmountPoisha: moveAmount.toString(),
        reason: body.reason,
      },
      ip: req.ip,
    });

    const updatedWallet = await tx.wallet.findUniqueOrThrow({ where: { userId: id } });
    return {
      available: poishaToTaka(updatedWallet.available),
      pendingCashOut: poishaToTaka(updatedWallet.locked),
      total: poishaToTaka(updatedWallet.available + updatedWallet.locked),
      currency: 'BDT',
    };
  });

  toUser(
    id,
    'wallet:adjusted',
    `Your wallet balance was updated by administrator (${body.action} ${taka(body.amount)}): ${body.reason}`,
    'info',
  );
  toStaff(
    'wallet:adjusted',
    `Admin adjusted balance for "${target.username}" (${body.action} ${taka(body.amount)})`,
    'info',
  );

  res.json({
    success: true,
    message: 'Wallet balance adjusted successfully',
    wallet: summary,
  });
});
