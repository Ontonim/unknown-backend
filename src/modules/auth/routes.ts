import { Router } from 'express';
import type { Request } from 'express';
import { hashToken } from '../../lib/tokens';
import { makeLimiter } from '../../middleware/rateLimit';
import * as schema from './schema';
import { normalizeMobile } from './schema';
import * as svc from './service';

export const authRouter = Router();

// Token ar code-er answer kono cache-e thakbe na
authRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

const ctx = (req: Request) => ({ ip: req.ip, userAgent: req.get('user-agent') });
const bodyField = (req: Request, f: string) => String((req.body as Record<string, unknown> | undefined)?.[f] ?? '').toLowerCase();
/** Username ba mobile: ek-i number je bhabei lekha hok (017… / +88017…) ek-i bucket */
const loginKey = (id: string) => normalizeMobile(id.trim()) ?? id.trim();

// Brute-force/abuse protection (IP + target username/mobile)
const registerLimit = makeLimiter({ prefix: 'reg', points: 10, durationSec: 3600, message: 'Too many sign-ups. Try again later.' });
// Abar register korle purono pending account (tar OTP limit shoho) muche jay, tai proti number-eo limit (SMS bombing thekate)
const registerMobileLimit = makeLimiter({
  prefix: 'regm',
  points: 5,
  durationSec: 3600,
  key: (req) => normalizeMobile(bodyField(req, 'mobile')) ?? `ip:${req.ip}`,
  message: 'Too many codes asked for. Try again later.',
});
const loginLimit = makeLimiter({
  prefix: 'login',
  points: 10,
  durationSec: 60,
  key: (req) => `${req.ip}:${loginKey(bodyField(req, 'identifier') || bodyField(req, 'username'))}`,
  message: 'Too many sign-in attempts. Try again in a minute.',
});
const otpVerifyLimit = makeLimiter({
  prefix: 'otpv',
  points: 10,
  durationSec: 600,
  key: (req) => `${req.ip}:${bodyField(req, 'mobile')}`,
  message: 'Too many code attempts. Try again later.',
});
const otpResendLimit = makeLimiter({ prefix: 'otpr', points: 10, durationSec: 3600 });
// Website server refresh-e visitor-er IP pathay na, tai IP dhore gunle shob user ek limit-e porto.
// Protita refresh token alada; general limit (per IP) tar upore achei.
const refreshLimit = makeLimiter({
  prefix: 'refresh',
  points: 10,
  durationSec: 60,
  key: (req) => {
    const token = (req.body as Record<string, unknown> | undefined)?.refreshToken;
    return typeof token === 'string' && token ? `t:${hashToken(token).slice(0, 32)}` : `ip:${req.ip}`;
  },
});
// 7, 8 (password reset): SMS pathay, tai number ar IP duto dhorei seema
const forgotIpLimit = makeLimiter({ prefix: 'forgot', points: 20, durationSec: 3600, message: 'Too many tries. Try again later.' });
const forgotLimit = makeLimiter({
  prefix: 'forgotm',
  points: 5,
  durationSec: 3600,
  key: (req) => normalizeMobile(bodyField(req, 'mobile')) ?? `ip:${req.ip}`,
  message: 'Too many codes asked for. Try again later.',
});
const resetLimit = makeLimiter({
  prefix: 'reset',
  points: 10,
  durationSec: 600,
  key: (req) => `${req.ip}:${bodyField(req, 'mobile')}`,
  message: 'Too many code attempts. Try again later.',
});
const twoFactorLimit = makeLimiter({
  prefix: 'login2fa',
  points: 10,
  durationSec: 600,
  key: (req) => `${req.ip}:${bodyField(req, 'challengeId')}`,
  message: 'Too many code attempts. Try again later.',
});

authRouter.post('/register', registerLimit, registerMobileLimit, async (req, res) => {
  const body = schema.registerSchema.parse(req.body);
  res.status(201).json(await svc.register(body));
});

authRouter.post('/otp/verify', otpVerifyLimit, async (req, res) => {
  const body = schema.otpVerifySchema.parse(req.body);
  res.json(await svc.verifyOtp(body, ctx(req)));
});

authRouter.post('/otp/resend', otpResendLimit, async (req, res) => {
  const body = schema.otpResendSchema.parse(req.body);
  res.json(await svc.resendOtp(body));
});

// Register form-er live check. Account ache kina bole dey, tai IP dhore minute ar ghonta duto seema
const checkMinuteLimit = makeLimiter({ prefix: 'avail', points: 30, durationSec: 60 });
const checkHourLimit = makeLimiter({ prefix: 'availh', points: 200, durationSec: 3600 });

authRouter.post('/availability', checkMinuteLimit, checkHourLimit, async (req, res) => {
  res.json(await svc.availability(schema.availabilitySchema.parse(req.body)));
});

authRouter.post('/login', loginLimit, async (req, res) => {
  const body = schema.loginSchema.parse(req.body);
  res.json(await svc.login(body, ctx(req)));
});

// 59
authRouter.post('/login/2fa', twoFactorLimit, async (req, res) => {
  const body = schema.loginTwoFactorSchema.parse(req.body);
  res.json(await svc.loginTwoFactor(body, ctx(req)));
});

// 7. Account thakuk ba na thakuk ek-i answer
authRouter.post('/password/forgot', forgotIpLimit, forgotLimit, async (req, res) => {
  const { mobile } = schema.forgotPasswordSchema.parse(req.body);
  await svc.forgotPassword(mobile);
  res.status(204).end();
});

// 8
authRouter.post('/password/reset', resetLimit, async (req, res) => {
  await svc.resetPassword(schema.resetPasswordSchema.parse(req.body), req.ip);
  res.status(204).end();
});

authRouter.post('/refresh', refreshLimit, async (req, res) => {
  // Bhul format-er token-o "session shesh" (401): website shudhu 400/401/403-e session bondho kore
  const body = schema.refreshSchema.safeParse(req.body);
  if (!body.success) throw svc.refreshInvalid();
  res.json(await svc.refresh(body.data.refreshToken, ctx(req)));
});

authRouter.post('/logout', async (req, res) => {
  const { refreshToken } = schema.refreshSchema.parse(req.body);
  await svc.logout(refreshToken);
  res.status(204).end();
});
