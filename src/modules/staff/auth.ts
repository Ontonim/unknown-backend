/** Staff sign-in, session, step-up, invite, password reset: admin docs 01, A1-A9. `/api/staff` */
import { Router, type Request } from 'express';
import { z } from 'zod';
import type { Prisma, StaffUser } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { fakeVerify, hashPassword, verifyPassword } from '../../lib/password';
import { ApiError, notFoundError, parse, validationError } from '../vestora/core/errors';
import { iso, newToken, sha256 } from '../vestora/core/format';
import { ACCESS_MS, appUrl, forgetStaffAuth, IDLE_MS, mail, mailAdmins, MAX_SESSION_MS, record, staffAuth, staffDto, STEP_UP_MS, type Actor } from './core';
import { decryptSecret, encryptSecret, newSecret, otpauthUrl, verifyTotp } from './totp';

const CHALLENGE_MS = 5 * 60_000;
const MAX_TRIES = 5;
const LOCK_MS = 15 * 60_000;

export const portalOf = (kind: string): 'admin' | 'company' => (kind === 'admin' ? 'admin' : 'company');
const selfActor = (s: StaffUser): Actor => ({ kind: s.kind as 'admin' | 'company_user', id: s.id, name: s.name, onBehalfOf: null });

async function companyOf(s: StaffUser) {
  if (!s.companyId) return null;
  return prisma.listedCompany.findUnique({ where: { id: s.companyId }, select: { id: true, slug: true, name: true, status: true } });
}
export const staffView = async (s: StaffUser) => staffDto(s, await companyOf(s));

/** Breached-password list-er choto ongsho; boro list pore jog kora jabe */
const COMMON = new Set(['password1234', 'passwordpassword', '123456789012', '1234567890123', 'qwertyuiopas', 'iloveyou1234', 'adminadmin123', 'welcome12345']);
const passwordSchema = z.object({
  password: z
    .string({ error: 'Use at least 12 characters.' })
    .min(12, 'Use at least 12 characters.')
    .max(200)
    .refine((v) => !COMMON.has(v.toLowerCase()), 'This password has been leaked before. Choose another.'),
});

/** Invite (7 din, prothom admin 24 ghonta). Purono invite batil. Token shudhu link-e, DB-te hash. */
export async function createInvite(db: Prisma.TransactionClient, staffId: string, invitedBy: string | null, ttlMs = 7 * 86_400_000) {
  const token = newToken();
  const expiresAt = new Date(Date.now() + ttlMs);
  await db.staffToken.updateMany({ where: { staffId, purpose: 'invite', usedAt: null }, data: { usedAt: new Date() } });
  await db.staffToken.create({ data: { staffId, purpose: 'invite', tokenHash: sha256(token), invitedBy, expiresAt } });
  return { token, expiresAt };
}

export function mailInvite(s: { email: string; kind: string }, token: string, subject: string) {
  const link = `${appUrl(portalOf(s.kind))}/invite/${token}`;
  void mail(s.email, subject, `${subject}\n${link}\nThe link works for 7 days.`);
}

/** Write request DB theke pore (shathe shathe atke); cache mucha porar request-er jonno */
export async function endSessions(db: Prisma.TransactionClient | typeof prisma, staffId: string | string[]): Promise<Prisma.BatchPayload> {
  const ended = await db.staffSession.updateMany({ where: { staffId: Array.isArray(staffId) ? { in: staffId } : staffId, revokedAt: null }, data: { revokedAt: new Date() } });
  forgetStaffAuth(staffId);
  return ended;
}

async function challenge(staffId: string) {
  const token = `chl_${newToken()}`;
  const expiresAt = new Date(Date.now() + CHALLENGE_MS);
  await prisma.staffChallenge.deleteMany({ where: { staffId } });
  await prisma.staffChallenge.create({ data: { staffId, tokenHash: sha256(token), expiresAt } });
  return { challengeToken: token, expiresAt };
}

async function newTotp(staff: StaffUser) {
  const secret = newSecret();
  await prisma.staffUser.update({ where: { id: staff.id }, data: { totpSecret: encryptSecret(secret) } });
  return { totpSecret: secret, otpauthUrl: otpauthUrl(staff.email, secret) };
}

const tokens = () => ({ accessToken: newToken(), refreshToken: newToken(), accessExpiresAt: new Date(Date.now() + ACCESS_MS) });

const sessionBody = async (s: StaffUser, t: ReturnType<typeof tokens>) => ({
  accessToken: t.accessToken,
  refreshToken: t.refreshToken,
  accessExpiresAt: iso(t.accessExpiresAt),
  user: await staffView(s),
});

export function checkCode(staff: { totpSecret: string | null }, code: string): boolean {
  return !!staff.totpSecret && verifyTotp(decryptSecret(staff.totpSecret), code);
}

export const staffRouter = Router();

// A1
staffRouter.post('/auth/login', async (req, res) => {
  const body = parse(
    z.object({ portal: z.enum(['admin', 'company']), email: z.string().trim().toLowerCase().max(200), password: z.string().max(200) }),
    req.body,
  );
  const attempt = await prisma.staffLoginAttempt.findUnique({ where: { email: body.email } });
  const locked = attempt?.lockedUntil ? attempt.lockedUntil.getTime() - Date.now() : 0;
  if (locked > 0) {
    throw new ApiError(429, 'too_many_attempts', 'Too many wrong tries. Try again later.', { retryAfterSeconds: Math.ceil(locked / 1000) });
  }
  const staff = await prisma.staffUser.findUnique({ where: { email: body.email } });
  let ok = false;
  if (staff?.passwordHash && staff.status !== 'invited') ok = await verifyPassword(body.password, staff.passwordHash);
  else await fakeVerify(body.password);

  if (!staff || !ok) {
    const row = await prisma.staffLoginAttempt.upsert({
      where: { email: body.email },
      create: { email: body.email, failedCount: 1 },
      update: { failedCount: { increment: 1 } },
    });
    if (row.failedCount >= MAX_TRIES) {
      await prisma.staffLoginAttempt.update({ where: { email: body.email }, data: { failedCount: 0, lockedUntil: new Date(Date.now() + LOCK_MS) } });
    }
    // Email ache na nai: ek-i answer
    throw new ApiError(401, 'invalid_credentials', 'Email or password is wrong.');
  }
  await prisma.staffLoginAttempt.deleteMany({ where: { email: body.email } });
  if (portalOf(staff.kind) !== body.portal) throw new ApiError(403, 'wrong_portal', "This account can't sign in here.");
  if (staff.status === 'suspended') throw new ApiError(403, 'account_suspended', 'This account is suspended. Contact an admin.');

  // 2FA reset howar por: notun authenticator set up
  const setup = staff.totpSecret ? {} : await newTotp(staff);
  const c = await challenge(staff.id);
  res.json({ challengeToken: c.challengeToken, method: 'totp', expiresAt: iso(c.expiresAt), ...setup });
});

// A2 (invite-er prothom code-o ekhane)
staffRouter.post('/auth/2fa', async (req, res) => {
  const body = parse(z.object({ challengeToken: z.string().max(200), code: z.string().max(12) }), req.body);
  const expired = () => new ApiError(401, 'invalid_code', 'That sign-in has expired. Start again.', { attemptsLeft: 0 });
  const c = await prisma.staffChallenge.findUnique({ where: { tokenHash: sha256(body.challengeToken) }, include: { staff: true } });
  if (!c || c.expiresAt <= new Date()) throw expired();
  if (!checkCode(c.staff, body.code)) {
    const left = MAX_TRIES - c.attempts - 1;
    if (left <= 0) await prisma.staffChallenge.deleteMany({ where: { id: c.id } });
    else await prisma.staffChallenge.updateMany({ where: { id: c.id }, data: { attempts: { increment: 1 } } });
    throw new ApiError(401, 'invalid_code', 'That code is wrong.', { attemptsLeft: Math.max(0, left) });
  }
  if (c.staff.status === 'suspended') throw new ApiError(403, 'account_suspended', 'This account is suspended. Contact an admin.');

  const userAgent = req.get('user-agent')?.slice(0, 300) ?? null;
  const [before, known] = await Promise.all([
    prisma.staffSession.count({ where: { staffId: c.staffId } }),
    prisma.staffSession.count({ where: { staffId: c.staffId, userAgent } }),
  ]);
  const t = tokens();
  const staff = await prisma.$transaction(async (tx) => {
    // Challenge ekbar-i
    const used = await tx.staffChallenge.deleteMany({ where: { id: c.id } });
    if (used.count !== 1) throw expired();
    const updated = await tx.staffUser.update({ where: { id: c.staffId }, data: { status: 'active', lastSignInAt: new Date() } });
    await tx.staffToken.updateMany({ where: { staffId: c.staffId, purpose: 'invite', usedAt: null }, data: { usedAt: new Date() } });
    await tx.staffSession.create({
      data: {
        staffId: c.staffId,
        portal: portalOf(updated.kind),
        accessHash: sha256(t.accessToken),
        accessExpiresAt: t.accessExpiresAt,
        refreshHash: sha256(t.refreshToken),
        userAgent,
        ip: req.ip,
      },
    });
    await record(tx, req, { action: 'auth.sign_in', entity: 'StaffUser', entityId: updated.id, label: updated.name, companyId: updated.companyId }, selfActor(updated));
    return updated;
  });
  // Notun device (deshe-r tothyo amader kache nai)
  if (before > 0 && known === 0) {
    void mailAdmins('Staff sign-in from a new device', `${staff.name} signed in from ${userAgent ?? 'an unknown device'} (${req.ip}).`);
  }
  res.json(await sessionBody(staff, t));
});

// A3: refresh token ekbar-i; dubar ele shob session shesh
staffRouter.post('/auth/refresh', async (req, res) => {
  const { refreshToken } = parse(z.object({ refreshToken: z.string().max(200) }), req.body);
  const hash = sha256(refreshToken);
  const unauth = () => new ApiError(401, 'unauthenticated', 'Please sign in to continue.');
  const reused = await prisma.staffSession.findFirst({ where: { usedRefresh: { has: hash } }, select: { staffId: true } });
  if (reused) {
    await endSessions(prisma, reused.staffId);
    throw unauth();
  }
  const s = await prisma.staffSession.findUnique({ where: { refreshHash: hash }, include: { staff: true } });
  const now = Date.now();
  if (!s || s.revokedAt || s.staff.status !== 'active' || now - s.lastActiveAt.getTime() > IDLE_MS || now - s.createdAt.getTime() > MAX_SESSION_MS) {
    throw unauth();
  }
  const t = tokens();
  const claimed = await prisma.staffSession.updateMany({
    where: { id: s.id, refreshHash: hash },
    data: {
      accessHash: sha256(t.accessToken),
      accessExpiresAt: t.accessExpiresAt,
      refreshHash: sha256(t.refreshToken),
      usedRefresh: { push: hash },
      lastActiveAt: new Date(),
    },
  });
  if (claimed.count !== 1) throw unauth();
  res.json(await sessionBody(s.staff, t));
});

// A4
staffRouter.post('/auth/logout', staffAuth, async (req, res) => {
  await prisma.$transaction(async (tx) => {
    await tx.staffSession.update({ where: { id: req.staff!.sessionId }, data: { revokedAt: new Date() } });
    await record(tx, req, { action: 'auth.sign_out', entity: 'StaffUser', entityId: req.staff!.id, label: req.staff!.name, companyId: req.staff!.companyId });
  });
  forgetStaffAuth(req.staff!.id);
  res.status(204).end();
});

// A5
staffRouter.get('/me', staffAuth, async (req, res) => {
  res.json(await staffView(req.staff!));
});

const stepTries = new Map<string, number>();

// A6
staffRouter.post('/auth/step-up', staffAuth, async (req: Request, res) => {
  const { code } = parse(z.object({ code: z.string().max(12) }), req.body);
  const s = req.staff!;
  if (!checkCode(s, code)) {
    const tries = (stepTries.get(s.sessionId) ?? 0) + 1;
    stepTries.set(s.sessionId, tries);
    if (tries >= MAX_TRIES) {
      stepTries.delete(s.sessionId);
      await prisma.staffSession.update({ where: { id: s.sessionId }, data: { revokedAt: new Date() } });
    }
    throw new ApiError(401, 'invalid_code', 'That code is wrong.', { attemptsLeft: Math.max(0, MAX_TRIES - tries) });
  }
  stepTries.delete(s.sessionId);
  const token = `stp_${newToken()}`;
  const expiresAt = new Date(Date.now() + STEP_UP_MS);
  await prisma.staffSession.update({ where: { id: s.sessionId }, data: { stepUpHash: sha256(token), stepUpExpiresAt: expiresAt } });
  res.json({ stepUpToken: token, expiresAt: iso(expiresAt) });
});

async function invite(token: string) {
  const row = await prisma.staffToken.findUnique({ where: { tokenHash: sha256(token) }, include: { staff: true } });
  if (!row || row.purpose !== 'invite' || row.usedAt) throw new ApiError(404, 'invite_not_found', 'This invite link does not work. Ask for a new one.');
  if (row.expiresAt <= new Date()) throw new ApiError(410, 'invite_expired', 'This invite has expired. Ask for a new one.');
  return row;
}

// A7
staffRouter.get('/invites/:token', async (req, res) => {
  const row = await invite(String(req.params.token));
  const [company, by] = await Promise.all([
    companyOf(row.staff),
    row.invitedBy ? prisma.staffUser.findUnique({ where: { id: row.invitedBy }, select: { name: true } }) : null,
  ]);
  res.json({
    email: row.staff.email,
    name: row.staff.name,
    kind: row.staff.kind,
    companyRole: row.staff.companyRole,
    companyName: company?.name ?? null,
    invitedBy: by?.name ?? null,
    expiresAt: iso(row.expiresAt),
  });
});

// A8: password; account "active" hoy prothom code-er por (A2)
staffRouter.post('/invites/:token/accept', async (req, res) => {
  const row = await invite(String(req.params.token));
  const { password } = parse(passwordSchema, req.body);
  const updated = await prisma.staffUser.update({ where: { id: row.staffId }, data: { passwordHash: await hashPassword(password) } });
  const totp = await newTotp(updated);
  const c = await challenge(updated.id);
  res.json({ challengeToken: c.challengeToken, ...totp });
});

// A9
staffRouter.post('/auth/password-reset', async (req, res) => {
  const body = parse(z.object({ email: z.string().trim().toLowerCase().max(200), portal: z.enum(['admin', 'company']) }), req.body);
  const staff = await prisma.staffUser.findUnique({ where: { email: body.email } });
  if (staff && staff.status === 'active' && portalOf(staff.kind) === body.portal) {
    const token = newToken();
    await prisma.staffToken.create({
      data: { staffId: staff.id, purpose: 'password_reset', tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) },
    });
    void mail(staff.email, 'Reset your password', `Open this link within 1 hour:\n${appUrl(body.portal)}/password-reset?token=${token}`);
  }
  res.status(204).end();
});

staffRouter.post('/auth/password-reset/confirm', async (req, res) => {
  const body = parse(passwordSchema.extend({ token: z.string().max(200), code: z.string().max(12) }), req.body);
  const dead = () => notFoundError('This reset link does not work. Ask for a new one.');
  const row = await prisma.staffToken.findUnique({ where: { tokenHash: sha256(body.token) }, include: { staff: true } });
  if (!row || row.purpose !== 'password_reset' || row.usedAt || row.expiresAt <= new Date()) throw dead();
  if (!checkCode(row.staff, body.code)) throw validationError({ code: 'That code is wrong.' });
  const passwordHash = await hashPassword(body.password);
  await prisma.$transaction(async (tx) => {
    const used = await tx.staffToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
    if (used.count !== 1) throw dead();
    await tx.staffUser.update({ where: { id: row.staffId }, data: { passwordHash } });
    await endSessions(tx, row.staffId);
    await record(tx, req, { action: 'auth.password_reset', entity: 'StaffUser', entityId: row.staffId, label: row.staff.name, companyId: row.staff.companyId }, selfActor(row.staff));
  });
  res.status(204).end();
});
