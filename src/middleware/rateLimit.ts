import type { Request, RequestHandler, Response } from 'express';
import { RateLimiterMemory, RateLimiterRedis } from 'rate-limiter-flexible';
import { env } from '../config/env';
import { redis } from '../lib/cache';

type LimitOptions = {
  prefix: string;
  points: number;
  durationSec: number;
  key?: (req: Request) => string;
  message?: string;
  /** Onno error shape lagle (jemon /v1) */
  reject?: (res: Response, retryAfterSec: number) => void;
};

/**
 * Rate limiter toiri kore. Redis thakle sob instance er jonno shared counter,
 * Redis down hole memory te fallback.
 */
export function makeLimiter(o: LimitOptions): RequestHandler {
  const base = { points: o.points, duration: o.durationSec };
  const memory = new RateLimiterMemory(base);
  const limiter = redis
    ? new RateLimiterRedis({ ...base, storeClient: redis, keyPrefix: `rl:${o.prefix}`, insuranceLimiter: memory })
    : memory;

  return async (req, res, next) => {
    try {
      await limiter.consume(o.key ? o.key(req) : (req.ip ?? 'unknown'));
      next();
    } catch (rej) {
      const retry = Math.ceil(((rej as { msBeforeNext?: number })?.msBeforeNext ?? 1000) / 1000);
      res.set('Retry-After', String(retry));
      if (o.reject) return o.reject(res, retry);
      res.status(429).json({
        error: { code: 'RATE_LIMITED', message: o.message ?? 'Too many requests. Try again shortly.', retryAfterSeconds: retry },
      });
    }
  };
}

/** Shob /api request er jonno general limit (per IP) */
export const rateLimit = makeLimiter({
  prefix: 'api',
  points: env.RATE_LIMIT_POINTS,
  durationSec: env.RATE_LIMIT_WINDOW_SEC,
});
