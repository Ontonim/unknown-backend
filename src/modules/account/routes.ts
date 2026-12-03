/**
 * Account (doc 08: endpoint 53, 56, 57, 58), `/api/me`-r niche.
 * Notification setting shudhu investor-er; security (device, two-step, password) je kono login kora account-er.
 */
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { audit } from '../../lib/audit';
import { hashPassword, verifyPassword } from '../../lib/password';
import { authenticate, invalidateAuthUser, requireRole } from '../../middleware/auth';
import { AppError } from '../../middleware/errors';
import { makeLimiter } from '../../middleware/rateLimit';
import { passwordField } from '../auth/schema';
import { redeemCode, sendSecurityCode } from '../auth/codes';
import { deviceName, endSessions } from '../auth/sessions';
import { sendSecurityEmail } from '../notifications/email';
import { notFoundError, parse, validationError } from '../vestora/core/errors';
import { acting } from '../../lib/actAs';
import { ACT_AS_PREFIX, notWhileActing } from '../auth/actAs';
import { iso } from '../vestora/core/format';

export const accountRouter = Router();
const investor = [authenticate, requireRole('USER')];

/* --------------------------- 53. email settings ---------------------------- */

const on = z.boolean({ error: 'Choose on or off.' });
const settingsBody = z.object({ email: z.object({ investments: on, wallet: on, watchlist: on, companyUpdates: on }, { error: 'Send all four switches.' }) });

const settingsDto = (s: { investments: boolean; wallet: boolean; watchlist: boolean; companyUpdates: boolean } | null) => ({
  email: {
    investments: s?.investments ?? true,
    wallet: s?.wallet ?? true,
    watchlist: s?.watchlist ?? true,
    companyUpdates: s?.companyUpdates ?? true,
  },
});

accountRouter.get('/notification-settings', ...investor, async (req, res) => {
  res.json(settingsDto(await prisma.notificationSettings.findUnique({ where: { userId: req.auth!.id } })));
});

accountRouter.put('/notification-settings', ...investor, async (req, res) => {
  const { email } = parse(settingsBody, req.body);
  const userId = req.auth!.id;
  const saved = await prisma.notificationSettings.upsert({ where: { userId }, create: { userId, ...email }, update: email });
  res.json(settingsDto(saved));
});

/* ------------------------------- 56. devices ------------------------------- */

accountRouter.get('/devices', authenticate, async (req, res) => {
  const rows = await prisma.refreshToken.findMany({
    where: { userId: req.auth!.id, revokedAt: null, expiresAt: { gt: new Date() }, NOT: { sessionId: { startsWith: ACT_AS_PREFIX } } },
    orderBy: [{ lastActiveAt: 'desc' }, { id: 'desc' }],
    select: { sessionId: true, userAgent: true, lastActiveAt: true },
    take: 100,
  });
  const current = req.auth!.sessionId;
  res.json(
    rows
      .map((r) => ({
        id: r.sessionId,
        name: deviceName(r.userAgent),
        location: null as string | null, // IP theke shohor ber korar service nai
        lastActiveAt: iso(r.lastActiveAt),
        current: r.sessionId === current,
      }))
      .sort((a, b) => Number(b.current) - Number(a.current)),
  );
});

accountRouter.delete('/devices/:id', authenticate, async (req, res) => {
  const id = String(req.params.id);
  if (id === req.auth!.sessionId) throw new AppError(409, 'current_device', "You're using this device. Sign out instead.");
  const ended = await endSessions(req.auth!.id, { sessionId: id, expiresAt: { gt: new Date() } });
  if (!ended) throw notFoundError('That device is already signed out.');
  res.status(204).end();
});

/* --------------------------- 57. two-step sign-in -------------------------- */

for (const [path, purpose] of [['/2fa/setup', 'tfa_enable'], ['/2fa/disable', 'tfa_disable']] as const) {
  accountRouter.post(path, authenticate, async (req, res) => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.auth!.id }, select: { id: true, mobile: true } });
    res.json({ id: await sendSecurityCode(user, purpose), ...(acting() ? { codeChannel: 'admin_authenticator' } : {}) });
  });
}

const CODE = 'Enter the 6-digit code.';
const AGAIN = 'Start again to get a new code.';
const confirmBody = z.object({
  id: z.string({ error: AGAIN }).min(1, AGAIN).max(64, AGAIN),
  code: z.string({ error: CODE }).trim().regex(/^\d{6}$/, CODE),
});

accountRouter.post('/2fa/confirm', authenticate, async (req, res) => {
  const body = parse(confirmBody, req.body);
  const userId = req.auth!.id;
  const row = await redeemCode(
    body.id,
    body.code,
    ['tfa_enable', 'tfa_disable'],
    {
      gone: () => new AppError(404, 'not_found', 'Start again to get a new code.'),
      expired: () => new AppError(422, 'otp_expired', 'That code has expired. Start again to get a new one.'),
    },
    userId,
  );
  const twoFactorEnabled = row.purpose === 'tfa_enable';
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { twoFactorEnabled } });
    await audit(tx, { actorId: userId, action: twoFactorEnabled ? 'security.2fa_on' : 'security.2fa_off', entity: 'User', entityId: userId, ip: req.ip });
  });
  await invalidateAuthUser(userId);
  await sendSecurityEmail(userId, `Two-step sign-in is ${twoFactorEnabled ? 'on' : 'off'}`, "If this wasn't you, change your password.");
  res.json({ twoFactorEnabled });
});

/* ------------------------------- 58. password ------------------------------ */

const passwordLimit = makeLimiter({
  prefix: 'password',
  points: 10,
  durationSec: 600,
  key: (req) => req.auth!.id,
  message: 'Too many tries. Try again in a few minutes.',
});
const CURRENT = 'Enter your current password.';
const passwordBody = z.object({
  currentPassword: z.string({ error: CURRENT }).min(1, CURRENT).max(128, CURRENT),
  newPassword: passwordField,
});
const wrongPassword = () => {
  const message = "That isn't your current password.";
  return new AppError(422, 'wrong_password', message, { fields: { currentPassword: message } });
};

accountRouter.put('/password', authenticate, passwordLimit, async (req, res) => {
  if (acting()) throw notWhileActing();
  const body = parse(passwordBody, req.body);
  const userId = req.auth!.id;
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { passwordHash: true } });
  if (!(await verifyPassword(body.currentPassword, user.passwordHash))) throw wrongPassword();
  if (body.newPassword === body.currentPassword) throw validationError({ newPassword: "Choose a password you aren't using now." });
  const passwordHash = await hashPassword(body.newPassword);

  await prisma.$transaction(async (tx) => {
    // Ei majhe onno request password bodle fele thakle purono-ta ar chole na
    const changed = await tx.user.updateMany({ where: { id: userId, passwordHash: user.passwordHash }, data: { passwordHash } });
    if (changed.count !== 1) throw wrongPassword();
    // Purono password diye shuru howa sign-in code batil
    await tx.securityCode.updateMany({ where: { userId, usedAt: null, voidedAt: null }, data: { voidedAt: new Date() } });
    await audit(tx, { actorId: userId, action: 'security.password_change', entity: 'User', entityId: userId, ip: req.ip });
  });
  // Ei device login thake, baki shob session bondho
  await endSessions(userId, req.auth!.sessionId ? { sessionId: { not: req.auth!.sessionId } } : {});
  await sendSecurityEmail(userId, 'Your password was changed', "If this wasn't you, contact us now.");
  res.status(204).end();
});
