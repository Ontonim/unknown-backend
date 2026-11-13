import { randomInt } from 'node:crypto';
import type { Role, User } from '@prisma/client';
import { Prisma } from '@prisma/client';
import type { z } from 'zod';
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import { fakeVerify, hashPassword, verifyPassword } from '../../lib/password';
import { generateOtp, hashOtp, otpMatches, sendOtpSms } from '../../lib/otp';
import { hashToken, newRefreshToken, signAccessToken } from '../../lib/tokens';
import { invalidateAuthUser } from '../../middleware/auth';
import { AppError } from '../../middleware/errors';
import type { loginSchema, otpResendSchema, otpVerifySchema, registerSchema } from './schema';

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
});

const maskMobile = (m: string) => m.slice(0, 4) + '*'.repeat(Math.max(0, m.length - 7)) + m.slice(-3);

/* ------------------------------ session/tokens ------------------------------ */

async function createSession(user: User, ctx: Ctx) {
  const refresh = newRefreshToken();
  await prisma.refreshToken.create({
    data: {
      userId: user.id,
      tokenHash: refresh.hash,
      userAgent: ctx.userAgent?.slice(0, 300),
      ip: ctx.ip,
      expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 86_400_000),
    },
  });
  return {
    tokenType: 'Bearer' as const,
    accessToken: signAccessToken(user.id, user.role),
    expiresIn: env.ACCESS_TOKEN_TTL_SEC,
    refreshToken: refresh.token,
    user: toPublicUser(user),
  };
}

/* ---------------------------------- OTP ---------------------------------- */

async function issueOtp(user: Pick<User, 'id' | 'mobile'>) {
  const since = new Date(Date.now() - 3_600_000);
  const recent = await prisma.otpCode.findMany({
    where: { userId: user.id, purpose: 'REGISTER', createdAt: { gte: since } },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });
  if (recent.length >= OTP_MAX_PER_HOUR) {
    throw new AppError(429, 'OTP_LIMIT', 'Too many OTP requests. Try again later.');
  }
  const last = recent[0];
  if (last) {
    const wait = OTP_COOLDOWN_SEC - Math.floor((Date.now() - last.createdAt.getTime()) / 1000);
    if (wait > 0) throw new AppError(429, 'OTP_COOLDOWN', `Please wait ${wait}s before requesting another OTP`);
  }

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

  return {
    otpExpiresInSec: env.OTP_TTL_SEC,
    resendAfterSec: OTP_COOLDOWN_SEC,
    // SHUDHU development e: Scalar/Postman theke test korar subidhar jonno. Production e kokhono jabe na.
    ...(env.NODE_ENV === 'development' ? { devOtp: code } : {}),
  };
}

/* -------------------------------- register -------------------------------- */

/** 10 digit random public ID (sequential na, tai onno user-er ID guess kora jay na) */
async function freePublicId(tx: Prisma.TransactionClient): Promise<string> {
  for (let i = 0; i < 10; i++) {
    const id = String(randomInt(1_000_000_000, 10_000_000_000));
    if (!(await tx.user.findUnique({ where: { publicId: id }, select: { id: true } }))) return id;
  }
  throw new AppError(503, 'BUSY', 'Could not generate ID, please retry');
}

export async function register(input: z.infer<typeof registerSchema>) {
  const passwordHash = await hashPassword(input.password);

  const create = () =>
    prisma.$transaction(async (tx) => {
      const clashes = await tx.user.findMany({
        where: { OR: [{ username: input.username }, { mobile: input.mobile }] },
      });
      for (const c of clashes) {
        if (c.status !== 'PENDING_OTP') {
          throw new AppError(
            409,
            c.username === input.username ? 'USERNAME_TAKEN' : 'MOBILE_TAKEN',
            c.username === input.username ? 'Username already taken' : 'Mobile number already registered',
          );
        }
      }
      // OTP verify na kora (porittakto) registration gulo muche notun-ta banai
      if (clashes.length) await tx.user.deleteMany({ where: { id: { in: clashes.map((c) => c.id) } } });

      return tx.user.create({
        data: {
          publicId: await freePublicId(tx),
          username: input.username,
          mobile: input.mobile,
          passwordHash,
          role: input.role,
          status: 'PENDING_OTP',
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
  const invalid = new AppError(400, 'INVALID_OTP', 'Invalid or expired OTP');
  const user = await prisma.user.findUnique({ where: { mobile: input.mobile } });
  if (!user) throw invalid;
  if (user.status === 'SUSPENDED') throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your account is suspended');
  if (user.status === 'ACTIVE') throw new AppError(409, 'ALREADY_VERIFIED', 'Mobile already verified. Please login.');

  const otp = await prisma.otpCode.findFirst({
    where: { userId: user.id, purpose: 'REGISTER', consumedAt: null },
    orderBy: { createdAt: 'desc' },
  });
  if (!otp || otp.expiresAt < new Date()) throw invalid;
  if (otp.attempts >= OTP_MAX_ATTEMPTS) {
    throw new AppError(429, 'OTP_ATTEMPTS', 'Too many wrong attempts. Request a new OTP.');
  }

  if (!otpMatches(otp.codeHash, user.id, 'REGISTER', input.code)) {
    const left = OTP_MAX_ATTEMPTS - (otp.attempts + 1);
    await prisma.otpCode.update({ where: { id: otp.id }, data: { attempts: { increment: 1 } } });
    throw new AppError(400, 'INVALID_OTP', `Invalid OTP. ${left} attempt(s) left.`);
  }

  // Atomic: ek OTP ekbar-i use hobe (parallel request e-o)
  const verified = await prisma.$transaction(async (tx) => {
    const used = await tx.otpCode.updateMany({ where: { id: otp.id, consumedAt: null }, data: { consumedAt: new Date() } });
    if (used.count !== 1) throw invalid;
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
  // Account ache kina ta bole dei na (enumeration thamate), shobar jonno ek-i response
  if (!user || user.status !== 'PENDING_OTP') {
    return { message: 'If the number is waiting for verification, a new OTP has been sent.' };
  }
  const otp = await issueOtp(user);
  return { message: 'If the number is waiting for verification, a new OTP has been sent.', ...otp };
}

/* ---------------------------------- login ---------------------------------- */

export async function login(input: z.infer<typeof loginSchema>, ctx: Ctx) {
  const bad = new AppError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
  const user = await prisma.user.findUnique({ where: { username: input.username } });

  if (!user) {
    await fakeVerify(input.password); // timing same rakhte
    throw bad;
  }
  const ok = await verifyPassword(input.password, user.passwordHash);
  if (!ok) throw bad;
  // Portal-er role na mille ("admin panel e user login") same error, jate keu bujhte na pare
  if (input.role && input.role !== user.role) throw bad;

  if (user.status === 'SUSPENDED') throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your account is suspended');
  if (user.status === 'PENDING_OTP') {
    throw new AppError(403, 'OTP_REQUIRED', 'Please verify your mobile number first');
  }

  const updated = await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  return createSession(updated, ctx);
}

/* ------------------------------ refresh / logout ------------------------------ */

export async function refresh(token: string, ctx: Ctx) {
  const invalid = new AppError(401, 'REFRESH_INVALID', 'Invalid or expired refresh token');
  const row = await prisma.refreshToken.findUnique({ where: { tokenHash: hashToken(token) }, include: { user: true } });
  if (!row) throw invalid;

  // Token reuse detection: ager-i use kora token abar ashle dhore nite hobe chori hoyeche -> sob session bondho
  if (row.revokedAt) {
    await prisma.refreshToken.updateMany({ where: { userId: row.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    throw new AppError(401, 'REFRESH_REUSED', 'Session expired. Please login again.');
  }
  if (row.expiresAt < new Date() || row.user.status !== 'ACTIVE') throw invalid;

  // Rotate: purono bonti, notun deya. Atomic jate parallel e duto notun token na hoy
  const revoked = await prisma.refreshToken.updateMany({
    where: { id: row.id, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (revoked.count !== 1) throw invalid;
  return createSession(row.user, ctx);
}

export async function logout(token: string) {
  await prisma.refreshToken.updateMany({
    where: { tokenHash: hashToken(token), revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

/** Admin suspend/role change-er por: sob session bondho + auth cache clear */
export async function revokeAllSessions(userId: string) {
  await prisma.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
  await invalidateAuthUser(userId);
}

export type { Role };
