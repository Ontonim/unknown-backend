/** Company application-er email ar website age theke ache kina: live check (form) ar submit duto-i ei niyom */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../../lib/prisma';

type Db = Prisma.TransactionClient | typeof prisma;

/** Rejected / duplicate application atkay na; "waiting_for_company" ek-i email theke abar pathano jay */
const BLOCKING = ['received', 'approved'];

/** Ei sob site-e onek company-r page thake, tai path shoho melate hoy */
const SHARED_HOSTS = new Set([
  'facebook.com',
  'instagram.com',
  'linkedin.com',
  'x.com',
  'twitter.com',
  'youtube.com',
  'tiktok.com',
  'sites.google.com',
  'linktr.ee',
]);

/** "https://www.Example.com/about" -> { host: "example.com", key: "example.com" } */
export function websiteKey(url: string | null | undefined): { host: string; key: string } | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    const path = SHARED_HOSTS.has(host) ? u.pathname.replace(/\/+$/, '').toLowerCase() : '';
    return { host, key: host + path };
  } catch {
    return null;
  }
}

/** Atkale karon, na hole null */
export async function emailTakenReason(email: string, db: Db = prisma): Promise<string | null> {
  if (await db.staffUser.findUnique({ where: { email }, select: { id: true } })) {
    return 'This email already has an account.';
  }
  const sent = await db.vCompanyApplication.findFirst({
    where: { contactEmail: email, adminStatus: { in: BLOCKING } },
    select: { id: true },
  });
  return sent ? 'We already have an application with this email.' : null;
}

export async function websiteTakenReason(url: string, db: Db = prisma): Promise<string | null> {
  const site = websiteKey(url);
  if (!site) return null;
  const contains = { contains: site.host, mode: 'insensitive' as const };
  const companies = await db.listedCompany.findMany({ where: { website: contains }, select: { website: true } });
  if (companies.some((c) => websiteKey(c.website)?.key === site.key)) return 'A company with this website is already listed.';
  const applications = await db.vCompanyApplication.findMany({
    where: { website: contains, adminStatus: { in: BLOCKING } },
    select: { website: true },
  });
  return applications.some((a) => websiteKey(a.website)?.key === site.key) ? 'We already have an application for this website.' : null;
}
