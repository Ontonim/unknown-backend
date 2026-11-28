/**
 * Pending registration + SMS code. Investor register ar company invite accept, duto-i eta use kore.
 * Security: code 10 minute, proti code-e 5 attempt, proti phone-e ghonta-y 5 SMS,
 * DB-te shudhu code-er hash, response-e code kokhono na.
 */
import type { Prisma, VAccountType, VRegistration, VUser } from '@prisma/client';
import { Prisma as PrismaNs } from '@prisma/client';
import { env } from '../../../config/env';
import { prisma } from '../../../lib/prisma';
import { generateOtp, hashOtp, otpMatches } from '../../../lib/otp';
import {
  OTP_LENGTH,
  OTP_MAX_ATTEMPTS,
  OTP_MAX_SENDS_PER_HOUR,
  OTP_RESEND_SEC,
  OTP_TTL_SEC,
  REGISTRATION_TTL_SEC,
} from '../config';
import { ApiError, rateLimited } from '../core/errors';
import { addSeconds, iso, newId } from '../core/format';
import { sendCodeSms } from '../core/notify';
import { maskPhone } from '../core/validators';

const PURPOSE = 'VESTORA_REGISTER';

type Tx = Prisma.TransactionClient;

export type NewRegistration = {
  accountType: VAccountType;
  fullName: string;
  entityName: string | null;
  country: string;
  email: string;
  phone: string;
  passwordHash: string;
  acceptedRiskWarning: boolean;
  invitationId?: string;
};

export const emailTaken = () =>
  new ApiError(409, 'email_taken', 'An account with this email already exists.', {
    fields: { email: 'This email is already registered.' },
  });
export const phoneTaken = () =>
  new ApiError(409, 'phone_taken', 'An account with this phone number already exists.', {
    fields: { phone: 'This phone number is already registered.' },
  });
const registrationNotFound = () =>
  new ApiError(404, 'registration_not_found', 'This registration was not found. Please start again.');

export async function assertAvailable(email: string, phone: string) {
  const clash = await prisma.vUser.findMany({ where: { OR: [{ email }, { phone }] }, select: { email: true } });
  if (clash.some((u) => u.email === email)) throw emailTaken();
  if (clash.length) throw phoneTaken();
}

/** Ek number-er jonno parallel request line-e dhokano (sob server instance jure) */
const lockPhone = (tx: Tx, phone: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`vs:otp:${phone}`}))`;

/** Ghonta-y 5 SMS: limit shesh hole koto second pore abar para jabe (0 = ekhon-i) */
async function hourlyWaitSec(db: Tx | typeof prisma, phone: string, now: Date): Promise<number> {
  const sends = await db.vOtpSend.findMany({
    where: { phone, sentAt: { gt: addSeconds(now, -3600) } },
    orderBy: { sentAt: 'desc' },
    take: OTP_MAX_SENDS_PER_HOUR,
    select: { sentAt: true },
  });
  if (sends.length < OTP_MAX_SENDS_PER_HOUR) return 0;
  return Math.ceil((addSeconds(sends[sends.length - 1]!.sentAt, 3600).getTime() - now.getTime()) / 1000);
}

const phoneInfo = (r: Pick<VRegistration, 'phone' | 'codeSentAt' | 'codeExpiresAt'>) => ({
  masked: maskPhone(r.phone),
  codeLength: OTP_LENGTH,
  expiresAt: iso(r.codeExpiresAt),
  resendAvailableAt: iso(addSeconds(r.codeSentAt, OTP_RESEND_SEC)),
});

const codeFields = (registrationId: string, code: string, now: Date) => ({
  codeHash: hashOtp(registrationId, PURPOSE, code),
  codeSentAt: now,
  codeExpiresAt: addSeconds(now, OTP_TTL_SEC),
  attempts: 0,
});

export async function createRegistration(input: NewRegistration) {
  await assertAvailable(input.email, input.phone);
  const id = newId('reg');
  const code = generateOtp();
  const { acceptedRiskWarning, ...data } = input;

  const registration = await prisma.$transaction(async (tx) => {
    await lockPhone(tx, input.phone);
    const now = new Date();
    const wait = await hourlyWaitSec(tx, input.phone, now);
    if (wait > 0) throw rateLimited(wait, 'Too many codes were sent to this number. Please try again later.');
    // Ek invite-er ager adha-shesh registration batil
    if (input.invitationId) {
      await tx.vRegistration.deleteMany({ where: { invitationId: input.invitationId, completedAt: null } });
    }
    await tx.vOtpSend.create({ data: { phone: input.phone, sentAt: now } });
    return tx.vRegistration.create({
      data: {
        id,
        ...data,
        riskAcceptedAt: acceptedRiskWarning ? now : null,
        termsAcceptedAt: now,
        termsVersion: env.TERMS_VERSION,
        ...codeFields(id, code, now),
      },
    });
  });

  await sendCodeSms(registration.phone, code);
  return { registrationId: registration.id, phone: phoneInfo(registration) };
}

async function pendingRegistration(db: Tx | typeof prisma, id: string): Promise<VRegistration> {
  const r = await db.vRegistration.findUnique({ where: { id } });
  if (!r || r.completedAt || r.createdAt < addSeconds(new Date(), -REGISTRATION_TTL_SEC)) throw registrationNotFound();
  return r;
}

export async function resendCode(id: string) {
  const { phone } = await pendingRegistration(prisma, id);
  const code = generateOtp();

  const registration = await prisma.$transaction(async (tx) => {
    await lockPhone(tx, phone);
    const r = await pendingRegistration(tx, id);
    const now = new Date();
    const cooldown = Math.ceil((addSeconds(r.codeSentAt, OTP_RESEND_SEC).getTime() - now.getTime()) / 1000);
    if (cooldown > 0) {
      throw new ApiError(429, 'resend_too_soon', 'Please wait before asking for another code.', {
        retryAfterSeconds: cooldown,
      });
    }
    const wait = await hourlyWaitSec(tx, phone, now);
    if (wait > 0) throw rateLimited(wait, 'Too many codes were sent to this number. Please try again later.');
    await tx.vOtpSend.create({ data: { phone, sentAt: now } });
    // Notun hash boshale purono code ar kaj kore na
    return tx.vRegistration.update({ where: { id }, data: codeFields(id, code, now) });
  });

  await sendCodeSms(phone, code);
  return { phone: phoneInfo(registration) };
}

async function lockedError(r: VRegistration) {
  const now = new Date();
  const cooldown = Math.ceil((addSeconds(r.codeSentAt, OTP_RESEND_SEC).getTime() - now.getTime()) / 1000);
  const retryAfterSeconds = Math.max(0, cooldown, await hourlyWaitSec(prisma, r.phone, now));
  return new ApiError(423, 'otp_locked', 'Too many wrong codes. Please request a new one.', { retryAfterSeconds });
}

/** Code thik hole account toiri (phone verified). Return: notun user */
export async function verifyCode(id: string, code: string): Promise<VUser> {
  const r = await pendingRegistration(prisma, id);
  if (r.attempts >= OTP_MAX_ATTEMPTS) throw await lockedError(r);
  if (r.codeExpiresAt <= new Date()) {
    throw new ApiError(410, 'otp_expired', 'That code has expired. Please request a new one.');
  }

  // Compare korar age attempt "kine" nei: parallel request-eo 5 tar beshi try hoy na
  const claimed = await prisma.$queryRaw<{ attempts: number }[]>`
    UPDATE "vestora_registrations" SET "attempts" = "attempts" + 1
    WHERE "id" = ${id} AND "attempts" < ${OTP_MAX_ATTEMPTS} AND "codeHash" = ${r.codeHash} AND "completedAt" IS NULL
    RETURNING "attempts"`;
  const attempts = claimed[0]?.attempts;
  if (attempts === undefined) {
    const fresh = await pendingRegistration(prisma, id);
    if (fresh.attempts >= OTP_MAX_ATTEMPTS) throw await lockedError(fresh);
    throw new ApiError(400, 'otp_invalid', 'That code is no longer valid. Use the newest one.', {
      attemptsLeft: OTP_MAX_ATTEMPTS - fresh.attempts,
    });
  }

  if (!otpMatches(r.codeHash, id, PURPOSE, code)) {
    if (attempts >= OTP_MAX_ATTEMPTS) throw await lockedError(r);
    throw new ApiError(400, 'otp_invalid', 'That code is not right.', {
      attemptsLeft: OTP_MAX_ATTEMPTS - attempts,
      fields: { code: 'That code is not right.' },
    });
  }

  return activate(r);
}

async function activate(r: VRegistration): Promise<VUser> {
  try {
    return await prisma.$transaction(async (tx) => {
      const now = new Date();
      const done = await tx.vRegistration.updateMany({ where: { id: r.id, completedAt: null }, data: { completedAt: now } });
      if (done.count !== 1) throw registrationNotFound();

      let companyId: string | null = null;
      if (r.invitationId) {
        const used = await tx.vInvitation.updateMany({ where: { id: r.invitationId, usedAt: null }, data: { usedAt: now } });
        if (used.count !== 1) throw new ApiError(409, 'invite_used', 'This invitation has already been used.');
        const invite = await tx.vInvitation.findUniqueOrThrow({
          where: { id: r.invitationId },
          include: { application: { select: { companyId: true } } },
        });
        companyId = invite.application.companyId;
      }

      return tx.vUser.create({
        data: {
          id: newId('usr'),
          accountType: r.accountType,
          fullName: r.fullName,
          entityName: r.entityName,
          country: r.country,
          email: r.email,
          phone: r.phone,
          phoneVerifiedAt: now,
          passwordHash: r.passwordHash,
          companyId,
          riskAcceptedAt: r.riskAcceptedAt,
          termsAcceptedAt: r.termsAcceptedAt,
          termsVersion: r.termsVersion,
          lastLoginAt: now,
        },
      });
    });
  } catch (e) {
    if (e instanceof PrismaNs.PrismaClientKnownRequestError && e.code === 'P2002') {
      await assertAvailable(r.email, r.phone);
    }
    throw e;
  }
}
