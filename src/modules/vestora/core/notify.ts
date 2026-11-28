/**
 * SMS + email pathano. Provider ekhono thik hoy ni (spec-er open question), tai "console":
 * development-e server log-e dekhay. Production-e code/link KOKHONO log hoy na.
 * Demo deploy-e DEMO_LOG_CODES=true dile production-eo log-e dekhay. Real provider ekhanei jorte hobe.
 */
import { env } from '../../../config/env';
import { logger } from '../../../lib/logger';
import { sendOtpSms } from '../../../lib/otp';

/** Code/link log-e lekha jabe kina */
const mayLog = () => env.NODE_ENV !== 'production' || env.DEMO_LOG_CODES === 'true';

type Email = { to: string; subject: string; text: string };

/** Test e message dhorar jonno */
export const notifyHooks: {
  sms?: (phone: string, code: string) => void;
  email?: (mail: Email) => void;
} = {};

export async function sendCodeSms(phone: string, code: string): Promise<void> {
  if (notifyHooks.sms) return notifyHooks.sms(phone, code);
  if (!mayLog()) {
    logger.error('No SMS provider configured: the verification code was not sent');
    return;
  }
  await sendOtpSms(phone, code);
}

export async function sendEmail(mail: Email): Promise<void> {
  if (notifyHooks.email) return notifyHooks.email(mail);
  if (!mayLog()) {
    logger.error({ subject: mail.subject }, 'No email provider configured: email was not sent');
    return;
  }
  logger.info(`[EMAIL:console] to ${mail.to} | ${mail.subject}\n${mail.text}`);
}

/** Email fail korle request fail hobe na (data already save hoyeche) */
export function sendEmailSafely(mail: Email): void {
  void sendEmail(mail).catch((err) => logger.error({ err }, 'email send failed'));
}
