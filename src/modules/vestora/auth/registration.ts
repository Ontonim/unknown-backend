/**
 * Pending registration + code (SMS ar email duto-tei). Investor register ar company invite accept, duto-i eta use kore.
 * Security: code 10 minute, proti code-e 5 attempt, proti phone-e ghonta-y 5 SMS,
 * DB-te shudhu code-er hash, response-e code kokhono na.
 */
import { randomUUID } from 'node:crypto';
import type { Prisma, VAccountType, VRegistration, VUser } from '@prisma/client';
import { Prisma as PrismaNs } from '@prisma/client';
import { env } from '../../../config/env';
import { prisma } from '../../../lib/prisma';
import { generateOtp, hashOtp, otpMatches } from '../../../lib/otp';
import { logger } from '../../../lib/logger';
import { hashPassword } from '../../../lib/password';
import {
  OTP_LENGTH,
  OTP_MAX_ATTEMPTS,
  OTP_MAX_SENDS_PER_HOUR,
  OTP_RESEND_SEC,
  OTP_TTL_SEC,
  REGISTRATION_TTL_SEC,
} from '../config';
import { ApiError, rateLimited } from '../core/errors';
import { addSeconds, iso, newId, sqlUtc } from '../core/format';
import { sendCodeEmail, sendCodeSms } from '../core/notify';
import { saveSession, type SessionDraft } from '../core/session';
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
  password: string; // plain: hash ekhanei, email/phone check-er shathe parallel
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
const tooManySends = (wait: number) =>
  rateLimited(wait, 'Too many codes were sent to this number. Please try again later.');

async function assertAvailable(email: string, phone: string) {
  const clash = await prisma.vUser.findMany({ where: { OR: [{ email }, { phone }] }, select: { email: true } });
  if (clash.some((u) => u.email === email)) throw emailTaken();
  if (clash.length) throw phoneTaken();
}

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

/**
 * Ghonta-r limit-er bhitore thakle SMS send likhe rakhe; limit shesh hole 429 (wait shudhu tokhon gona hoy).
 * Count + insert ek statement = 1 RTT. Phone lock-er POR call koro: alada statement bole snapshot lock-er porer,
 * tai parallel request-er commit kora send-o gona hoy. Big O: (phone, sentAt) index, O(log N + k), k ≤ 5.
 */
async function recordSend(tx: Tx, phone: string, now: Date) {
  const inserted = await tx.$executeRaw`
    INSERT INTO "vestora_otp_sends" ("id", "phone", "sentAt")
    SELECT ${randomUUID()}, ${phone}, ${sqlUtc(now)}
    WHERE (SELECT count(*) FROM "vestora_otp_sends"
           WHERE "phone" = ${phone} AND "sentAt" > ${sqlUtc(addSeconds(now, -3600))}) < ${OTP_MAX_SENDS_PER_HOUR}`;
  if (inserted !== 1) throw tooManySends(Math.max(1, await hourlyWaitSec(tx, phone, now)));
}

const phoneInfo = (r: Pick<VRegistration, 'phone' | 'codeSentAt' | 'codeExpiresAt'>) => ({
  masked: maskPhone(r.phone),
  codeLength: OTP_LENGTH,
  expiresAt: iso(r.codeExpiresAt),
  resendAvailableAt: iso(addSeconds(r.codeSentAt, OTP_RESEND_SEC)),
});
const PHONE_INFO = { id: true, phone: true, email: true, codeSentAt: true, codeExpiresAt: true } as const;

/**
 * Code SMS ar email duto-tei, ek-shathe. Ekta fail korleo onnota jay (SMS provider na thakleo email kaj kore).
 * Duto-i fail korle error, karon user code pabe na.
 */
async function deliverCode(phone: string, email: string, code: string): Promise<void> {
  const [sms, mail] = await Promise.allSettled([
    sendCodeSms(phone, code),
    sendCodeEmail(email, code, OTP_TTL_SEC / 60),
  ]);
  if (sms.status === 'rejected') logger.error({ err: sms.reason }, 'registration code SMS failed');
  if (mail.status === 'rejected') logger.error({ err: mail.reason }, 'registration code email failed');
  if (sms.status === 'rejected' && mail.status === 'rejected') {
    throw new Error('Registration code could not be sent by SMS or email');
  }
}

const codeFields = (registrationId: string, code: string, now: Date) => ({
  codeHash: hashOtp(registrationId, PURPOSE, code),
  codeSentAt: now,
  codeExpiresAt: addSeconds(now, OTP_TTL_SEC),
  attempts: 0,
});

export async function createRegistration(input: NewRegistration) {
  const { acceptedRiskWarning, password, ...data } = input;
  // Check (1 RTT) ar scrypt (CPU) ek-shathe: valid request-e jeta choto shetar time bache
  const [, passwordHash] = await Promise.all([assertAvailable(input.email, input.phone), hashPassword(password)]);
  const id = newId('reg');
  const code = generateOtp();
  const now = new Date();
  const { codeHash, codeExpiresAt } = codeFields(id, code, now);

  // Lock + SMS limit + send + registration ek DB function-e (migration 0031): 1 RTT
  const [started] = await prisma.$queryRaw<{ wait: number }[]>`
    SELECT "vestora_registration_start"(
      ${id}::text, ${data.accountType}::text, ${data.fullName}::text, ${data.entityName}::text, ${data.country}::text,
      ${data.email}::text, ${data.phone}::text, ${passwordHash}::text, ${acceptedRiskWarning}::boolean,
      ${env.TERMS_VERSION}::text, ${data.invitationId ?? null}::text, ${codeHash}::text, ${randomUUID()}::text,
      ${sqlUtc(now)}, ${sqlUtc(codeExpiresAt)}, ${OTP_MAX_SENDS_PER_HOUR}::int
    ) AS "wait"`;
  if (!started) throw new Error('vestora_registration_start returned no row');
  if (started.wait > 0) throw tooManySends(started.wait);

  await deliverCode(data.phone, data.email, code);
  return { registrationId: id, phone: phoneInfo({ phone: data.phone, codeSentAt: now, codeExpiresAt }) };
}

async function pendingRegistration(db: Tx | typeof prisma, id: string): Promise<VRegistration> {
  const r = await db.vRegistration.findUnique({ where: { id } });
  if (!r || r.completedAt || r.createdAt < addSeconds(new Date(), -REGISTRATION_TTL_SEC)) throw registrationNotFound();
  return r;
}

export async function resendCode(id: string) {
  const code = generateOtp();

  const registration = await prisma.$transaction(async (tx) => {
    // Lock key = 'vs:otp:' + phone (lockPhone-er ek-i text): phone janar jonno alada read lage na
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtext('vs:otp:' || "phone")) FROM "vestora_registrations" WHERE "id" = ${id}`;
    const r = await pendingRegistration(tx, id); // lock-er porer fresh row; na thakle 404
    const now = new Date();
    const cooldown = Math.ceil((addSeconds(r.codeSentAt, OTP_RESEND_SEC).getTime() - now.getTime()) / 1000);
    if (cooldown > 0) {
      throw new ApiError(429, 'resend_too_soon', 'Please wait before asking for another code.', {
        retryAfterSeconds: cooldown,
      });
    }
    await recordSend(tx, r.phone, now);
    // Notun hash boshale purono code ar kaj kore na
    return tx.vRegistration.update({ where: { id }, data: codeFields(id, code, now), select: PHONE_INFO });
  });

  await deliverCode(registration.phone, registration.email, code);
  return { phone: phoneInfo(registration) };
}

async function lockedError(r: Pick<VRegistration, 'phone' | 'codeSentAt'>) {
  const now = new Date();
  const cooldown = Math.ceil((addSeconds(r.codeSentAt, OTP_RESEND_SEC).getTime() - now.getTime()) / 1000);
  const retryAfterSeconds = Math.max(0, cooldown, await hourlyWaitSec(prisma, r.phone, now));
  return new ApiError(423, 'otp_locked', 'Too many wrong codes. Please request a new one.', { retryAfterSeconds });
}

/** Claim hoy ni: keno (shudhu error path-e 1 RTT). Ager order: not found → locked → expired */
async function claimFailure(id: string): Promise<ApiError> {
  const r = await pendingRegistration(prisma, id);
  if (r.attempts >= OTP_MAX_ATTEMPTS) return lockedError(r);
  return new ApiError(410, 'otp_expired', 'That code has expired. Please request a new one.');
}

/** Claim-er shomoy-er row: activate-e ja lage shudhu ta (RETURNING-er column list-er shathe hubohu mil) */
type ClaimedRegistration = Pick<
  VRegistration,
  | 'id'
  | 'accountType'
  | 'fullName'
  | 'entityName'
  | 'country'
  | 'email'
  | 'phone'
  | 'passwordHash'
  | 'riskAcceptedAt'
  | 'termsAcceptedAt'
  | 'termsVersion'
  | 'invitationId'
  | 'codeHash'
  | 'codeSentAt'
  | 'attempts'
>;

/**
 * Code thik hole account + session ek transaction-e (phone verified). Return: notun user.
 * Compare-er AGE attempt "kine" nei, shob shorto WHERE-e: parallel request-eo 5 tar beshi try hoy na,
 * ar row-ta claim-er muhurter (resend-er shathe race nai). Bhul code = 1 RTT.
 */
export async function verifyCode(id: string, code: string, draft: SessionDraft): Promise<VUser> {
  const now = new Date();
  const [r] = await prisma.$queryRaw<ClaimedRegistration[]>`
    UPDATE "vestora_registrations" SET "attempts" = "attempts" + 1
    WHERE "id" = ${id} AND "completedAt" IS NULL AND "attempts" < ${OTP_MAX_ATTEMPTS}
      AND "codeExpiresAt" > ${sqlUtc(now)}
      AND "createdAt" > ${sqlUtc(addSeconds(now, -REGISTRATION_TTL_SEC))}
    RETURNING "id", "accountType", "fullName", "entityName", "country", "email", "phone", "passwordHash",
      "riskAcceptedAt", "termsAcceptedAt", "termsVersion", "invitationId", "codeHash", "codeSentAt", "attempts"`;
  if (!r) throw await claimFailure(id);

  if (!otpMatches(r.codeHash, id, PURPOSE, code)) {
    if (r.attempts >= OTP_MAX_ATTEMPTS) throw await lockedError(r);
    throw new ApiError(400, 'otp_invalid', 'That code is not right.', {
      attemptsLeft: OTP_MAX_ATTEMPTS - r.attempts,
      fields: { code: 'That code is not right.' },
    });
  }

  return activate(r, draft);
}

/** Invite "used" kora + tar application-er company id: update ar read ek statement (1 RTT) */
async function useInvitation(tx: Tx, invitationId: string, now: Date): Promise<string | null> {
  const [used] = await tx.$queryRaw<{ companyId: string | null }[]>`
    UPDATE "vestora_invitations" AS i SET "usedAt" = ${sqlUtc(now)}
    FROM "vestora_company_applications" AS a
    WHERE i."id" = ${invitationId} AND i."usedAt" IS NULL AND a."id" = i."applicationId"
    RETURNING a."companyId"`;
  if (!used) throw new ApiError(409, 'invite_used', 'This invitation has already been used.');
  return used.companyId;
}

async function activate(r: ClaimedRegistration, draft: SessionDraft): Promise<VUser> {
  try {
    // BEGIN, registration complete, (invite), user, session, COMMIT: user ar session ek-shathe commit
    return await prisma.$transaction(async (tx) => {
      const now = new Date();
      const done = await tx.vRegistration.updateMany({ where: { id: r.id, completedAt: null }, data: { completedAt: now } });
      if (done.count !== 1) throw registrationNotFound();

      const companyId = r.invitationId ? await useInvitation(tx, r.invitationId, now) : null;

      const user = await tx.vUser.create({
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
      await saveSession(tx, draft, user.id);
      return user;
    });
  } catch (e) {
    if (e instanceof PrismaNs.PrismaClientKnownRequestError && e.code === 'P2002') {
      await assertAvailable(r.email, r.phone);
    }
    throw e;
  }
}
