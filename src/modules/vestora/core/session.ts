/**
 * Cookie session: HttpOnly, Secure, SameSite=Lax "vestora_session". Browser JS token dekhte pay na.
 * Cookie-te random token, DB-te shudhu tar sha256.
 */
import { randomUUID } from 'node:crypto';
import type { CookieOptions, Request, RequestHandler, Response } from 'express';
import { Prisma, type VUser } from '@prisma/client';
import { env } from '../../../config/env';
import { prisma } from '../../../lib/prisma';
import { SESSION_COOKIE, SESSION_IDLE_SEC, SESSION_REMEMBER_SEC } from '../config';
import { forbidden, unauthenticated } from './errors';
import { addSeconds, newToken, sha256, sqlUtc } from './format';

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

/**
 * Session cache (ek server instance): signed-in request-e DB-te na giye O(1) Map lookup.
 * Logout, session bodol ar password reset ei process-ei hoy, tai shegula shathe shathe muche dey.
 * Alada process (`npm run vestora:admin`) theke user bodlale highest CACHE_TTL_MS dery.
 */
const CACHE_TTL_MS = 10_000;
const CACHE_MAX = 5_000;
type CachedSession = { auth: VAuth; expiresAt: number; until: number };
const cache = new Map<string, CachedSession>(); // key: tokenHash, insertion order = purono age

function cacheSession(tokenHash: string, entry: CachedSession) {
  cache.delete(tokenHash);
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!); // shobcheye purono, O(1)
  cache.set(tokenHash, entry);
}

/** Ek user-er shob cached session bad (password reset). O(cache size), rare kaj */
export function forgetUserSessions(userId: string) {
  for (const [key, entry] of cache) if (entry.auth.user.id === userId) cache.delete(key);
}

/** Ei request-er cookie-r cached session bad (logout) */
export function forgetSession(req: Request) {
  const token = readSessionToken(req);
  if (token) cache.delete(sha256(token));
}

/** DB-te likhar age session-er shob value (DB call nai): user toiri-r tx-er bhitore-o save kora jay */
export type SessionDraft = {
  token: string;
  tokenHash: string;
  oldTokenHash: string | null;
  remember: boolean;
  expiresAt: Date;
  ip: string | null;
  userAgent: string | null;
};

export function sessionDraft(req: Request, rememberMe: boolean): SessionDraft {
  const token = newToken();
  const old = readSessionToken(req);
  return {
    token,
    tokenHash: sha256(token),
    oldTokenHash: old ? sha256(old) : null,
    remember: rememberMe,
    expiresAt: addSeconds(new Date(), rememberMe ? SESSION_REMEMBER_SEC : SESSION_IDLE_SEC),
    ip: req.ip ?? null,
    userAgent: req.get('user-agent')?.slice(0, 300) ?? null,
  };
}

/**
 * Notun session row. Ager cookie thakle tar row-o ek-i statement-e muche (session fixation thake na):
 * DELETE + INSERT ek CTE = 1 RTT, atomic, transaction lagbe na.
 */
export async function saveSession(db: Prisma.TransactionClient | typeof prisma, draft: SessionDraft, userId: string) {
  const insert = Prisma.sql`
    INSERT INTO "vestora_sessions" ("id", "userId", "tokenHash", "remember", "expiresAt", "ip", "userAgent", "createdAt")
    VALUES (${randomUUID()}, ${userId}, ${draft.tokenHash}, ${draft.remember}, ${sqlUtc(draft.expiresAt)},
      ${draft.ip}, ${draft.userAgent}, ${sqlUtc(new Date())})`;
  await db.$executeRaw(
    draft.oldTokenHash
      ? Prisma.sql`WITH gone AS (DELETE FROM "vestora_sessions" WHERE "tokenHash" = ${draft.oldTokenHash}) ${insert}`
      : insert,
  );
  if (draft.oldTokenHash) cache.delete(draft.oldTokenHash);
}

export function setSessionCookie(res: Response, draft: SessionDraft) {
  res.cookie(SESSION_COOKIE, draft.token, {
    ...cookieOptions(),
    // maxAge na dile browser bondho holei cookie chole jay
    ...(draft.remember ? { maxAge: SESSION_REMEMBER_SEC * 1000 } : {}),
  });
}

export const clearSessionCookie = (res: Response) => res.clearCookie(SESSION_COOKIE, cookieOptions());

export async function findSession(req: Request): Promise<VAuth | null> {
  const token = readSessionToken(req);
  if (!token) return null;
  const tokenHash = sha256(token);
  const now = new Date();
  const hit = cache.get(tokenHash);
  if (hit && hit.until > now.getTime()) {
    if (hit.expiresAt > now.getTime()) return hit.auth;
    cache.delete(tokenHash);
    return null;
  }

  const row = await prisma.vSession.findUnique({ where: { tokenHash }, include: { user: true } });
  if (!row || row.expiresAt <= now) {
    cache.delete(tokenHash);
    return null;
  }
  let expiresAt = row.expiresAt;
  // Sliding idle limit (remember chhara session): ghonta-y ekbar er beshi write hoy na
  if (!row.remember && expiresAt.getTime() - now.getTime() < (SESSION_IDLE_SEC - 3600) * 1000) {
    expiresAt = addSeconds(now, SESSION_IDLE_SEC);
    await prisma.vSession.updateMany({ where: { id: row.id }, data: { expiresAt } });
  }
  const auth = { sessionId: row.id, user: row.user };
  cacheSession(tokenHash, { auth, expiresAt: expiresAt.getTime(), until: now.getTime() + CACHE_TTL_MS });
  return auth;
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
