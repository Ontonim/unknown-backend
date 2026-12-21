/**
 * Idempotency-Key (rule 11): taka move kore emon POST-e app ekta UUID pathay.
 * Ek key abar ashle prothom answer-i ferot jay, kaj dubar hoy na.
 *
 * Key, kaj ar answer EK-I transaction-e save hoy:
 *  - kaj fail korle (jemon insufficient funds) key-o save hoy na, abar chesta kora jay
 *  - ek shathe duto same request ashle ditiyo-ta prothom-tar commit porjonto atke, tarpor saved answer pay
 *
 * Bebohar (route-e `authenticate`-er pore):
 *   await sendIdempotent(req, res, async (tx) => {
 *     await moveFunds(tx, ...);          // shob DB write `tx` diye
 *     return { status: 201, body: dto };
 *   });
 * Notification/SMS `sendIdempotent` sesh howar pore, ar shudhu `replayed === false` hole.
 */
import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AppError } from '../middleware/errors';
import { prisma } from './prisma';

type Work = (tx: Prisma.TransactionClient) => Promise<{ status: number; body?: unknown }>;
export type IdempotentResult = { status: number; body: unknown; replayed: boolean };

const uuid = z.uuid();
/** Ek campaign-e onek invest ek-ek kore hoy (row lock), tai default 2s/5s-er cheye beshi somoy */
const TRANSACTION = { maxWait: 10_000, timeout: 20_000 };

/** Object key-r order ja-i hok, same body = same hash */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export async function runIdempotent(req: Request, work: Work): Promise<IdempotentResult> {
  const userId = req.auth?.id;
  if (!userId) throw new AppError(401, 'UNAUTHORIZED', 'Please sign in to continue.');

  const header = uuid.safeParse(req.get('idempotency-key'));
  if (!header.success) {
    throw new AppError(422, 'IDEMPOTENCY_KEY_REQUIRED', 'We could not send this safely. Reload the page and try again.');
  }
  const key = header.data.toLowerCase();
  const requestHash = createHash('sha256')
    .update(stableJson({ method: req.method, path: req.baseUrl + req.path, body: req.body ?? null }))
    .digest('hex');
  const where = { userId_key: { userId, key } };

  const replay = (row: { requestHash: string; statusCode: number; response: Prisma.JsonValue }): IdempotentResult => {
    if (row.requestHash !== requestHash) {
      throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'The details changed. Check them and try again.');
    }
    return { status: row.statusCode, body: row.response, replayed: true };
  };

  // Age alada findUnique nai: prothombar-er request (beshirbhag) ek round trip kom. Key thakle niche
  // insert P2002 dey, tokhon saved answer pora hoy (shudhu retry-te ekta query beshi)
  try {
    return await prisma.$transaction(async (tx) => {
      // Age key insert: parallel request ekhanei atke jay (unique index)
      await tx.idempotencyKey.create({ data: { userId, key, requestHash } });
      const result = await work(tx);
      // JSON-e ghuriye nei, tahole prothom answer ar replay hubohu same
      const body: Prisma.InputJsonValue | null = result.body === undefined ? null : JSON.parse(JSON.stringify(result.body));
      await tx.idempotencyKey.update({ where, data: { statusCode: result.status, response: body ?? Prisma.DbNull } });
      return { status: result.status, body, replayed: false };
    }, TRANSACTION);
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      const winner = await prisma.idempotencyKey.findUnique({ where });
      if (winner) return replay(winner); // na paile P2002 ta kaj-er nijer, niche throw
    }
    throw e;
  }
}

export async function sendIdempotent(req: Request, res: Response, work: Work): Promise<IdempotentResult> {
  const result = await runIdempotent(req, work);
  if (result.body === null) res.status(result.status).end();
  else res.status(result.status).json(result.body);
  return result;
}
