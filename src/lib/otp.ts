import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env';
import { logger } from './logger';

export function generateOtp(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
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
 * SMS pathano. Ekhon "console" provider: OTP server log e print hoy.
 * Real SMS provider (SSL Wireless, BulkSMSBD, Twilio...) pore ekhane jora hobe.
 */
export async function sendOtpSms(mobile: string, code: string): Promise<void> {
  if (env.SMS_PROVIDER === 'console') {
    logger.info(`[SMS:console] OTP for ${mobile}: ${code}`);
    return;
  }
}
