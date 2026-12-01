/**
 * Identity check-er input (docs/backend-docs/03-identity-check.md).
 * Error: 422 `validation_failed`, `fields` request-er field naam-e. Message investor field-er niche dekhe.
 */
import { z } from 'zod';
import { countryField } from '../vestora/core/validators';
import { LINK_ID } from '../notifications/service';

export const MIN_AGE_YEARS = 18;

const text = (empty: string, max: number, min = 1) =>
  z
    .string({ error: empty })
    .trim()
    .min(min, empty)
    .max(max, `Use ${max} characters or fewer.`)
    .regex(/^[^\p{Cc}<>]*$/u, 'Use plain text only.');

export function ageInYears(dateOfBirth: Date, today = new Date()): number {
  const years = today.getUTCFullYear() - dateOfBirth.getUTCFullYear();
  const beforeBirthday =
    today.getUTCMonth() < dateOfBirth.getUTCMonth() ||
    (today.getUTCMonth() === dateOfBirth.getUTCMonth() && today.getUTCDate() < dateOfBirth.getUTCDate());
  return beforeBirthday ? years - 1 : years;
}

const DATE_MESSAGE = 'Enter your date of birth as a real date.';

/** "YYYY-MM-DD" (plain date, date-time na) -> Date (UTC midnight) */
const dateOfBirth = z
  .string({ error: 'Enter your date of birth.' })
  .regex(/^\d{4}-\d{2}-\d{2}$/, DATE_MESSAGE)
  .transform((value, ctx) => {
    const date = new Date(`${value}T00:00:00Z`);
    const fail = (message: string) => {
      ctx.addIssue({ code: 'custom', message });
      return z.NEVER;
    };
    // 2001-02-30 er moto date JS chupchap March-e niye jay, tai milie dekha
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value || value < '1900-01-01') return fail(DATE_MESSAGE);
    if (ageInYears(date) < MIN_AGE_YEARS) return fail(`You must be ${MIN_AGE_YEARS} or over.`);
    return date;
  });

export const personalSchema = z.object({
  fullName: text('Enter your full name.', 120, 2),
  dateOfBirth,
  nationality: countryField,
});

export const addressSchema = z.object({
  line1: text('Enter your street address.', 200),
  line2: z.preprocess(
    (v) => (typeof v === 'string' && !v.trim() ? null : v),
    text('Check the second address line.', 200).nullish(),
  ),
  city: text('Enter your city.', 100),
  postcode: text('Enter your postcode.', 20),
  country: countryField,
});

export const DOCUMENT_TYPES = ['passport', 'national_id', 'driving_licence'] as const;
export const documentTypeSchema = z.object({ type: z.enum(DOCUMENT_TYPES, { error: 'Choose the type of ID.' }) });

/** Body na thakle = kono product nai */
export const submitSchema = z.object({
  returnProductSlug: z.string().regex(LINK_ID, 'That product link is not valid.').nullish(),
});
