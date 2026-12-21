/**
 * 6 digit SMS code (doc 08: two-step sign-in chalu/bondho ar sign-in challenge; doc 10: password reset).
 * 5 minute, 5 chesta, ghonta-y seemito. DB-te shudhu hash; ek code ekbar-i.
 */
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { generateOtp, hashOtp, otpMatches } from '../../lib/otp';
import { AppError, rateLimitedError } from '../../middleware/errors';
import { sendCodeSms } from '../vestora/core/notify';
import { acting, actingFor } from '../../lib/actAs';
import { decryptSecret, verifyTotp } from '../staff/totp';
import { wrongActingCode } from './actAs';

export type CodePurpose = 'login' | 'tfa_enable' | 'tfa_disable' | 'password_reset';

export const CODE_TTL_MS = 5 * 60_000;
export const CODE_MAX_ATTEMPTS = 5;
/** Ghonta-y koyta SMS (SMS bombing thekate): sign-in, settings ar password reset alada */
export const codeLimits = { loginPerHour: 10, settingsPerHour: 5, resetPerHour: 5 };

const GROUPS: { purposes: CodePurpose[]; limit: keyof typeof codeLimits }[] = [
  { purposes: ['login'], limit: 'loginPerHour' },
  { purposes: ['tfa_enable', 'tfa_disable'], limit: 'settingsPerHour' },
  { purposes: ['password_reset'], limit: 'resetPerHour' },
];

export async function sendSecurityCode(user: { id: string; mobile: string }, purpose: CodePurpose): Promise<string> {
  const { purposes, limit: limitName } = GROUPS.find((g) => g.purposes.includes(purpose))!;
  const limit = codeLimits[limitName];
  const id = randomUUID();
  const code = generateOtp();
  await prisma.$transaction(async (tx) => {
    // Ek user-er code request ek-ek kore, tai parallel request-eo limit chharay na
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`code:${user.id}`}))`;
    const recent = await tx.securityCode.findMany({
      where: { userId: user.id, purpose: { in: purposes }, createdAt: { gt: new Date(Date.now() - 3_600_000) } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
      take: limit,
    });
    const oldestCounted = recent[limit - 1];
    if (oldestCounted) {
      const wait = (oldestCounted.createdAt.getTime() + 3_600_000 - Date.now()) / 1000;
      throw rateLimitedError(wait, 'Too many codes asked for. Try again later.');
    }
    // Notun code purono-ta batil kore. Sign-in challenge alada device-e ek shathe cholte pare, tai oi-ta bad
    if (purpose !== 'login') {
      await tx.securityCode.updateMany({ where: { userId: user.id, purpose: { in: purposes }, usedAt: null, voidedAt: null }, data: { voidedAt: new Date() } });
    }
    await tx.securityCode.create({
      data: { id, userId: user.id, purpose, codeHash: hashOtp(id, purpose, code), expiresAt: new Date(Date.now() + CODE_TTL_MS) },
    });
  });
  if (!actingFor(user.id)) await sendCodeSms(user.mobile, code);
  return id;
}

/**
 * Code milano. Thik hole row ferot (ar bebohar hoye gelo). `gone` = id nai ba age-i bebohar kora;
 * `expired` = somoy shesh. Duto-r answer flow onujayi alada, tai caller dey.
 */
export async function redeemCode(
  id: string,
  code: string,
  purposes: CodePurpose[],
  errors: CodeErrors,
  userId?: string,
) {
  const now = new Date();
  const scope: Prisma.SecurityCodeWhereInput = { id, purpose: { in: purposes }, ...(userId ? { userId } : {}) };
  // Compare-er AGE attempt gona ar row porha ek query-te (atomic), tai ek shathe onek request diye 5-er beshi guess hoy na
  const [row] = await prisma.securityCode.updateManyAndReturn({
    where: { ...scope, usedAt: null, voidedAt: null, attempts: { lt: CODE_MAX_ATTEMPTS }, expiresAt: { gt: now } },
    data: { attempts: { increment: 1 } },
  });
  if (!row) throw await redeemFailure(scope, errors, now);

  const admin = acting();
  if (admin ? !verifyTotp(decryptSecret(admin.totpSecret), code) : !otpMatches(row.codeHash, id, row.purpose, code)) {
    if (admin) await wrongActingCode(admin.id);
    throw new AppError(422, 'invalid_otp', "That code isn't right. Check the text message and try again.", {
      attemptsLeft: Math.max(0, CODE_MAX_ATTEMPTS - row.attempts), // RETURNING-er man: alada porha lage na
    });
  }
  const used = await prisma.securityCode.updateMany({ where: { id, usedAt: null }, data: { usedAt: new Date() } });
  if (used.count !== 1) throw errors.gone();
  return row;
}

type CodeErrors = { gone: () => AppError; expired: () => AppError };

const codeDead = () => new AppError(422, 'otp_expired', 'That code has expired. Start again to get a new one.');

/** Claim hoy ni: keno, sheta bujhte ekbar porha (shudhu failure path-e) */
async function redeemFailure(scope: Prisma.SecurityCodeWhereInput, errors: CodeErrors, now: Date): Promise<AppError> {
  const row = await prisma.securityCode.findFirst({
    where: scope,
    select: { usedAt: true, voidedAt: true, attempts: true, expiresAt: true },
  });
  if (!row || row.usedAt) return errors.gone();
  if (row.voidedAt || row.attempts >= CODE_MAX_ATTEMPTS) return codeDead();
  if (row.expiresAt <= now) return errors.expired();
  return codeDead(); // ei muhurte onno request bodle diyeche
}
