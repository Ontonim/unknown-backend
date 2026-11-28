/** Login (lockout shoho) ar password reset */
import { prisma } from '../../../lib/prisma';
import { fakeVerify, hashPassword, verifyPassword } from '../../../lib/password';
import { LOGIN_LOCK_SEC, LOGIN_MAX_FAILURES, RESET_TTL_SEC, webUrl } from '../config';
import { ApiError } from '../core/errors';
import { addSeconds, newId, newToken, sha256 } from '../core/format';
import { sendEmail } from '../core/notify';

/**
 * Password check-er AGE attempt count kora hoy (per email lock), tai parallel guess-eo 10 tar beshi jay na.
 * Account na thakleo same behaviour, tai kon email registered ta bojha jay na.
 */
async function claimLoginAttempt(email: string) {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`vs:login:${email}`}))`;
    const now = new Date();
    const row = await tx.vLoginAttempt.findUnique({ where: { email } });
    if (row?.lockedUntil && row.lockedUntil > now) {
      throw new ApiError(423, 'account_locked', 'Too many failed attempts. This account is locked for a short while.', {
        retryAfterSeconds: Math.ceil((row.lockedUntil.getTime() - now.getTime()) / 1000),
      });
    }
    // Lock shesh hoye gele ba onek age-r failure hole notun kore gona
    const stale = !row || row.lockedUntil !== null || row.updatedAt < addSeconds(now, -86_400);
    const failedCount = stale ? 1 : row.failedCount + 1;
    const data = {
      failedCount,
      lockedUntil: failedCount >= LOGIN_MAX_FAILURES ? addSeconds(now, LOGIN_LOCK_SEC) : null,
      updatedAt: now,
    };
    await tx.vLoginAttempt.upsert({ where: { email }, create: { email, ...data }, update: data });
  });
}

export async function checkCredentials(email: string, password: string) {
  await claimLoginAttempt(email);
  const invalid = new ApiError(401, 'invalid_credentials', 'The email or password is not right.');
  const user = await prisma.vUser.findUnique({ where: { email } });
  if (!user) {
    await fakeVerify(password); // response time same rakhte
    throw invalid;
  }
  if (!(await verifyPassword(password, user.passwordHash))) throw invalid;

  await prisma.vLoginAttempt.deleteMany({ where: { email } });
  return prisma.vUser.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
}

export async function sendResetLink(email: string) {
  const user = await prisma.vUser.findUnique({ where: { email }, select: { id: true } });
  if (!user) return;
  const token = newToken();
  const now = new Date();
  await prisma.$transaction([
    prisma.vAuthToken.updateMany({
      where: { userId: user.id, purpose: 'password_reset', usedAt: null },
      data: { usedAt: now },
    }),
    prisma.vAuthToken.create({
      data: {
        id: newId('tok'),
        userId: user.id,
        purpose: 'password_reset',
        tokenHash: sha256(token),
        expiresAt: addSeconds(now, RESET_TTL_SEC),
      },
    }),
  ]);
  await sendEmail({
    to: email,
    subject: 'Reset your Vestora password',
    // Token URL-er # er pore: server log ar Referer header-e jay na
    text: `Use this link within 30 minutes to set a new password:\n${webUrl}/reset-password#token=${token}\n\nIf you did not ask for this, you can ignore this email.`,
  });
}

export async function resetPassword(token: string, password: string, currentSessionId?: string) {
  const invalid = new ApiError(400, 'token_invalid', 'This reset link is not valid. Please request a new one.');
  const row = await prisma.vAuthToken.findUnique({ where: { tokenHash: sha256(token) }, include: { user: true } });
  if (!row || row.purpose !== 'password_reset' || row.usedAt) throw invalid;
  if (row.expiresAt <= new Date()) {
    throw new ApiError(410, 'token_expired', 'This reset link has expired. Please request a new one.');
  }
  const passwordHash = await hashPassword(password);
  await prisma.$transaction(async (tx) => {
    const used = await tx.vAuthToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
    if (used.count !== 1) throw invalid;
    await tx.vUser.update({ where: { id: row.userId }, data: { passwordHash } });
    // Ei request-er nijer session chhara baki shob bondho
    await tx.vSession.deleteMany({
      where: { userId: row.userId, ...(currentSessionId ? { id: { not: currentSessionId } } : {}) },
    });
    await tx.vLoginAttempt.deleteMany({ where: { email: row.user.email } });
  });
}
