import { z } from 'zod';

/** Mobile normalize: 01712345678 -> +8801712345678, 8801712345678 -> +8801712345678, +1... -> as is */
export function normalizeMobile(raw: string): string | null {
  const s = raw.replace(/[\s\-()]/g, '');
  if (/^01[3-9]\d{8}$/.test(s)) return `+88${s}`;
  if (/^8801[3-9]\d{8}$/.test(s)) return `+${s}`;
  if (/^\+[1-9]\d{7,14}$/.test(s)) return s;
  return null;
}

// Message gulo investor screen-e field-er niche dekhay (doc 00 rule 9, doc 09)
const required = (message: string) => z.string({ error: message });

export const mobileField = required('Enter your mobile number.')
  .trim()
  .refine((v) => normalizeMobile(v) !== null, 'Enter a valid mobile number.')
  .transform((v) => normalizeMobile(v) as string);

export const usernameField = required('Enter a username.')
  .trim()
  .min(3, 'Use at least 3 characters.')
  .max(30, 'Use 30 characters or fewer.')
  .regex(/^[a-zA-Z0-9_.]+$/, 'Use only letters, numbers, "_" and ".".')
  .transform((v) => v.toLowerCase());

export const passwordField = required('Enter a password.')
  .min(8, 'Use at least 8 characters.')
  .max(128, 'Use 128 characters or fewer.')
  .regex(/[A-Za-z]/, 'Add at least one letter.')
  .regex(/[0-9]/, 'Add at least one number.');

export const roleSchema = z.enum(['USER', 'COMPANY', 'MODERATOR', 'ADMIN']);

/** Public registration shudhu USER ar COMPANY. Moderator/Admin shudhu admin banate pare */
export const registerSchema = z
  .object({
    username: usernameField,
    password: passwordField,
    confirmPassword: required('Type the password again.'),
    mobile: mobileField,
    role: z.enum(['USER', 'COMPANY']).default('USER'),
    // Team commission (0025): referral link-er ?ref= (je anlo-r username). Bhul ba bondho hole chupchap bad.
    referralCode: z.string().trim().max(40).optional(),
  })
  .refine((d) => d.password === d.confirmPassword, {
    path: ['confirmPassword'],
    message: "The two passwords don't match.",
  });

/** Register form-er live check: ek bare ek field */
export const availabilitySchema = z.union([z.strictObject({ username: usernameField }), z.strictObject({ mobile: mobileField })]);

export const otpVerifySchema = z.object({
  mobile: mobileField,
  code: required('Enter the 6-digit code.').trim().regex(/^\d{6}$/, 'Enter the 6-digit code.'),
});

export const otpResendSchema = z.object({ mobile: mobileField });

const loginIdField = z.string().trim().min(1, 'Enter your username or mobile number.').max(40, 'Use 40 characters or fewer.');

/**
 * Login: username ba mobile number + password. `identifier` notun naam; purono `username` field-o chole
 * (tate username ba mobile duto-i deya jay). Mobile-er moto hole normalize kora number-o pathai.
 */
export const loginSchema = z
  .object({
    identifier: loginIdField.optional(),
    username: loginIdField.optional(),
    password: required('Enter your password.').min(1, 'Enter your password.').max(128, 'Use 128 characters or fewer.'),
    // Optional: kon portal theke login korche. Role na mille "invalid credentials" (role leak hoy na)
    role: roleSchema.optional(),
  })
  .superRefine((v, ctx) => {
    if (!v.identifier && !v.username) {
      ctx.addIssue({ code: 'custom', path: ['identifier'], message: 'Enter your username or mobile number.' });
    }
  })
  .transform(({ identifier, username, password, role }) => {
    const id = (identifier ?? username) as string;
    return { username: id.toLowerCase(), mobile: normalizeMobile(id), password, role };
  });

export const refreshSchema = z.object({ refreshToken: z.string().min(20).max(200) });

export const codeField = required('Enter the 6-digit code.').trim().regex(/^\d{6}$/, 'Enter the 6-digit code.');
/** 7, 8. SMS code diye (account-e email nai) */
export const forgotPasswordSchema = z.object({ mobile: mobileField });
export const resetPasswordSchema = z.object({ mobile: mobileField, code: codeField, password: passwordField });

/** 59 */
export const loginTwoFactorSchema = z.object({
  challengeId: required('Sign in again to get a new code.').min(1, 'Sign in again to get a new code.').max(64, 'Sign in again to get a new code.'),
  code: codeField,
});
