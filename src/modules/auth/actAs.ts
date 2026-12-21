/**
 * Investor API-te act-as (admin docs 05: A81). Session-er id `actas-` diye shuru, tai normal request-e
 * kono bartoti query nai. Prottek successful write-er audit: admin, investor-er hoye.
 */
import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { audit } from '../../lib/audit';
import { logger } from '../../lib/logger';
import { hashToken, newRefreshToken, signAccessToken } from '../../lib/tokens';
import type { Acting } from '../../lib/actAs';
import { AppError } from '../../middleware/errors';
import { ApiError, parse } from '../vestora/core/errors';
import { sha256 } from '../vestora/core/format';
import { isRead, remember, type Cached } from '../staff/core';
import { endSessions } from './sessions';

export const ACT_AS_PREFIX = 'actas-';
const SESSION_MS = 30 * 60_000;
const MAX_CODE_ATTEMPTS = 5;

export const notWhileActing = () => new ApiError(403, 'not_allowed_while_acting', "You can't do that while acting as an investor.");
const ended = () => new AppError(401, 'TOKEN_INVALID', 'Your session has ended. Please sign in again.');

export async function endActAs(id: string) {
  const s = await prisma.actAsSession.update({ where: { id }, data: { endedAt: new Date() } });
  if (s.sessionId) await endSessions(s.userId, { sessionId: s.sessionId });
}

/** Confirm-e bhul authenticator code: 5 bar hole session shesh */
export async function wrongActingCode(id: string) {
  const s = await prisma.actAsSession.update({ where: { id }, data: { codeAttempts: { increment: 1 } } });
  if (s.codeAttempts >= MAX_CODE_ATTEMPTS) await endActAs(id);
}

async function loadActing(sid: string): Promise<Acting | null> {
  const s = await prisma.actAsSession.findUnique({ where: { sessionId: sid }, select: { id: true, userId: true, staffId: true, endsAt: true, endedAt: true } });
  if (!s || s.endedAt || !s.endsAt) return null;
  const staff = await prisma.staffUser.findUnique({ where: { id: s.staffId }, select: { id: true, name: true, status: true, totpSecret: true } });
  if (!staff || staff.status !== 'active' || !staff.totpSecret) return null;
  return { id: s.id, userId: s.userId, staffId: staff.id, adminName: staff.name, endsAt: s.endsAt, totpSecret: staff.totpSecret };
}

/**
 * Process memory-te (staff auth-er moto, AUTH_CACHE_MS): porar request-e 2 ta query bache. Write shobshomoy DB
 * theke, tai admin suspend hole write shathe shathe atke. Session shesh hole `sessionAlive` age-i 401 dey.
 */
const actingCache = new Map<string, Cached<Acting | null>>();

/** `authenticate` theke: act-as session hole context, na hole null */
export async function actingSession(req: Request, res: Response): Promise<Acting | null> {
  const sid = req.auth?.sessionId;
  if (!sid?.startsWith(ACT_AS_PREFIX)) return null;
  const a = await remember(actingCache, sid, !isRead(req), () => loadActing(sid));
  if (!a || a.endsAt <= new Date()) throw ended();

  const path = req.baseUrl + req.path;
  if (req.method !== 'GET') {
    res.on('finish', () => {
      if (res.statusCode >= 400) return;
      void audit(prisma, {
        actorId: a.staffId,
        actorKind: 'admin',
        actorName: a.adminName,
        onBehalfOf: { kind: 'investor', id: a.userId },
        action: 'investor.act_as.write',
        entity: 'User',
        entityId: a.userId,
        meta: { method: req.method, path },
        ip: req.ip,
      }).catch((err) => logger.error({ err }, 'act-as audit failed'));
    });
  }
  return a;
}

export const actAsExchangeRouter = Router(); // /api/auth/act-as

// A81: link-er token ekbar-i, 60 second-er moddhe
actAsExchangeRouter.post('/exchange', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const { token } = parse(z.object({ token: z.string({ error: 'Missing token.' }).min(10).max(200) }), req.body);
  const used = () => new ApiError(410, 'act_as_token_used', 'This link was already used.');
  const s = await prisma.actAsSession.findUnique({ where: { tokenHash: sha256(token) } });
  if (!s || s.usedAt || s.endedAt) throw used();
  if (s.tokenExpiresAt <= new Date()) throw new ApiError(410, 'act_as_token_expired', 'This link has expired.');

  const user = await prisma.user.findUniqueOrThrow({ where: { id: s.userId } });
  const sessionId = `${ACT_AS_PREFIX}${randomUUID()}`;
  const endsAt = new Date(Date.now() + SESSION_MS);
  const refresh = newRefreshToken(); // shudhu sign-out-er jonno; refresh hoy na
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.actAsSession.updateMany({ where: { id: s.id, usedAt: null }, data: { usedAt: new Date(), sessionId, endsAt } });
    if (claimed.count !== 1) throw used();
    await tx.refreshToken.create({ data: { userId: user.id, sessionId, tokenHash: hashToken(refresh.token), userAgent: 'act-as', ip: req.ip, expiresAt: endsAt } });
  });
  res.json({
    tokenType: 'Bearer',
    accessToken: signAccessToken(user.id, user.role, sessionId, SESSION_MS / 1000),
    expiresIn: SESSION_MS / 1000,
    refreshToken: refresh.token,
    user: { id: user.id, publicId: user.publicId, username: user.username, role: user.role, kycStatus: user.kycStatus, accountStatus: user.accountStatus },
  });
});
