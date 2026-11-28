/** /v1 er CORS, CSRF origin check ar rate limit */
import cors from 'cors';
import type { Request, RequestHandler } from 'express';
import { makeLimiter } from '../../../middleware/rateLimit';
import { env } from '../../../config/env';
import { apiPublicUrl, webOrigins } from '../config';
import { forbidden, rateLimited, sendError } from './errors';

/** Website origin-ke credentials (cookie) shoho allow. Wildcard kokhono na. */
export const v1Cors = cors({
  origin: webOrigins,
  credentials: true,
  exposedHeaders: ['Retry-After'],
  maxAge: 600,
});

/**
 * Cookie auth, tai CSRF thekate: browser theke asha write request-er Origin allowed hote hobe.
 * Origin header na thakle (curl, server-to-server) cookie-o attacker-er hate nai.
 */
export const originGuard: RequestHandler = (req, _res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const origin = req.get('origin');
  if (!origin) return next();
  const self = `${req.protocol}://${req.get('host')}`; // Scalar /docs theke test
  if (origin === self || origin === apiPublicUrl || webOrigins.includes(origin)) return next();
  throw forbidden('Requests from this website are not allowed.');
};

export function limit(prefix: string, points: number, durationSec: number, key?: (req: Request) => string): RequestHandler {
  return makeLimiter({
    prefix: `v1:${prefix}`,
    points,
    durationSec,
    key,
    reject: (res, retry) => sendError(res, rateLimited(retry)),
  });
}

export const generalLimit = limit('api', env.RATE_LIMIT_POINTS, env.RATE_LIMIT_WINDOW_SEC);

/** Auth/user-specific response cache hobe na */
export const noStore: RequestHandler = (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
};

export const publicCache =
  (seconds: number): RequestHandler =>
  (_req, res, next) => {
    res.set('Cache-Control', `public, max-age=${seconds}`);
    next();
  };
