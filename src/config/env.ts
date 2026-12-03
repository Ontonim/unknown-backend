import 'dotenv/config';
import { z } from 'zod';

// Khali string ("KEY=") ke undefined dhora hoy
const optional = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() ? v.trim() : undefined));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(4000),

  SUPABASE_URL: z.string().url(),
  SUPABASE_PUBLISHABLE_KEY: z.string().min(10),
  DATABASE_URL: z.string().optional(),
  DIRECT_URL: z.string().optional(),
  REDIS_URL: optional,

  CORS_ORIGIN: z.string().default('*'),
  // API-r samne koyta proxy (load balancer, website server) X-Forwarded-For jog kore. Rate limit-er IP ekhan theke
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
  RATE_LIMIT_POINTS: z.coerce.number().default(2000),
  RATE_LIMIT_WINDOW_SEC: z.coerce.number().default(1),

  // ---- Auth ----
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET kom pokkhe 32 character hote hobe'),
  OTP_SECRET: z.string().min(32, 'OTP_SECRET kom pokkhe 32 character hote hobe'),
  ACCESS_TOKEN_TTL_SEC: z.coerce.number().default(900), // 15 min
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().default(30),
  OTP_TTL_SEC: z.coerce.number().default(300), // 5 min
  SMS_PROVIDER: z.enum(['console']).default('console'),
  // DEMO: shob SMS code ek-i (6 digit). Sudhu NODE_ENV=development/test-e kaj kore (lib/otp.ts)
  DEMO_OTP: optional.refine((v) => v === undefined || /^\d{6}$/.test(v), 'DEMO_OTP thik 6 ta digit hote hobe'),

  // ---- Admin + company app (invite, reset link) ----
  ADMIN_APP_URL: z.string().default('http://localhost:3001'),
  COMPANY_APP_URL: z.string().default('http://localhost:3002'),

  // ---- Vestora API (/v1) ----
  WEB_ORIGINS: z.string().default('http://localhost:3000'), // comma diye ekadhik; prothom ta email link-e
  API_PUBLIC_URL: optional, // signed download link-er base (default http://localhost:PORT)
  COOKIE_SECURE: z.enum(['true', 'false']).default('true'),
  COOKIE_DOMAIN: optional,
  FILES_DIR: z.string().default('storage'),
  FILE_SIGNING_SECRET: optional,
  TERMS_VERSION: z.string().default('2026-11-28'),
  TURNSTILE_SECRET_KEY: optional, // dile company application-e captchaToken lagbe
  // SUDHU demo deploy: SMS/email provider chhara code/link server log-e dekhay. Real launch-e false.
  DEMO_LOG_CODES: z.enum(['true', 'false']).default('false'),

  // ---- Crypto wallet ----
  CRYPTO_PROVIDER: z.enum(['none', 'test']).default('none'), // test = nokol provider, shudhu non-production
  CRYPTO_WEBHOOK_SECRET: optional,

  // ---- Investment engine ----
  // Demo mode: admin "advance time" button kaj kore (production-e default off)
  DEMO_MODE: z.enum(['true', 'false']).optional(),
  // Maturity auto-payout job
  SCHEDULER_ENABLED: z.enum(['true', 'false']).default('true'),
  SCHEDULER_INTERVAL_SEC: z.coerce.number().min(5).default(30),

  // ---- Cloudinary (image hosting, pore use hobe) ----
  CLOUDINARY_CLOUD_NAME: optional,
  CLOUDINARY_API_KEY: optional,
  CLOUDINARY_API_SECRET: optional,
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment variables:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
export const demoMode = env.DEMO_MODE ? env.DEMO_MODE === 'true' : env.NODE_ENV !== 'production';
export const dbConfigured = !!env.DATABASE_URL && !/YOUR[-_]PASSWORD|\[REGION\]/.test(env.DATABASE_URL);
export const cloudinaryConfigured = !!(
  env.CLOUDINARY_CLOUD_NAME &&
  env.CLOUDINARY_API_KEY &&
  env.CLOUDINARY_API_SECRET
);
