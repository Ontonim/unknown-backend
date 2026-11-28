/** Shob endpoint-e share kora input rule */
import { z } from 'zod';

// ISO 3166-1 alpha-2
const COUNTRY_CODES = new Set(
  (
    'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
    'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR ' +
    'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP ' +
    'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT ' +
    'MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW ' +
    'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ ' +
    'UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
  ).split(' '),
);

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
export const countryName = (code: string) => regionNames.of(code) ?? code;

export const requiredText = (label: string, max = 200, min = 1) =>
  z
    .string({ error: `${label} is required.` })
    .trim()
    .min(min, min > 1 ? `${label} must be at least ${min} characters.` : `${label} is required.`)
    .max(max, `${label} is too long.`);

export const emailField = z
  .string({ error: 'Email is required.' })
  .trim()
  .toLowerCase()
  .max(254, "That email address doesn't look right.")
  .pipe(z.email("That email address doesn't look right."));

export const phoneField = z
  .string({ error: 'Phone number is required.' })
  .trim()
  .regex(/^\+[1-9]\d{7,14}$/, 'Enter the number with its country code, for example +8801712345678.');

export const countryField = z
  .string({ error: 'Country is required.' })
  .trim()
  .toUpperCase()
  .refine((c) => COUNTRY_CODES.has(c), 'Choose a valid two-letter country code, for example BD.');

/** 8+ character, 1 number, 1 upper-case letter ba symbol */
export const newPasswordField = z
  .string({ error: 'Password is required.' })
  .min(8, 'Use at least 8 characters.')
  .max(128, 'Use at most 128 characters.')
  .refine((p) => /\d/.test(p), 'Add at least one number.')
  .refine((p) => /[A-Z]/.test(p) || /[^A-Za-z0-9\s]/.test(p), 'Add an upper-case letter or a symbol.');

export const mustAccept = (message: string) => z.literal(true, { error: message });

export const SECTORS = [
  'agriculture',
  'education',
  'energy',
  'healthcare',
  'logistics',
  'manufacturing',
  'technology',
  'other',
] as const;
export const RISKS = ['moderate', 'elevated', 'high'] as const;

/** "+8801712345678" -> "+880 •••• •••678" */
export function maskPhone(e164: string): string {
  const digits = e164.slice(1);
  const twoDigit = /^(2[07]|3[0123469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58])/;
  const ccLength = /^[17]/.test(digits) ? 1 : twoDigit.test(digits) ? 2 : 3;
  const rest = digits.slice(ccLength);
  const tail = rest.slice(-3);
  const hidden = Math.max(0, rest.length - 3);
  const lead = Math.max(0, hidden - 3);
  const masked = `${lead ? `${'•'.repeat(lead)} ` : ''}${'•'.repeat(hidden - lead)}${tail}`;
  return `+${digits.slice(0, ccLength)} ${masked}`;
}
