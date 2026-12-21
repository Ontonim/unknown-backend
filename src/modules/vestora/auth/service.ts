/** Login (lockout shoho) ar password reset */
import { Prisma } from '@prisma/client';
import { prisma } from '../../../lib/prisma';
import { fakeVerify, hashPassword, verifyPassword } from '../../../lib/password';
import { LOGIN_LOCK_SEC, LOGIN_MAX_FAILURES, RESET_TTL_SEC, webUrl } from '../config';
import { ApiError } from '../core/errors';
import { addSeconds, newId, newToken, sha256, sqlUtc } from '../core/format';
import { sendEmail } from '../core/notify';
import { forgetUserSessions, saveSession, type SessionDraft } from '../core/session';

async function accountLocked(email: string): Promise<ApiError> {
  const row = await prisma.vLoginAttempt.findUnique({ where: { email }, select: { lockedUntil: true } });
  const ms = (row?.lockedUntil?.getTime() ?? 0) - Date.now();
  return new ApiError(423, 'account_locked', 'Too many failed attempts. This account is locked for a short while.', {
    retryAfterSeconds: Math.max(1, Math.ceil(ms / 1000)),
  });
}

/**
 * Password check-er AGE attempt count kora hoy, tai parallel guess-eo 10 tar beshi jay na.
 * Ek statement (1 RTT): ON CONFLICT DO UPDATE row lock ney, tai ek email-er parallel attempt line-e dhoke;
 * WHERE lock chola obosthay update atkay (0 row = locked). Lock shesh / 1 din purono hole notun kore gona.
 * Account na thakleo same behaviour, tai kon email registered ta bojha jay na. Big O: PK, O(log N).
 */
async function claimLoginAttempt(email: string) {
  const now = new Date();
  const lockUntil = sqlUtc(addSeconds(now, LOGIN_LOCK_SEC));
  const next = Prisma.sql`CASE WHEN a."lockedUntil" IS NOT NULL OR a."updatedAt" < ${sqlUtc(addSeconds(now, -86_400))}
    THEN 1 ELSE a."failedCount" + 1 END`;
  const claimed = await prisma.$executeRaw`
    INSERT INTO "vestora_login_attempts" AS a ("email", "failedCount", "lockedUntil", "updatedAt")
    VALUES (${email}, 1, ${LOGIN_MAX_FAILURES <= 1 ? lockUntil : null}, ${sqlUtc(now)})
    ON CONFLICT ("email") DO UPDATE SET
      "failedCount" = ${next},
      "lockedUntil" = CASE WHEN ${next} >= ${LOGIN_MAX_FAILURES} THEN ${lockUntil} ELSE NULL END,
      "updatedAt" = ${sqlUtc(now)}
    WHERE a."lockedUntil" IS NULL OR a."lockedUntil" <= ${sqlUtc(now)}`;
  if (claimed === 0) throw await accountLocked(email);
}

/** Login: claim ‖ user read (1 RTT) → scrypt → attempt reset ‖ lastLoginAt ‖ session (1 RTT) */
export async function checkCredentials(email: string, password: string, draft: SessionDraft) {
  const [, user] = await Promise.all([claimLoginAttempt(email), prisma.vUser.findUnique({ where: { email } })]);
  const invalid = new ApiError(401, 'invalid_credentials', 'The email or password is not right.');
  if (!user) {
    await fakeVerify(password); // response time same rakhte
    throw invalid;
  }
  if (!(await verifyPassword(password, user.passwordHash))) throw invalid;

  const [, updated] = await Promise.all([
    prisma.vLoginAttempt.deleteMany({ where: { email } }),
    prisma.vUser.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } }),
    saveSession(prisma, draft, user.id),
  ]);
  return updated;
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

const resetInvalid = () => new ApiError(400, 'token_invalid', 'This reset link is not valid. Please request a new one.');

/** Usable reset token (1 RTT). Route eta session read-er shathe parallel chalay */
export async function resetTokenFor(token: string) {
  const row = await prisma.vAuthToken.findUnique({
    where: { tokenHash: sha256(token) },
    select: { id: true, userId: true, purpose: true, usedAt: true, expiresAt: true, user: { select: { email: true } } },
  });
  if (!row || row.purpose !== 'password_reset' || row.usedAt) throw resetInvalid();
  if (row.expiresAt <= new Date()) {
    throw new ApiError(410, 'token_expired', 'This reset link has expired. Please request a new one.');
  }
  return row;
}

export async function resetPassword(
  row: Awaited<ReturnType<typeof resetTokenFor>>,
  password: string,
  currentSessionId?: string,
) {
  const passwordHash = await hashPassword(password);
  await prisma.$transaction(async (tx) => {
    const used = await tx.vAuthToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
    if (used.count !== 1) throw resetInvalid();
    await tx.vUser.update({ where: { id: row.userId }, data: { passwordHash } });
    // Ei request-er nijer session chhara baki shob bondho
    await tx.vSession.deleteMany({
      where: { userId: row.userId, ...(currentSessionId ? { id: { not: currentSessionId } } : {}) },
    });
    await tx.vLoginAttempt.deleteMany({ where: { email: row.user.email } });
  });
  forgetUserSessions(row.userId); // muche-fela session cache theke-o bad, current-ta notun user data abar porbe
}
