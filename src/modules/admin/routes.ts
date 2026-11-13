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

export const adminRouter = Router();

// Ei router-er shob endpoint-e login lagbe
adminRouter.use(authenticate);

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
  res.json(toPublicUser(updated));
});
