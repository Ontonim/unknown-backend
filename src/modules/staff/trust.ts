/** Company trust profile (migration 0014): legal, contact, leadership ar admin verification check */
import type { ListedCompany, Prisma } from '@prisma/client';

export const LEGAL_STRUCTURES = ['private_limited', 'public_limited', 'partnership', 'sole_proprietorship', 'llp', 'other'] as const;
export const TRUST_CHECKS = ['registration', 'tax', 'address', 'owner_identity', 'bank_account', 'financials', 'site_visit'] as const;
export const SOCIALS = ['linkedin', 'facebook', 'instagram', 'youtube', 'x'] as const;

type Leader = { name: string; role: string; linkedinUrl: string | null };
type Socials = Partial<Record<(typeof SOCIALS)[number], string>>;

/** Json column theke nirapode pora: bhul shape thakle khali */
const socialsOf = (v: Prisma.JsonValue): Socials => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  return Object.fromEntries(SOCIALS.flatMap((k) => (typeof (v as Record<string, unknown>)[k] === 'string' ? [[k, (v as Record<string, string>)[k]]] : [])));
};
const leadersOf = (v: Prisma.JsonValue): Leader[] =>
  Array.isArray(v)
    ? v.flatMap((l) =>
        l && typeof l === 'object' && !Array.isArray(l) && typeof l.name === 'string' && typeof l.role === 'string'
          ? [{ name: l.name, role: l.role, linkedinUrl: typeof l.linkedinUrl === 'string' ? l.linkedinUrl : null }]
          : [],
      )
    : [];

/** Trust field gulo: company ar admin dekhe (taxId shoho); investor dekhe `publicTrustOf` */
export function trustOf(c: ListedCompany) {
  return {
    legalName: c.legalName,
    tagline: c.tagline,
    legalStructure: c.legalStructure,
    tradeLicenseNumber: c.tradeLicenseNumber,
    taxId: c.taxId,
    address: { line: c.addressLine, city: c.city, postalCode: c.postalCode, country: c.hqCountry },
    contactEmail: c.contactEmail,
    contactPhone: c.contactPhone,
    socialLinks: socialsOf(c.socialLinks),
    leaders: leadersOf(c.leaders),
    certifications: c.certifications,
    annualRevenueCents: c.annualRevenueCents === null ? null : Number(c.annualRevenueCents),
    auditor: c.auditor,
    bankName: c.bankName,
    trustChecks: c.trustChecks.filter((k) => (TRUST_CHECKS as readonly string[]).includes(k)),
  };
}

/** Investor-er jonno: tax ID kokhono jay na, shudhu "tax" check */
export function publicTrustOf(c: ListedCompany) {
  const { taxId: _private, ...rest } = trustOf(c);
  return { ...rest, registrationNumber: c.registrationNumber, website: c.website };
}
