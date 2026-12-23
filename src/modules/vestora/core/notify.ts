/**
 * SMS + email pathano. Email: SMTP_HOST/USER/PASS dile asol email (MAIL_FROM theke). SMS provider ekhono "console".
 * Provider na thakle development-e server log-e dekhay. Production-e code/link KOKHONO log hoy na.
 * Demo deploy-e DEMO_LOG_CODES=true dile production-eo log-e dekhay.
 */
import nodemailer, { type Transporter } from 'nodemailer';
import { env, smtpConfigured } from '../../../config/env';
import { logger } from '../../../lib/logger';
import { sendOtpSms } from '../../../lib/otp';

/** SMTP connection ekbar-i banano hoy (pool), prottek email-e notun na */
let transporter: Transporter | undefined;
const smtp = (): Transporter =>
  (transporter ??= nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE === 'true',
    pool: true,
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
  }));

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
  if (smtpConfigured) {
    await smtp().sendMail({ from: env.MAIL_FROM, to: mail.to, subject: mail.subject, text: mail.text });
    return;
  }
  if (!mayLog()) {
    logger.error({ subject: mail.subject }, 'No email provider configured: email was not sent');
    return;
  }
  logger.info(`[EMAIL:console] to ${mail.to} | ${mail.subject}\n${mail.text}`);
}

/** Verification code email-e (SMS-er pashe) */
export function sendCodeEmail(to: string, code: string, ttlMinutes: number): Promise<void> {
  return sendEmail({
    to,
    subject: `Your verification code: ${code}`,
    text:
      `Your verification code is ${code}.\n\n` +
      `It expires in ${ttlMinutes} minutes. Do not share this code with anyone.\n` +
      `If you did not request it, you can ignore this email.`,
  });
}

/** Email fail korle request fail hobe na (data already save hoyeche) */
export function sendEmailSafely(mail: Email): void {
  void sendEmail(mail).catch((err) => logger.error({ err }, 'email send failed'));
}
