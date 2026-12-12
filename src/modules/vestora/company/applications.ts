/** Endpoint 15: company application */
import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { env } from '../../../config/env';
import { prisma } from '../../../lib/prisma';
import { logger } from '../../../lib/logger';
import { DUPLICATE_APPLICATION_DAYS } from '../config';
import { ApiError, parse, validationError } from '../core/errors';
import { addSeconds, iso, newId } from '../core/format';
import { limit, noStore } from '../core/http';
import { sendEmailSafely } from '../core/notify';
import { countryField, emailField, mustAccept, phoneField, requiredText, SECTORS } from '../core/validators';
import { emailTakenReason, websiteTakenReason } from './duplicates';

export const REVENUE_BANDS = ['under_1m', '1m_5m', '5m_20m', 'over_20m'] as const;
export const RAISE_BANDS = ['250k_1m', '1m_3m', '3m_5m', 'over_5m'] as const;

const website = z.preprocess(
  (v) => (typeof v === 'string' && !v.trim() ? undefined : v),
  z
    .url({ protocol: /^https?$/, error: 'Enter a full web address, for example https://example.com.' })
    .max(300)
    .nullish(),
);

const applicationSchema = z.object({
  company: z.object(
    {
      name: requiredText('Company name', 200, 2),
      country: countryField,
      registrationNumber: requiredText('Registration number', 64, 2),
      website,
      sector: z.enum(SECTORS, { error: 'Choose a sector.' }),
      annualRevenueBand: z.enum(REVENUE_BANDS, { error: 'Choose an annual revenue band.' }),
      raiseBand: z.enum(RAISE_BANDS, { error: 'Choose how much you want to raise.' }),
    },
    { error: 'Company details are required.' },
  ),
  contact: z.object(
    {
      fullName: requiredText('Full name', 120, 2),
      jobTitle: requiredText('Job title', 120),
      email: emailField,
      phone: phoneField,
    },
    { error: 'Contact details are required.' },
  ),
  confirmedAuthorised: mustAccept('Please confirm you are authorised to apply for this company.'),
  acceptedTerms: mustAccept('Please accept the terms.'),
  captchaToken: z.string().max(4000).optional(),
});

/** Cloudflare Turnstile: TURNSTILE_SECRET_KEY set thakle-i check hoy */
async function verifyCaptcha(token: string | undefined, ip: string | undefined) {
  if (!env.TURNSTILE_SECRET_KEY) return;
  const failed = validationError({ captchaToken: 'Please complete the verification check and try again.' });
  if (!token) throw failed;
  let ok = false;
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: token, ...(ip ? { remoteip: ip } : {}) }),
      signal: AbortSignal.timeout(5000),
    });
    ok = ((await res.json()) as { success?: boolean }).success === true;
  } catch (err) {
    logger.error({ err }, 'turnstile verification unavailable');
    throw new ApiError(503, 'server_error', 'We could not check the verification. Please try again.');
  }
  if (!ok) throw failed;
}

export const applicationsRouter = Router();
applicationsRouter.use(noStore);

// Form-e likhte likhte: ek bare ek field. POST, jate email URL ba log-e na jay
const availabilitySchema = z.union([
  z.strictObject({ email: emailField }),
  z.strictObject({ website: z.url({ protocol: /^https?$/ }).max(300) }),
]);

applicationsRouter.post('/availability', limit('application-check', 60, 60), async (req, res) => {
  const body = parse(availabilitySchema, req.body);
  const message = 'email' in body ? await emailTakenReason(body.email) : await websiteTakenReason(body.website);
  res.json({ available: message === null, message });
});

// 15. POST /companies/applications
applicationsRouter.post('/', limit('application', 5, 3600), async (req, res) => {
  const body = parse(applicationSchema, req.body);
  await verifyCaptcha(body.captchaToken, req.ip);
  const { company, contact } = body;
  const registrationNumber = company.registrationNumber.toUpperCase();

  const fields = () => ({
    companyName: company.name,
    country: company.country,
    registrationNumber,
    website: company.website ?? null,
    sector: company.sector,
    annualRevenueBand: company.annualRevenueBand,
    raiseBand: company.raiseBand,
    contactFullName: contact.fullName,
    contactJobTitle: contact.jobTitle,
    contactEmail: contact.email,
    contactPhone: contact.phone,
  });

  const application = await prisma.$transaction(async (tx) => {
    // Ek company-r duto parallel submit: ekta-i dhukbe
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`vs:app:${company.country}:${registrationNumber}`}))`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`vs:app:email:${contact.email}`}))`;
    const now = new Date();
    // Admin "aro tothyo" cheyechilo (A19): ek-i email theke abar ele ager-ta notun tothyo niye "received"
    const waiting = await tx.vCompanyApplication.findFirst({
      where: { contactEmail: contact.email, adminStatus: 'waiting_for_company' },
      orderBy: { createdAt: 'desc' },
    });
    if (waiting) {
      const asked = (waiting.infoRequest ?? {}) as Record<string, unknown>;
      return tx.vCompanyApplication.update({
        where: { id: waiting.id },
        data: {
          ...fields(),
          adminStatus: 'received',
          infoRequest: { ...asked, answeredAt: iso(now) } as Prisma.InputJsonObject,
        },
      });
    }
    const recent = await tx.vCompanyApplication.findFirst({
      where: {
        country: company.country,
        registrationNumber,
        createdAt: { gt: addSeconds(now, -DUPLICATE_APPLICATION_DAYS * 86_400) },
      },
      select: { id: true },
    });
    if (recent) {
      throw new ApiError(409, 'duplicate_application', 'We already received an application for this company.', {
        fields: { 'company.registrationNumber': 'An application with this number was sent in the last 30 days.' },
      });
    }
    const emailReason = await emailTakenReason(contact.email, tx);
    const websiteReason = company.website ? await websiteTakenReason(company.website, tx) : null;
    const reason = emailReason ?? websiteReason;
    if (reason) {
      throw new ApiError(409, 'duplicate_application', reason, {
        fields: {
          ...(emailReason ? { 'contact.email': emailReason } : {}),
          ...(websiteReason ? { 'company.website': websiteReason } : {}),
        },
      });
    }
    const year = now.getUTCFullYear();
    const { value } = await tx.vCounter.upsert({
      where: { key: `application:${year}` },
      create: { key: `application:${year}`, value: 1 },
      update: { value: { increment: 1 } },
    });
    return tx.vCompanyApplication.create({
      data: {
        id: newId('app'),
        reference: `APP-${year}-${String(value).padStart(4, '0')}`,
        ...fields(),
        termsAcceptedAt: now,
        termsVersion: env.TERMS_VERSION,
      },
    });
  });

  sendEmailSafely({
    to: application.contactEmail,
    subject: `We received your application (${application.reference})`,
    text: `Hello ${application.contactFullName},\n\nWe received the application for ${application.companyName}. Your reference is ${application.reference}.\nIf it is a fit, an analyst will email you an invitation to a company account within two business days.\n\nVestora`,
  });

  res.status(201).json({ applicationId: application.id, reference: application.reference, status: 'received' });
});
