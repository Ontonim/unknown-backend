/**
 * 54, 55 (doc 08). Download link 5 minute-er HMAC-signed; link-i permission, tai file route-e login lage na.
 * App shudhu `https` link khole: production-e `API_PUBLIC_URL` https hote hobe.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { env } from '../../config/env';
import { clockNow } from '../../lib/clock';
import { authenticate, requireRole } from '../../middleware/auth';
import { apiPublicUrl } from '../vestora/config';
import { forbidden, notFoundError } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { buildStatement, fileName, listPeriods } from './service';

export const LINK_TTL_MS = 5 * 60_000;

const secret = createHmac('sha256', env.FILE_SIGNING_SECRET ?? env.OTP_SECRET).update('statement-link').digest();
const sign = (payload: string) => createHmac('sha256', secret).update(payload).digest('base64url');

export function statementToken(userId: string, statementId: string, expires: number): string {
  const payload = Buffer.from(JSON.stringify([userId, statementId, expires])).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

function readToken(token: string): { userId: string; statementId: string } {
  const bad = () => forbidden('This download link is invalid or has expired.');
  const [payload, signature] = token.split('.');
  if (!payload || !signature) throw bad();
  const given = Buffer.from(signature);
  const expected = Buffer.from(sign(payload));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw bad();
  const [userId, statementId, expires] = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as [string, string, number];
  if (!(expires > Date.now())) throw bad();
  return { userId, statementId };
}

const find = async (userId: string, id: string) => {
  const period = (await listPeriods(userId, await clockNow())).find((p) => p.id === id);
  if (!period) throw notFoundError('We could not find that statement.');
  return period;
};

export const statementsRouter = Router(); // /api/statements
statementsRouter.use(authenticate, requireRole('USER'));

statementsRouter.get('/', async (req, res) => {
  const periods = await listPeriods(req.auth!.id, await clockNow());
  res.json(periods.map((p) => ({ id: p.id, period: p.period, kind: p.kind, readyAt: iso(p.readyAt) })));
});

statementsRouter.get('/:id/download', async (req, res) => {
  const period = await find(req.auth!.id, String(req.params.id));
  const expires = Date.now() + LINK_TTL_MS;
  res.json({
    url: `${apiPublicUrl}/api/statement-files/${statementToken(req.auth!.id, period.id, expires)}/${fileName(period)}`,
    expiresAt: iso(new Date(expires)),
  });
});

export const statementFilesRouter = Router(); // /api/statement-files

statementFilesRouter.get('/:token/:name', async (req, res) => {
  const { userId, statementId } = readToken(String(req.params.token));
  const period = await find(userId, statementId);
  const pdf = await buildStatement(userId, period);
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `inline; filename="${fileName(period)}"`,
    'Cache-Control': 'private, no-store',
  });
  res.send(pdf);
});
