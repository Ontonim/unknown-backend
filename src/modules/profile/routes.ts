import { Router } from 'express';
import { prisma } from '../../lib/prisma';
import { authenticate } from '../../middleware/auth';
import { AppError } from '../../middleware/errors';
import { toPublicUser } from '../auth/service';
import { acting } from '../../lib/actAs';
import { getEmergency } from '../../lib/settings';

export const meRouter = Router();

/** Login kora user-er nijer profile (shob role-er jonno) */
meRouter.get('/', authenticate, async (req, res) => {
  const [user, emergency] = await Promise.all([prisma.user.findUnique({ where: { id: req.auth!.id } }), getEmergency()]);
  if (!user) throw new AppError(404, 'NOT_FOUND', 'User not found');
  const admin = acting();
  res.json({
    ...toPublicUser(user),
    platformNotice: emergency.platformNotice,
    actingAs: admin ? { adminName: admin.adminName, endsAt: admin.endsAt.toISOString() } : null,
    mobileVerifiedAt: user.mobileVerifiedAt, lastLoginAt: user.lastLoginAt,
  });
});
