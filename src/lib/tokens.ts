import { createHash, randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';

const ISSUER = 'backend-api';

/** `sid`: sign-in session (device list ar sign out-er jonno) */
export type AccessPayload = { sub: string; role: string; sid?: string };

export function signAccessToken(userId: string, role: string, sid: string, ttlSec = env.ACCESS_TOKEN_TTL_SEC): string {
  return jwt.sign({ sub: userId, role, sid } satisfies AccessPayload, env.JWT_ACCESS_SECRET, {
    expiresIn: ttlSec,
    issuer: ISSUER,
    algorithm: 'HS256',
  });
}

export function verifyAccessToken(token: string): AccessPayload {
  const p = jwt.verify(token, env.JWT_ACCESS_SECRET, { issuer: ISSUER, algorithms: ['HS256'] });
  if (typeof p === 'string' || !p.sub) throw new Error('bad token');
  const claims = p as Record<string, unknown>;
  return { sub: p.sub, role: String(claims.role ?? ''), ...(typeof claims.sid === 'string' ? { sid: claims.sid } : {}) };
}

/** Refresh token: random string. DB te shudhu sha256 hash thake. */
export function newRefreshToken(): { token: string; hash: string } {
  const token = randomBytes(48).toString('base64url');
  return { token, hash: hashToken(token) };
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
