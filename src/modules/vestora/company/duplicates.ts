/**
 * Company application-er email ar website age theke ache kina: live check (form) ar submit duto-i ei niyom.
 * SQL tukro (emailChecks, siteChecks) ar message banano (emailReason, siteReason) ek jaygay, tai duita path-e same.
 * Big O (0029 index-er por): email O(log N) B-tree, website trigram GIN ~O(log N + k), k = host mile emon row.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../../lib/prisma';
import { sqlUtc } from '../core/format';

/** Rejected / duplicate application atkay na; "waiting_for_company" ek-i email theke abar pathano jay */
const BLOCKING = Prisma.join(['received', 'approved']);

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

type EmailFlags = { staffEmail: boolean; appEmail: boolean };
type SiteCandidates = { listedSites: string[]; appSites: string[] };

const emailChecks = (email: string) => Prisma.sql`
  EXISTS (SELECT 1 FROM "staff_users" WHERE "email" = ${email}) AS "staffEmail",
  EXISTS (SELECT 1 FROM "vestora_company_applications"
          WHERE "contactEmail" = ${email} AND "adminStatus" IN (${BLOCKING})) AS "appEmail"`;

/** Host thake emon website (candidate); ashol mil JS-e websiteKey diye. pattern null = website nai, khali list */
const siteChecks = (pattern: string | null) => Prisma.sql`
  ARRAY(SELECT "website" FROM "listed_companies" WHERE "website" ILIKE ${pattern}) AS "listedSites",
  ARRAY(SELECT "website" FROM "vestora_company_applications"
        WHERE "website" ILIKE ${pattern} AND "adminStatus" IN (${BLOCKING})) AS "appSites"`;

/** `ILIKE '%host%'`: host-er \, %, _ literal (wildcard na) */
const hostPattern = (host: string) => `%${host.replace(/[\\%_]/g, '\\$&')}%`;

const emailReason = (f: EmailFlags): string | null => {
  if (f.staffEmail) return 'This email already has an account.';
  return f.appEmail ? 'We already have an application with this email.' : null;
};

/** O(k): candidate-gulo ekbar kore */
const siteReason = (key: string, s: SiteCandidates): string | null => {
  const same = (url: string) => websiteKey(url)?.key === key;
  if (s.listedSites.some(same)) return 'A company with this website is already listed.';
  return s.appSites.some(same) ? 'We already have an application for this website.' : null;
};

/** Atkale karon, na hole null. 1 RTT */
export async function emailTakenReason(email: string): Promise<string | null> {
  const [flags] = await prisma.$queryRaw<EmailFlags[]>`SELECT ${emailChecks(email)}`;
  return emailReason(flags!);
}

/** Atkale karon, na hole null. 1 RTT */
export async function websiteTakenReason(url: string): Promise<string | null> {
  const site = websiteKey(url);
  if (!site) return null;
  const [found] = await prisma.$queryRaw<SiteCandidates[]>`SELECT ${siteChecks(hostPattern(site.host))}`;
  return siteReason(site.key, found!);
}

export type ApplicationConflicts = {
  /** Admin "aro tothyo" cheyechilo: ei email-er shesh waiting_for_company application */
  waiting: { id: string; infoRequest: Prisma.JsonValue | null } | null;
  /** Ek-i country + registration number `since`-er pore */
  recent: boolean;
  emailReason: string | null;
  websiteReason: string | null;
};

type ConflictRow = EmailFlags &
  SiteCandidates & { waitingId: string | null; waitingInfo: Prisma.JsonValue | null; recent: boolean };

/** Submit-er shob duplicate check ek query-te (1 RTT, lock-er bhitore) */
export async function applicationConflicts(
  tx: Prisma.TransactionClient,
  a: { email: string; country: string; registrationNumber: string; website: string | null; since: Date },
): Promise<ApplicationConflicts> {
  const site = websiteKey(a.website);
  const [row] = await tx.$queryRaw<ConflictRow[]>`
    SELECT w."id" AS "waitingId", w."infoRequest" AS "waitingInfo",
      EXISTS (SELECT 1 FROM "vestora_company_applications"
              WHERE "country" = ${a.country} AND "registrationNumber" = ${a.registrationNumber}
                AND "createdAt" > ${sqlUtc(a.since)}) AS "recent",
      ${emailChecks(a.email)},
      ${siteChecks(site ? hostPattern(site.host) : null)}
    FROM (SELECT 1) AS one
    LEFT JOIN LATERAL (
      SELECT "id", "infoRequest" FROM "vestora_company_applications"
      WHERE "contactEmail" = ${a.email} AND "adminStatus" = 'waiting_for_company'
      ORDER BY "createdAt" DESC LIMIT 1
    ) AS w ON true`;
  const r = row!;
  return {
    waiting: r.waitingId ? { id: r.waitingId, infoRequest: r.waitingInfo } : null,
    recent: r.recent,
    emailReason: emailReason(r),
    websiteReason: site ? siteReason(site.key, r) : null,
  };
}
