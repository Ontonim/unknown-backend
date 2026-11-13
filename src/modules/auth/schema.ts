import { z } from 'zod';

/** Mobile normalize: 01712345678 -> +8801712345678, 8801712345678 -> +8801712345678, +1... -> as is */
export function normalizeMobile(raw: string): string | null {
  const s = raw.replace(/[\s\-()]/g, '');
  if (/^01[3-9]\d{8}$/.test(s)) return `+88${s}`;
  if (/^8801[3-9]\d{8}$/.test(s)) return `+${s}`;
  if (/^\+[1-9]\d{7,14}$/.test(s)) return s;
  return null;
}

export const mobileField = z
  .string()
  .trim()
  .refine((v) => normalizeMobile(v) !== null, 'Invalid mobile number')
  .transform((v) => normalizeMobile(v) as string);

export const usernameField = z
  .string()
  .trim()
  .min(3, 'Username must be at least 3 characters')
  .max(30)
  .regex(/^[a-zA-Z0-9_.]+$/, 'Only letters, numbers, "_" and "." allowed')
  .transform((v) => v.toLowerCase());

export const passwordField = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128)
  .regex(/[A-Za-z]/, 'Password must contain a letter')
  .regex(/[0-9]/, 'Password must contain a number');

export const roleSchema = z.enum(['USER', 'COMPANY', 'MODERATOR', 'ADMIN']);

/** Public registration shudhu USER ar COMPANY. Moderator/Admin shudhu admin banate pare */
export const registerSchema = z
  .object({
    username: usernameField,
    password: passwordField,
    confirmPassword: z.string(),
    mobile: mobileField,
    role: z.enum(['USER', 'COMPANY']).default('USER'),
  })
  .refine((d) => d.password === d.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Passwords do not match',
  });

export const otpVerifySchema = z.object({
  mobile: mobileField,
  code: z.string().trim().regex(/^\d{6}$/, 'OTP must be 6 digits'),
});

export const otpResendSchema = z.object({ mobile: mobileField });

export const loginSchema = z.object({
  username: z.string().trim().min(1).max(30).transform((v) => v.toLowerCase()),
  password: z.string().min(1).max(128),
  // Optional: kon portal theke login korche. Role na mille "invalid credentials" (role leak hoy na)
  role: roleSchema.optional(),
});

export const refreshSchema = z.object({ refreshToken: z.string().min(20).max(200) });
