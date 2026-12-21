/** Endpoint 1-8 */
import { Router } from 'express';
import { prisma } from '../../../lib/prisma';
import { logger } from '../../../lib/logger';
import { parse } from '../core/errors';
import { limit, noStore } from '../core/http';
import {
  clearSessionCookie,
  findSession,
  forgetSession,
  requireSession,
  sessionDraft,
  setSessionCookie,
} from '../core/session';
import { createRegistration, resendCode, verifyCode } from './registration';
import { forgotSchema, loginSchema, otpVerifySchema, registerSchema, resetSchema } from './schema';
import { checkCredentials, resetPassword, resetTokenFor, sendResetLink } from './service';
import { toUserResponse } from './user';

export const vAuthRouter = Router();
vAuthRouter.use(noStore);

// IP-bhittik brute force protection (account/phone-bhittik limit DB-te alada ache)
const registerLimit = limit('register', 10, 3600);
const verifyLimit = limit('otp-verify', 30, 600);
const resendLimit = limit('otp-resend', 20, 3600);
const loginLimit = limit('login', 20, 60);
const forgotIpLimit = limit('forgot-ip', 10, 3600);
const forgotEmailLimit = limit('forgot-email', 3, 3600, (req) =>
  String((req.body as { email?: unknown } | undefined)?.email ?? '').trim().toLowerCase().slice(0, 254),
);
const resetLimit = limit('reset', 20, 3600);

// 1. POST /auth/register
vAuthRouter.post('/register', registerLimit, async (req, res) => {
  const body = parse(registerSchema, req.body);
  res.status(201).json(
    await createRegistration({
      accountType: body.accountType,
      fullName: body.fullName,
      entityName: body.accountType === 'institutional' ? body.entityName! : null,
      country: body.country,
      email: body.email,
      phone: body.phone,
      password: body.password,
      acceptedRiskWarning: true,
    }),
  );
});

// 2. POST /auth/register/{registrationId}/otp/verify
vAuthRouter.post('/register/:registrationId/otp/verify', verifyLimit, async (req, res) => {
  const { code } = parse(otpVerifySchema, req.body);
  const draft = sessionDraft(req, false);
  const user = await verifyCode(String(req.params.registrationId), code, draft); // user + session ek tx-e
  setSessionCookie(res, draft);
  res.json(toUserResponse(user));
});

// 3. POST /auth/register/{registrationId}/otp/resend
vAuthRouter.post('/register/:registrationId/otp/resend', resendLimit, async (req, res) => {
  res.json(await resendCode(String(req.params.registrationId)));
});

// 4. POST /auth/login
vAuthRouter.post('/login', loginLimit, async (req, res) => {
  const body = parse(loginSchema, req.body);
  const draft = sessionDraft(req, body.remember);
  const user = await checkCredentials(body.email, body.password, draft);
  setSessionCookie(res, draft);
  res.json(toUserResponse(user));
});

// 5. POST /auth/logout
vAuthRouter.post('/logout', requireSession, async (req, res) => {
  await prisma.vSession.deleteMany({ where: { id: req.vs!.sessionId } });
  forgetSession(req);
  clearSessionCookie(res);
  res.status(204).end();
});

// 7. POST /auth/password/forgot  (email thakuk ba na thakuk, shobsomoy 202)
vAuthRouter.post('/password/forgot', forgotIpLimit, forgotEmailLimit, (req, res) => {
  const { email } = parse(forgotSchema, req.body);
  res.status(202).end();
  // Response-er por kaj: response time dekhe account ache kina bojha jay na
  void sendResetLink(email).catch((err) => logger.error({ err }, 'password reset email failed'));
});

// 8. POST /auth/password/reset
vAuthRouter.post('/password/reset', resetLimit, async (req, res) => {
  const body = parse(resetSchema, req.body);
  const [current, token] = await Promise.all([findSession(req), resetTokenFor(body.token)]);
  await resetPassword(token, body.password, current?.sessionId);
  res.status(204).end();
});

// 6. GET /me
export const vMeRouter = Router();
vMeRouter.get('/', noStore, requireSession, (req, res) => {
  res.json(toUserResponse(req.vs!.user));
});
