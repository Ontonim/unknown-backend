/**
 * Vestora-r ek-i error shape:
 *   { "error": { "code": "validation_failed", "message": "...", "fields": { "email": "..." } } }
 */
import type { ErrorRequestHandler, RequestHandler, Response } from 'express';
import { Prisma } from '@prisma/client';
import { ZodError, type z } from 'zod';
import { logger } from '../../../lib/logger';

export type ErrorExtra = {
  fields?: Record<string, string>;
  attemptsLeft?: number;
  retryAfterSeconds?: number;
  /** request_pending: khola request-er id */
  id?: string;
  availableCents?: number;
  /** reserve_low: reserve-e ekhon koto, reward koto */
  reserveCents?: number;
  amountCents?: number;
};

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public extra: ErrorExtra = {},
  ) {
    super(message);
  }
}

const FIELDS_MESSAGE = 'Please check the highlighted fields.';

export const validationError = (fields: Record<string, string>, message = FIELDS_MESSAGE) =>
  new ApiError(422, 'validation_failed', message, { fields });
export const unauthenticated = () => new ApiError(401, 'unauthenticated', 'Please sign in to continue.');
export const forbidden = (message = 'You do not have access to this.') => new ApiError(403, 'forbidden', message);
export const notFoundError = (message = 'We could not find that.') => new ApiError(404, 'not_found', message);
export const rateLimited = (retryAfterSeconds: number, message = 'Too many requests. Please try again shortly.') =>
  new ApiError(429, 'rate_limited', message, { retryAfterSeconds: Math.max(1, Math.ceil(retryAfterSeconds)) });

/** Zod diye parse; fail korle fields = { "company.name": "..." } */
export function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const r = schema.safeParse(input ?? {});
  if (r.success) return r.data;
  throw validationError(fieldsOf(r.error));
}

function fieldsOf(error: ZodError): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.map(String).join('.') || 'body';
    fields[key] ??= issue.message;
  }
  return fields;
}

export function sendError(res: Response, err: ApiError) {
  if (err.extra.retryAfterSeconds !== undefined && err.extra.retryAfterSeconds > 0) {
    res.set('Retry-After', String(err.extra.retryAfterSeconds));
  }
  // Public cacheable route-eo error response CDN/browser-e cache hobe na
  res.set('Cache-Control', 'no-store');
  res.status(err.status).json({ error: { code: err.code, message: err.message, ...err.extra } });
}

export const v1NotFound: RequestHandler = (req) => {
  throw notFoundError(`${req.method} ${req.baseUrl}${req.path} does not exist.`);
};

export const v1ErrorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof ApiError) return sendError(res, err);
  if (err instanceof ZodError) return sendError(res, validationError(fieldsOf(err)));
  if (err?.type === 'entity.parse.failed') {
    return sendError(res, new ApiError(422, 'validation_failed', 'The request body is not valid JSON.'));
  }
  if (err?.type === 'entity.too.large') {
    return sendError(res, new ApiError(413, 'validation_failed', 'The request is too large.'));
  }
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') return sendError(res, new ApiError(409, 'conflict', 'That already exists.'));
    if (err.code === 'P2025') return sendError(res, notFoundError());
    if (err.code === 'P2028' || err.code === 'P2024') {
      res.set('Retry-After', '1');
      return sendError(res, new ApiError(503, 'server_error', 'The server is busy. Please try again.'));
    }
  }
  if (err instanceof Prisma.PrismaClientInitializationError) {
    logger.error({ err: err.message }, 'database unreachable');
    return sendError(res, new ApiError(503, 'server_error', 'The service is temporarily unavailable.'));
  }
  logger.error({ err }, 'unhandled error (v1)');
  return sendError(res, new ApiError(500, 'server_error', 'Something went wrong on our side.'));
};
