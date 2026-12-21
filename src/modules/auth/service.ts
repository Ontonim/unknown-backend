import { randomInt, randomUUID } from 'node:crypto';
import { audit } from '../../lib/audit';
import type { Role, User } from '@prisma/client';
import { Prisma } from '@prisma/client';
import type { z } from 'zod';
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import { fakeVerify, hashPassword, verifyPassword } from '../../lib/password';
import { generateOtp, hashOtp, otpMatches, sendOtpSms } from '../../lib/otp';
import { hashToken, newRefreshToken, signAccessToken } from '../../lib/tokens';
import { invalidateAuthUser } from '../../middleware/auth';
import { notify } from '../notifications/service';
import { sendSecurityEmail } from '../notifications/email';
import { redeemCode, sendSecurityCode } from './codes';
import { deviceName, endSessions, forgetSession, UNKNOWN_DEVICE } from './sessions';
import { ACT_AS_PREFIX } from './actAs';
import { AppError, rateLimitedError } from '../../middleware/errors';
import type { availabilitySchema, loginSchema,loginTwoFactorSchema, otpResendSchema, otpVerifySchema, registerSchema, resetPasswordSchema } from './schema';
import { referrerForSignup } from '../teams/commission';

const OTP_MAX_ATTEMPTS = 5;
const OTP_COOLDOWN_SEC = 60;
const OTP_MAX_PER_HOUR = 5;

type Ctx = { ip?: string; userAgent?: string };

export const toPublicUser = (u: User) => ({
  id: u.id,
  publicId: u.publicId,
  username: u.username,
  mobile: u.mobile,
  role: u.role,
  status: u.status,
  createdAt: u.createdAt,
  kycStatus: u.kycStatus,
  twoFactorEnabled: u.twoFactorEnabled,
  accountStatus: u.accountStatus,
  platformNotice: null as string | null, // GET /me bhore (A110, A80)
  actingAs: null as { adminName: string; endsAt: string } | null,
});

const maskMobile = (m: string) => m.slice(0, 4) + '*'.repeat(Math.max(0, m.length - 7)) + m.slice(-3);

/* ------------------------------ session/tokens ------------------------------ */

/** Notun refresh token (notun sign-in ba rotation); `sessionId` ek sign-in-er jonno ek-i */
async function createSession(user: User, ctx: Ctx, sessionId: string = randomUUID(), db: Prisma.TransactionClient = prisma) {
  const refresh = newRefreshToken();
  await db.refreshToken.create({
    data: {
      userId: user.id,
      sessionId,
      tokenHash: refresh.hash,
      userAgent: ctx.userAgent?.slice(0, 300),
      ip: ctx.ip,
      expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 86_400_000),
    },
  });
  return {
    tokenType: 'Bearer' as const,
    accessToken: signAccessToken(user.id, user.role, sessionId),
    expiresIn: env.ACCESS_TOKEN_TTL_SEC,
    refreshToken: refresh.token,
    user: toPublicUser(user),
  };
}

/** Ei koy din-e bebohrito device "chena": purono shob token scan kore na (token barte thake, O(T) → O(T_recent)) */
const KNOWN_DEVICE_DAYS = 90;

/** Password (ar lagle code) mile gele: session, ar age na dekha device hole `new_device` notification */
async function signIn(user: User, ctx: Ctx) {
  const since = new Date(Date.now() - KNOWN_DEVICE_DAYS * 86_400_000);
  // Duto alada, tai ek shathe (−1 RTT)
  const [known, updated] = await Promise.all([
    prisma.refreshToken.groupBy({ by: ['userAgent'], where: { userId: user.id, lastActiveAt: { gte: since }, NOT: { sessionId: { startsWith: ACT_AS_PREFIX } } } }),
    prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } }),
  ]);
  const name = deviceName(ctx.userAgent);
  const session = await createSession(updated, ctx);
  if (user.role === 'USER' && known.length && name !== UNKNOWN_DEVICE && !known.some((k) => deviceName(k.userAgent) === name)) {
    await notify(prisma, {
      userId: user.id,
      type: 'new_device',
      title: 'New sign-in to your account',
      body: `${name} signed in. If this wasn't you, change your password.`,
      link: { kind: 'security' },
    });
  }
  return session;
}

/* ---------------------------------- OTP ---------------------------------- */

async function issueOtp(user: Pick<User, 'id' | 'mobile'>) {
  const since = new Date(Date.now() - 3_600_000);
  const recent = await prisma.otpCode.findMany({
    where: { userId: user.id, purpose: 'REGISTER', createdAt: { gte: since } },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });
  // 5-tomo notun code-ta ek ghonta par hole abar jayga hoy
  const oldestCounted = recent[OTP_MAX_PER_HOUR - 1];
  if (oldestCounted) {
    const wait = (oldestCounted.createdAt.getTime() + 3_600_000 - Date.now()) / 1000;
    throw rateLimitedError(wait, 'Too many codes asked for. Try again later.');
  }
  const wait = cooldownLeftSec(recent[0]?.createdAt);
  if (wait > 0) throw rateLimitedError(wait, `Wait ${wait} seconds before asking for another code.`);

  const code = generateOtp();
  await prisma.$transaction([
    prisma.otpCode.updateMany({
      where: { userId: user.id, purpose: 'REGISTER', consumedAt: null },
      data: { consumedAt: new Date() }, // purono OTP bonti
    }),
    prisma.otpCode.create({
      data: {
        userId: user.id,
        purpose: 'REGISTER',
        codeHash: hashOtp(user.id, 'REGISTER', code),
        expiresAt: new Date(Date.now() + env.OTP_TTL_SEC * 1000),
      },
    }),
  ]);
  await sendOtpSms(user.mobile, code);

  // devOtp SHUDHU development-e (Scalar/Postman theke test). Onno shob jaygay null.
  return otpTimings(env.NODE_ENV === 'development' ? code : null);
}

const otpTimings = (devOtp: string | null) => ({ otpExpiresInSec: env.OTP_TTL_SEC, resendAfterSec: OTP_COOLDOWN_SEC, devOtp });

const cooldownLeftSec = (sentAt?: Date) =>
  sentAt ? Math.max(0, OTP_COOLDOWN_SEC - Math.floor((Date.now() - sentAt.getTime()) / 1000)) : 0;

/* -------------------------------- register -------------------------------- */

/** 10 digit random public ID (sequential na, tai onno user-er ID guess kora jay na) */
async function freePublicId(tx: Prisma.TransactionClient): Promise<string> {
  for (let i = 0; i < 10; i++) {
    const id = String(randomInt(1_000_000_000, 10_000_000_000));
    if (!(await tx.user.findUnique({ where: { publicId: id }, select: { id: true } }))) return id;
  }
  throw new AppError(503, 'BUSY', 'Could not generate ID, please retry');
}

/** `register`-er sathe ek-i niyom: OTP verify na kora (PENDING_OTP) account naam/number atkay na */
export async function availability(input: z.infer<typeof availabilitySchema>) {
  const where = 'username' in input ? { username: input.username } : { mobile: input.mobile };
  const found = await prisma.user.findUnique({ where, select: { status: true } });
  const available = !found || found.status === 'PENDING_OTP';
  const message = available ? null : 'username' in input ? 'That username is taken.' : 'That mobile number already has an account.';
  return { available, message };
}

const taken = (username: string, input: { username: string }) =>
  username === input.username
    ? new AppError(409, 'USERNAME_TAKEN', 'That username is taken. Try another one.')
    : new AppError(409, 'MOBILE_TAKEN', 'That mobile number already has an account. Sign in instead.');

export async function register(input: z.infer<typeof registerSchema>) {
  // Naam/number neya thakle scrypt-er age-i 409 (CPU noshto hoy na). Transaction-er bhitore abar check: ek shathe duita signup
  const clash = await prisma.user.findFirst({
    where: { OR: [{ username: input.username }, { mobile: input.mobile }], status: { not: 'PENDING_OTP' } },
    select: { username: true },
  });
  if (clash) throw taken(clash.username, input);
  const passwordHash = await hashPassword(input.password);

  const create = () =>
    prisma.$transaction(async (tx) => {
      const clashes = await tx.user.findMany({
        where: { OR: [{ username: input.username }, { mobile: input.mobile }] },
      });
      for (const c of clashes) {
        if (c.status !== 'PENDING_OTP') throw taken(c.username, input);
      }
      // OTP verify na kora (porittakto) registration gulo muche notun-ta banai
      if (clashes.length) await tx.user.deleteMany({ where: { id: { in: clashes.map((c) => c.id) } } });

      // Team commission (0025): referral link diye asha investor-er "je anlo", ekbar-i lekha
      const referredById = input.role === 'USER' ? await referrerForSignup(tx, input.referralCode, input.username) : null;
      return tx.user.create({
        data: {
          publicId: await freePublicId(tx),
          username: input.username,
          mobile: input.mobile,
          passwordHash,
          role: input.role,
          status: 'PENDING_OTP',
          ...(referredById ? { referredById, referredAt: new Date() } : {}),
        },
      });
    });

  let user: User;
  try {
    user = await create();
  } catch (e) {
    // Duita ek shathe ek-i publicId pele (khub-i birol), ekbar retry
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' && String(e.meta?.target).includes('publicId')) {
      user = await create();
    } else throw e;
  }

  const otp = await issueOtp(user);
  return {
    publicId: user.publicId,
    username: user.username,
    role: user.role,
    mobile: maskMobile(user.mobile),
    ...otp,
  };
}

export async function verifyOtp(input: z.infer<typeof otpVerifySchema>, ctx: Ctx) {
  const expired = new AppError(422, 'OTP_EXPIRED', 'That code has expired. Ask for a new one.');
  const user = await prisma.user.findUnique({ where: { mobile: input.mobile } });
  if (user?.status === 'SUSPENDED') throw new AppError(403, 'ACCOUNT_SUSPENDED', 'This account is suspended. Please contact support.');
  if (!user || user.status !== 'PENDING_OTP') {
    throw new AppError(404, 'REGISTRATION_NOT_FOUND', 'This sign-up has expired. Start again from the registration form.');
  }

  const otp = await prisma.otpCode.findFirst({
    where: { userId: user.id, purpose: 'REGISTER', consumedAt: null },
    orderBy: { createdAt: 'desc' },
  });
  if (!otp || otp.expiresAt < new Date()) throw expired;

  // Compare korar AGE attempt gona hoy (atomic), tai ek shathe onek request diye 5-er beshi guess kora jay na
  const counted = await prisma.otpCode.updateMany({
    where: { id: otp.id, consumedAt: null, attempts: { lt: OTP_MAX_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (counted.count !== 1) {
    const fresh = await prisma.otpCode.findUnique({ where: { id: otp.id }, select: { consumedAt: true } });
    if (!fresh || fresh.consumedAt) throw expired;
    throw rateLimitedError(cooldownLeftSec(otp.createdAt), 'Too many wrong codes. Ask for a new one.');
  }

  if (!otpMatches(otp.codeHash, user.id, 'REGISTER', input.code)) {
    const { attempts } = await prisma.otpCode.findUniqueOrThrow({ where: { id: otp.id }, select: { attempts: true } });
    const attemptsLeft = Math.max(0, OTP_MAX_ATTEMPTS - attempts);
    throw new AppError(422, 'INVALID_OTP', "That code isn't right. Check the text message and try again.", { attemptsLeft });
  }

  // Atomic: ek OTP ekbar-i use hobe (parallel request e-o)
  const verified = await prisma.$transaction(async (tx) => {
    const used = await tx.otpCode.updateMany({ where: { id: otp.id, consumedAt: null }, data: { consumedAt: new Date() } });
    if (used.count !== 1) throw expired;
    return tx.user.update({
      where: { id: user.id },
      data: { status: 'ACTIVE', mobileVerifiedAt: new Date(), lastLoginAt: new Date() },
    });
  });

  // OTP verify hole auto-login (user website-e dhukbe)
  return createSession(verified, ctx);
}

export async function resendOtp(input: z.infer<typeof otpResendSchema>) {
  const user = await prisma.user.findUnique({ where: { mobile: input.mobile } });
  // Account ache kina ta bole dei na (enumeration thamate), shobar jonno ek-i shape-er response
  const message = 'If the number is waiting for verification, a new code has been sent.';
  if (!user || user.status !== 'PENDING_OTP') return { message, ...otpTimings(null) };
  return { message, ...(await issueOtp(user)) };
}

/* ---------------------------------- login ---------------------------------- */

/**
 * Login-er account: mobile number-er moto dekhale age mobile diye khuji, na pele username diye
 * (keu number-er moto username nite pare). Duto query-i unique index-e, tai druto.
 */
async function findLoginUser(input: { username: string; mobile: string | null }) {
  if (input.mobile) {
    const byMobile = await prisma.user.findUnique({ where: { mobile: input.mobile } });
    if (byMobile) return byMobile;
  }
  return prisma.user.findUnique({ where: { username: input.username } });
}

export async function login(input: z.infer<typeof loginSchema>, ctx: Ctx) {
  const bad = new AppError(401, 'INVALID_CREDENTIALS', "Those sign-in details don't match.");
  const user = await findLoginUser(input);

  if (!user) {
    await fakeVerify(input.password); // timing same rakhte
    throw bad;
  }
  const ok = await verifyPassword(input.password, user.passwordHash);
  if (!ok) throw bad;
  // Portal-er role na mille ("admin panel e user login") same error, jate keu bujhte na pare
  if (input.role && input.role !== user.role) throw bad;

  if (user.status === 'SUSPENDED') throw new AppError(403, 'ACCOUNT_SUSPENDED', 'This account is suspended. Please contact support.');
  if (user.status === 'PENDING_OTP') {
    throw new AppError(403, 'OTP_REQUIRED', 'Confirm your phone number first.');
  }
  if (user.accountStatus === 'closed') throw new AppError(403, 'account_closed', 'This account is closed. Contact us.');

  // 59: two-step sign-in chalu thakle token na diye code pathai
  if (user.twoFactorEnabled) {
    const challengeId = await sendSecurityCode(user, 'login');
    return { twoFactor: { challengeId, phoneHint: phoneHint(user.mobile) } };
  }
  return signIn(user, ctx);
}

/** Doc 08: shudhu prothom 4 ar shesh 2 digit */
const phoneHint = (mobile: string) => `${mobile.slice(0, 4)} •••• ••${mobile.slice(-2)}`;

export async function loginTwoFactor(input: z.infer<typeof loginTwoFactorSchema>, ctx: Ctx) {
  const tooLate = () => new AppError(410, 'challenge_expired', 'That took too long. Go back and sign in again to get a new code.');
  const challenge = await redeemCode(input.challengeId, input.code, ['login'], { gone: tooLate, expired: tooLate });
  const user = await prisma.user.findUniqueOrThrow({ where: { id: challenge.userId } });
  if (user.status === 'SUSPENDED') throw new AppError(403, 'ACCOUNT_SUSPENDED', 'This account is suspended. Please contact support.');
  if (user.status !== 'ACTIVE') throw tooLate();
  return signIn(user, ctx);
}

/* ------------------------------ password reset ------------------------------ */

/** Staff account SMS diye reset hoy na */
const canReset = (u: User | null): u is User => !!u && u.status === 'ACTIVE' && (u.role === 'USER' || u.role === 'COMPANY');

/** 7. Account na thakleo chupchap shesh (ke ache ta bola hoy na) */
export async function forgotPassword(mobile: string) {
  const user = await prisma.user.findUnique({ where: { mobile } });
  if (!canReset(user)) return;
  try {
    await sendSecurityCode(user, 'password_reset');
  } catch (e) {
    if (!(e instanceof AppError && e.status === 429)) throw e; // limit-er kothao baire bola hoy na
  }
}

/** 8. Code thik hole notun password; shob device sign out */
export async function resetPassword(input: z.infer<typeof resetPasswordSchema>, ip?: string) {
  const expired = () => new AppError(422, 'otp_expired', 'That code has expired. Ask for a new one.');
  const user = await prisma.user.findUnique({ where: { mobile: input.mobile } });
  if (!canReset(user)) throw expired();
  const latest = await prisma.securityCode.findFirst({
    where: { userId: user.id, purpose: 'password_reset' },
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  });
  if (!latest) throw expired();
  await redeemCode(latest.id, input.code, ['password_reset'], { gone: expired, expired }, user.id);
  const passwordHash = await hashPassword(input.password);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
    await tx.securityCode.updateMany({ where: { userId: user.id, usedAt: null, voidedAt: null }, data: { voidedAt: new Date() } });
    await audit(tx, { actorId: user.id, action: 'security.password_reset', entity: 'User', entityId: user.id, ip });
  });
  await endSessions(user.id);
  await sendSecurityEmail(user.id, 'Your password was changed', "If this wasn't you, contact us now.");
}

/* ------------------------------ refresh / logout ------------------------------ */

export const refreshInvalid = () => new AppError(401, 'REFRESH_INVALID', 'Your session has ended. Please sign in again.');

export async function refresh(token: string, ctx: Ctx) {
  const invalid = refreshInvalid();
  const row = await prisma.refreshToken.findUnique({ where: { tokenHash: hashToken(token) }, include: { user: true } });
  if (!row || row.sessionId.startsWith(ACT_AS_PREFIX)) throw invalid; // act-as session refresh hoy na

  // Token reuse detection: ager-i use kora (rotate howa) token abar ashle dhore nite hobe chori hoyeche -> sob session bondho
  if (row.rotatedAt) {
    await endSessions(row.userId);
    throw new AppError(401, 'REFRESH_REUSED', 'Your session has ended. Please sign in again.');
  }
  // Sign out kora, password bodole ba device list theke bondho kora token: shudhu oi device-i baire
  if (row.revokedAt) throw invalid;
  if (row.expiresAt < new Date() || row.user.status !== 'ACTIVE') throw invalid;

  // Website server nijer user agent pathale device-er naam hariye na jay
  const userAgent = deviceName(ctx.userAgent) === UNKNOWN_DEVICE ? (row.userAgent ?? ctx.userAgent) : ctx.userAgent;
  // Rotate: purono bonti ar notun toiri EK transaction-e (majhkhane session "nai" dekhay na, parallel-e duto token hoy na)
  return prisma.$transaction(async (tx) => {
    const now = new Date();
    const revoked = await tx.refreshToken.updateMany({ where: { id: row.id, revokedAt: null }, data: { revokedAt: now, rotatedAt: now } });
    if (revoked.count !== 1) throw invalid;
    return createSession(row.user, { ...ctx, userAgent }, row.sessionId, tx);
  });
}

export async function logout(token: string) {
  const row = await prisma.refreshToken.findUnique({ where: { tokenHash: hashToken(token) }, select: { userId: true, sessionId: true } });
  if (!row) return;
  await endSessions(row.userId, { sessionId: row.sessionId });
  await forgetSession(row.sessionId);
}

/** Admin suspend/role change-er por: sob session bondho + auth cache clear */
export async function revokeAllSessions(userId: string) {
  await endSessions(userId);
  await invalidateAuthUser(userId);
}

export type { Role };
