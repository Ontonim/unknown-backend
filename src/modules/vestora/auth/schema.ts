import { z } from 'zod';
import {
  countryField,
  emailField,
  mustAccept,
  newPasswordField,
  phoneField,
  requiredText,
} from '../core/validators';

export const registerSchema = z
  .object({
    accountType: z.enum(['individual', 'institutional'], { error: 'Choose individual or institutional.' }),
    fullName: requiredText('Full name', 120, 2),
    entityName: z.string().trim().max(200, 'Entity name is too long.').nullish(),
    country: countryField,
    email: emailField,
    phone: phoneField,
    password: newPasswordField,
    acceptedRiskWarning: mustAccept('Please accept the risk warning.'),
    acceptedTerms: mustAccept('Please accept the terms.'),
  })
  .superRefine((d, ctx) => {
    if (d.accountType === 'institutional' && !d.entityName) {
      ctx.addIssue({ code: 'custom', path: ['entityName'], message: 'Enter the fund or family office name.' });
    }
  });

export const otpVerifySchema = z.object({
  code: z
    .string({ error: 'Enter the 6-digit code.' })
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit code.'),
});

export const loginSchema = z.object({
  email: emailField,
  password: z.string({ error: 'Password is required.' }).min(1, 'Password is required.').max(128, 'Password is too long.'),
  remember: z.boolean().default(false),
});

export const forgotSchema = z.object({ email: emailField });

export const resetSchema = z.object({
  token: z.string({ error: 'The reset link is missing its token.' }).min(1, 'The reset link is missing its token.').max(200),
  password: newPasswordField,
});
