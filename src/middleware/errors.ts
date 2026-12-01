import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { Prisma } from '@prisma/client';
import { logger } from '../lib/logger';
import { ApiError, sendError } from '../modules/vestora/core/errors';

/**
 * Error shape (docs/backend-docs/00-rules.md, rule 9):
 *   { error: { code, message, details?, fields?, retryAfterSeconds?, attemptsLeft?, spaceLeftCents? } }
 * `message` investor screen-e hubohu dekhay: shohoj English, 140 character-er moddhe.
 * 401 shudhu session nai/shesh hole (rule 10); login-er INVALID_CREDENTIALS ekmatro bytikrom (doc 10).
 */
export type AppErrorExtra = {
  details?: Record<string, string[]>;
  fields?: Record<string, string>;
  retryAfterSeconds?: number;
  attemptsLeft?: number;
  spaceLeftCents?: number;
};

export class AppError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public extra: AppErrorExtra = {},
  ) {
    super(message);
  }
}

export const rateLimitedError = (retryAfterSeconds: number, message = 'Too many requests. Try again shortly.') =>
  new AppError(429, 'RATE_LIMITED', message, { retryAfterSeconds: Math.max(1, Math.ceil(retryAfterSeconds)) });

/** { "company.name": ["..."], mobile: ["..."] } */
function detailsOf(error: ZodError): Record<string, string[]> {
  const details: Record<string, string[]> = {};
  for (const issue of error.issues) (details[issue.path.map(String).join('.') || 'body'] ??= []).push(issue.message);
  return details;
}

export const notFound: RequestHandler = (_req, res) => {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'We could not find that.' } });
};

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof AppError) {
    if (err.extra.retryAfterSeconds) res.set('Retry-After', String(err.extra.retryAfterSeconds));
    return res.status(err.status).json({ error: { code: err.code, message: err.message, ...err.extra } });
  }
  // /api-te mount kora public route (modules/public) ei class throw kore
  if (err instanceof ApiError) return sendError(res, err);
  if (err instanceof ZodError) {
    return res.status(422).json({
      error: { code: 'VALIDATION_FAILED', message: 'Please check the highlighted fields.', details: detailsOf(err) },
    });
  }
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      return res.status(409).json({ error: { code: 'CONFLICT', message: 'That already exists. Reload and try again.' } });
    }
    if (err.code === 'P2028' || err.code === 'P2024') {
      // Transaction/pool timeout = system busy. 500 na, 503 + retry bolo.
      res.set('Retry-After', '1');
      return res.status(503).json({ error: { code: 'BUSY', message: 'We are busy right now. Try again in a moment.' } });
    }
    if (err.code === 'P2025') return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'We could not find that.' } });
  }
  if (err instanceof Prisma.PrismaClientInitializationError) {
    logger.error({ err: err.message }, 'database unreachable');
    return res.status(503).json({ error: { code: 'DB_UNAVAILABLE', message: 'The service is not available right now. Try again in a minute.' } });
  }
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'BAD_JSON', message: 'We could not read that request. Reload and try again.' } });
  }
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'That is too large to send.' } });
  }
  logger.error({ err }, 'unhandled error');
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong on our side. Try again in a minute.' } });
};
