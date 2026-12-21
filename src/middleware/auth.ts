import type { Request, RequestHandler } from 'express';
import type { KycStatus, Role, UserStatus } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { cacheDel, cacheGetOrSet } from '../lib/cache';
import { verifyAccessToken, type AccessPayload } from '../lib/tokens';
import { sessionAlive, touchSession } from '../modules/auth/sessions';
import { AppError } from './errors';
import { actAsStore, type Acting } from '../lib/actAs';
import { actingSession } from '../modules/auth/actAs';

export type AuthUser = {
  id: string;
  publicId: string;
  username: string;
  role: Role;
  status: UserStatus;
  kycStatus: KycStatus;
  /** Ei request-er sign-in session */
  sessionId?: string;
};

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthUser;
  }
}

const authKey = (id: string) => `auth:user:${id}`;

/** Status/role change hole (suspend etc.) cache muche dao, tahole poroborti request-e-i kaj korbe */
export const invalidateAuthUser = (id: string) => cacheDel(authKey(id));

/** User-er role/status (30s cache). Request auth ar Socket.IO handshake dutoi ek-i key: reconnect burst-e DB-te jay na */
export async function cachedAuthUser(id: string): Promise<AuthUser | null> {
  const { data } = await cacheGetOrSet<AuthUser | null>(authKey(id), 30, () =>
    prisma.user.findUnique({
      where: { id },
      select: { id: true, publicId: true, username: true, role: true, status: true, kycStatus: true },
    }),
  );
  return data;
}

/**
 * Bearer access token verify kore.
 * Role/status DB (30s cache) theke ashe, token-er role claim-er upor bharsha kora hoy na,
 * tai suspend ba role change shathe shathe kaj kore.
 */
async function resolveUser(req: Request): Promise<AuthUser> {
  const header = req.headers.authorization ?? '';
  const token = /^Bearer\s+(.+)$/i.exec(header)?.[1];
  if (!token) throw new AppError(401, 'UNAUTHORIZED', 'Please sign in to continue.');

  const ended = () => new AppError(401, 'TOKEN_INVALID', 'Your session has ended. Please sign in again.');
  let claims: AccessPayload;
  try {
    claims = verifyAccessToken(token);
  } catch {
    throw ended();
  }
  const { sub, sid } = claims;

  // User ar session ek shathe pora hoy (cache miss-e ek round trip bache)
  const [user, alive] = await Promise.all([cachedAuthUser(sub), sid ? sessionAlive(sid) : true]);
  if (!user) throw ended();
  if (user.status === 'SUSPENDED') throw new AppError(403, 'ACCOUNT_SUSPENDED', 'This account is suspended. Please contact support.');
  if (user.status !== 'ACTIVE') throw new AppError(403, 'OTP_REQUIRED', 'Confirm your phone number first.');
  // Sign out, password bodol ba device muchle ei token ar chole na. (sid chhara purono token 15 minute-e nijei shesh)
  if (sid) {
    if (!alive) throw ended();
    touchSession(sid, user.id);
  }
  return { ...user, sessionId: sid };
}

/** Login lage emon route. Answer kono cache-e thakbe na (doc 09). */
export const authenticate: RequestHandler = async (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  req.auth = await resolveUser(req);
  const admin: Acting | null = await actingSession(req, res);
  if (admin) actAsStore.run(admin, () => next());
  else next();
};

/** Public route-e "login thakle ke": token na thakle ba bhul/purono hole null, error na. */
export async function findUser(req: Request): Promise<AuthUser | null> {
  try {
    return await resolveUser(req);
  } catch (e) {
    if (e instanceof AppError) return null;
    throw e; // database down etc.
  }
}

/** Route-e role guard: router.get('/x', authenticate, requireRole('ADMIN', 'MODERATOR'), handler) */
export const requireRole =
  (...roles: Role[]): RequestHandler =>
  (req, _res, next) => {
    if (!req.auth) throw new AppError(401, 'UNAUTHORIZED', 'Please sign in to continue.');
    if (!roles.includes(req.auth.role)) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to do this.');
    }
    next();
  };
