import { Router } from 'express';
import { prisma } from '../../lib/prisma';
import { authenticate } from '../../middleware/auth';
import { AppError } from '../../middleware/errors';
import { toPublicUser } from '../auth/service';

export const meRouter = Router();

/** Login kora user-er nijer profile (shob role-er jonno) */
meRouter.get('/', authenticate, async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.auth!.id } });
  if (!user) throw new AppError(404, 'NOT_FOUND', 'User not found');
  res.json({ ...toPublicUser(user), mobileVerifiedAt: user.mobileVerifiedAt, lastLoginAt: user.lastLoginAt });
});
