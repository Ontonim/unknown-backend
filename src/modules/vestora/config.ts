/**
 * Vestora API (/v1) er constant gulo. Spec-e je number ache shob ek jaygay.
 */
import { env } from '../../config/env';

const list = (v: string) =>
  v
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);

/** CORS + cookie request-e jei website gulo allowed. Prothom ta email link-e use hoy. */
export const webOrigins = list(env.WEB_ORIGINS);
export const webUrl = webOrigins[0] ?? 'http://localhost:3000';
export const apiPublicUrl = (env.API_PUBLIC_URL ?? `http://localhost:${env.PORT}`).replace(/\/+$/, '');

export const SESSION_COOKIE = 'vestora_session';
export const SESSION_REMEMBER_SEC = 30 * 86_400; // remember: true
export const SESSION_IDLE_SEC = 86_400; // remember: false -> browser bondho porjonto, server-e 24h idle limit

export const OTP_LENGTH = 6;
export const OTP_TTL_SEC = 600; // 10 minute
export const OTP_RESEND_SEC = 60;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_MAX_SENDS_PER_HOUR = 5; // proti phone number
export const REGISTRATION_TTL_SEC = 86_400;

export const LOGIN_MAX_FAILURES = 10;
export const LOGIN_LOCK_SEC = 15 * 60;

export const RESET_TTL_SEC = 30 * 60;
export const DOWNLOAD_TTL_SEC = 15 * 60;
export const DUPLICATE_APPLICATION_DAYS = 30;
export const INVITE_TTL_DAYS = 7;
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

/** Live panel-er "aj" Asia/Dhaka-r midnight theke (UTC+6, DST nai) */
export const DHAKA_OFFSET_MS = 6 * 3_600_000;
export const FLOW_INTERVAL_SEC = 5;
export const FLOW_POINTS = 36;

export const COMPANY_DOCUMENTS = [
  { type: 'certificate_of_incorporation', title: 'Certificate of incorporation' },
  { type: 'articles_of_association', title: 'Memorandum & articles of association' },
  { type: 'business_licence', title: 'Trade licence and tax registration' },
  { type: 'audited_accounts', title: 'Two years of audited financial statements' },
  { type: 'bank_statements', title: 'Six months of bank statements' },
  { type: 'cap_table', title: 'Current cap table and shareholder IDs' },
  { type: 'business_plan', title: 'Business plan and use of funds' },
] as const;

export const DILIGENCE_PERIOD_MONTHS = 24;
export const DILIGENCE_STAGES = [
  { stage: 'document_verification', title: 'Document verification', duration: '3–5 days' },
  { stage: 'business_kyb', title: 'Business & KYB checks', duration: '5–7 days' },
  { stage: 'financial_review', title: 'Financial review', duration: '7–10 days' },
  { stage: 'legal_governance', title: 'Legal & governance', duration: '5–7 days' },
  { stage: 'investment_committee', title: 'Investment committee', duration: '1 week' },
] as const;

export const TRACKER_STAGES = [
  { key: 'application', title: 'Application' },
  { key: 'documents', title: 'Documents' },
  { key: 'diligence', title: 'Diligence' },
  { key: 'committee', title: 'Committee' },
  { key: 'live_round', title: 'Live round' },
  { key: 'funds_released', title: 'Funds released' },
] as const;

/** GET /platform. DB-r app_settings (key: vestora.platform) diye override kora jay. Bracket = placeholder. */
export const PLATFORM_DEFAULTS = {
  feePercentOfProfit: 2.5,
  currency: 'USD',
  legalName: 'Vestora Capital Ltd.',
  regulator: '[Regulator name]',
  licenceNumber: '[000000]',
  escrowBank: '[Escrow bank]',
  auditor: '[Audit firm]',
  supportEmail: 'support@vestora.example',
  supportHours: 'Sun–Thu, 9:00–18:00',
};
