/**
 * Cookie session: HttpOnly, Secure, SameSite=Lax "vestora_session". Browser JS token dekhte pay na.
 * Cookie-te random token, DB-te shudhu tar sha256.
 */
import type { CookieOptions, Request, RequestHandler, Response } from 'express';
import type { VUser } from '@prisma/client';
import { env } from '../../../config/env';
import { prisma } from '../../../lib/prisma';
import { SESSION_COOKIE, SESSION_IDLE_SEC, SESSION_REMEMBER_SEC } from '../config';
import { forbidden, unauthenticated } from './errors';
import { addSeconds, newToken, sha256 } from './format';

export type VAuth = { sessionId: string; user: VUser };

declare module 'express-serve-static-core' {
  interface Request {
    vs?: VAuth;
  }
}

const cookieOptions = (): CookieOptions => ({
  httpOnly: true,
  secure: env.COOKIE_SECURE === 'true',
  sameSite: 'lax',
  path: '/',
  ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
});

export function readSessionToken(req: Request): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0 || part.slice(0, eq).trim() !== SESSION_COOKIE) continue;
    const value = part.slice(eq + 1).trim();
    return /^[A-Za-z0-9_-]{20,100}$/.test(value) ? value : null;
  }
  return null;
}

/** Notun session + cookie. Ager cookie-r session muche dey (session fixation thake na). */
export async function startSession(req: Request, res: Response, userId: string, remember: boolean) {
  const old = readSessionToken(req);
  const token = newToken();
  await prisma.$transaction([
    ...(old ? [prisma.vSession.deleteMany({ where: { tokenHash: sha256(old) } })] : []),
    prisma.vSession.create({
      data: {
        userId,
        tokenHash: sha256(token),
        remember,
        expiresAt: addSeconds(new Date(), remember ? SESSION_REMEMBER_SEC : SESSION_IDLE_SEC),
        ip: req.ip,
        userAgent: req.get('user-agent')?.slice(0, 300),
      },
    }),
  ]);
  res.cookie(SESSION_COOKIE, token, {
    ...cookieOptions(),
    // maxAge na dile browser bondho holei cookie chole jay
    ...(remember ? { maxAge: SESSION_REMEMBER_SEC * 1000 } : {}),
  });
}

export const clearSessionCookie = (res: Response) => res.clearCookie(SESSION_COOKIE, cookieOptions());

export async function findSession(req: Request): Promise<VAuth | null> {
  const token = readSessionToken(req);
  if (!token) return null;
  const row = await prisma.vSession.findUnique({ where: { tokenHash: sha256(token) }, include: { user: true } });
  if (!row) return null;
  const now = new Date();
  if (row.expiresAt <= now) return null;
  // Sliding idle limit (remember chhara session): ghonta-y ekbar er beshi write hoy na
  if (!row.remember && row.expiresAt.getTime() - now.getTime() < (SESSION_IDLE_SEC - 3600) * 1000) {
    await prisma.vSession.updateMany({ where: { id: row.id }, data: { expiresAt: addSeconds(now, SESSION_IDLE_SEC) } });
  }
  return { sessionId: row.id, user: row.user };
}

export const requireSession: RequestHandler = async (req, _res, next) => {
  const auth = await findSession(req);
  if (!auth) throw unauthenticated();
  req.vs = auth;
  next();
};

export const requireCompany: RequestHandler = (req, _res, next) => {
  const user = req.vs?.user;
  if (!user) throw unauthenticated();
  if (user.accountType !== 'company' || !user.companyId) throw forbidden('This page is for company accounts.');
  next();
};
