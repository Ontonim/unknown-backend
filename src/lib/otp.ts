import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env';
import { logger } from './logger';

/**
 * DEMO: asol SMS provider na asha porjonto shob code ek-i (DEMO_OTP, jemon 123456).
 * SHUDHU `NODE_ENV` spasto bhabe development ba test hole. Production-e, ba NODE_ENV na dile, upekkha:
 * na hole je keu onno-r account-e dhuke jete parto.
 */
export const demoOtp = (otp: string | undefined, nodeEnv: string | undefined) =>
  otp && (nodeEnv === 'development' || nodeEnv === 'test') ? otp : null;

if (env.DEMO_OTP) {
  if (demoOtp(env.DEMO_OTP, process.env.NODE_ENV)) {
    logger.warn('DEMO_OTP chalu: shob SMS code ek-i. Asol user ashar age bondho koro');
  } else {
    logger.error('DEMO_OTP upekkha kora holo: NODE_ENV development ba test na');
  }
}

export function generateOtp(): string {
  return demoOtp(env.DEMO_OTP, process.env.NODE_ENV) ?? randomInt(0, 1_000_000).toString().padStart(6, '0');
}

/** OTP DB te hash kore rakha hoy (HMAC + secret), DB leak hole-o OTP pawa jay na */
export function hashOtp(userId: string, purpose: string, code: string): string {
  return createHmac('sha256', env.OTP_SECRET).update(`${userId}:${purpose}:${code}`).digest('hex');
}

export function otpMatches(expectedHash: string, userId: string, purpose: string, code: string): boolean {
  const actual = Buffer.from(hashOtp(userId, purpose, code), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * SMS pathano. Ekhon "console" provider: OTP server log e print hoy, kintu production-e na
 * (log je dekhte pare se jekono account-e dhukte parto). Sudhu demo deploy-e `DEMO_LOG_CODES=true`.
 * Real SMS provider (SSL Wireless, BulkSMSBD, Twilio...) pore ekhane jora hobe.
 */
export async function sendOtpSms(mobile: string, code: string): Promise<void> {
  if (env.SMS_PROVIDER === 'console') {
    if (env.NODE_ENV === 'production' && env.DEMO_LOG_CODES !== 'true') {
      logger.error('No SMS provider configured: the verification code was not sent');
      return;
    }
    logger.info(`[SMS:console] OTP for ${mobile}: ${code}`);
  }
}
