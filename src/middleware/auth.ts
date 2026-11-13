import type { RequestHandler } from 'express';
import type { Role, UserStatus } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { cacheDel, cacheGetOrSet } from '../lib/cache';
import { verifyAccessToken } from '../lib/tokens';
import { AppError } from './errors';

export type AuthUser = {
  id: string;
  publicId: string;
  username: string;
  role: Role;
  status: UserStatus;
};

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthUser;
  }
}

const authKey = (id: string) => `auth:user:${id}`;

/** Status/role change hole (suspend etc.) cache muche dao, tahole poroborti request-e-i kaj korbe */
export const invalidateAuthUser = (id: string) => cacheDel(authKey(id));

/**
 * Bearer access token verify kore.
 * Role/status DB (30s cache) theke ashe, token-er role claim-er upor bharsha kora hoy na,
 * tai suspend ba role change shathe shathe kaj kore.
 */
export const authenticate: RequestHandler = async (req, _res, next) => {
  const header = req.headers.authorization ?? '';
  const token = /^Bearer\s+(.+)$/i.exec(header)?.[1];
  if (!token) throw new AppError(401, 'UNAUTHORIZED', 'Missing bearer token');

  let sub: string;
  try {
    sub = verifyAccessToken(token).sub;
  } catch {
    throw new AppError(401, 'TOKEN_INVALID', 'Invalid or expired token');
  }

  const { data: user } = await cacheGetOrSet<AuthUser | null>(authKey(sub), 30, () =>
    prisma.user.findUnique({
      where: { id: sub },
      select: { id: true, publicId: true, username: true, role: true, status: true },
    }),
  );
  if (!user) throw new AppError(401, 'TOKEN_INVALID', 'Account not found');
  if (user.status === 'SUSPENDED') throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your account is suspended');
  if (user.status !== 'ACTIVE') throw new AppError(403, 'OTP_REQUIRED', 'Mobile number is not verified');

  req.auth = user;
  next();
};

/** Route-e role guard: router.get('/x', authenticate, requireRole('ADMIN', 'MODERATOR'), handler) */
export const requireRole =
  (...roles: Role[]): RequestHandler =>
  (req, _res, next) => {
    if (!req.auth) throw new AppError(401, 'UNAUTHORIZED', 'Login required');
    if (!roles.includes(req.auth.role)) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to do this');
    }
    next();
  };
