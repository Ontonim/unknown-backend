import { Router } from 'express';
import type { Request } from 'express';
import { makeLimiter } from '../../middleware/rateLimit';
import * as schema from './schema';
import * as svc from './service';

export const authRouter = Router();

const ctx = (req: Request) => ({ ip: req.ip, userAgent: req.get('user-agent') });
const bodyField = (req: Request, f: string) => String((req.body as Record<string, unknown> | undefined)?.[f] ?? '').toLowerCase();

// Brute-force/abuse protection (IP + target username/mobile)
const registerLimit = makeLimiter({ prefix: 'reg', points: 10, durationSec: 3600, message: 'Too many registrations from this IP' });
const loginLimit = makeLimiter({
  prefix: 'login',
  points: 10,
  durationSec: 60,
  key: (req) => `${req.ip}:${bodyField(req, 'username')}`,
  message: 'Too many login attempts. Try again in a minute.',
});
const otpVerifyLimit = makeLimiter({
  prefix: 'otpv',
  points: 10,
  durationSec: 600,
  key: (req) => `${req.ip}:${bodyField(req, 'mobile')}`,
  message: 'Too many OTP attempts. Try again later.',
});
const otpResendLimit = makeLimiter({ prefix: 'otpr', points: 10, durationSec: 3600 });
const refreshLimit = makeLimiter({ prefix: 'refresh', points: 60, durationSec: 60 });

authRouter.post('/register', registerLimit, async (req, res) => {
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

authRouter.post('/login', loginLimit, async (req, res) => {
  const body = schema.loginSchema.parse(req.body);
  res.json(await svc.login(body, ctx(req)));
});

authRouter.post('/refresh', refreshLimit, async (req, res) => {
  const { refreshToken } = schema.refreshSchema.parse(req.body);
  res.json(await svc.refresh(refreshToken, ctx(req)));
});

authRouter.post('/logout', async (req, res) => {
  const { refreshToken } = schema.refreshSchema.parse(req.body);
  await svc.logout(refreshToken);
  res.status(204).end();
});
