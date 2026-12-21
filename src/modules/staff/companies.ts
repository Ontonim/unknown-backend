/** Applications, company, profile, team: admin docs 02, A16-A28, A30-A33 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { Prisma, type ListedCompany, type ListedDocument, type StaffUser, type VCompanyApplication } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { invalidateCatalog } from '../browse/catalog';
import { ApiError, forbidden, notFoundError, parse, validationError } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { countryField } from '../vestora/core/validators';
import { emailField, emailInUse } from './admins';
import { createInvite, endSessions, mailInvite } from './auth';
import {
  actorOf, diff, mail, offsetOf, page, permit, reasonField, reasonOf, record, sortOf, tableQuery,
} from './core';
import { ownFiles, publicFileUrl } from './files';
import { LEGAL_STRUCTURES, SOCIALS, TRUST_CHECKS, trustOf } from './trust';

type Tx = Prisma.TransactionClient;

export const slugify = (name: string) =>
  name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'item';

export async function freeSlug(base: string, taken: (slug: string) => Promise<unknown>) {
  const root = slugify(base);
  for (let n = 1; ; n++) {
    const slug = n === 1 ? root : `${root}-${n}`;
    if (!(await taken(slug))) return slug;
  }
}

/* ------------------------------ applications ------------------------------ */

const applicationDto = (a: VCompanyApplication) => ({
  id: a.id,
  reference: a.reference,
  status: a.adminStatus,
  company: {
    name: a.companyName,
    country: a.country,
    registrationNumber: a.registrationNumber,
    website: a.website,
    sector: a.sector,
    annualRevenueBand: a.annualRevenueBand,
    raiseBand: a.raiseBand,
  },
  contact: { fullName: a.contactFullName, jobTitle: a.contactJobTitle, email: a.contactEmail, phone: a.contactPhone },
  receivedAt: iso(a.createdAt),
  decidedAt: a.adminDecidedAt && iso(a.adminDecidedAt),
  decidedBy: a.decidedBy,
  infoRequest: a.infoRequest,
  rejectionReason: a.rejectionReason,
  companyId: a.listedCompanyId,
  duplicateOfId: a.duplicateOfId,
});

const domainOf = (url: string | null) => {
  try {
    return url ? new URL(url).hostname.replace(/^www\./, '').toLowerCase() : null;
  } catch {
    return null;
  }
};

async function duplicatesOf(a: VCompanyApplication) {
  const domain = domainOf(a.website);
  const website = domain ? [{ website: { contains: domain, mode: 'insensitive' as const } }] : [];
  const [apps, companies, owner] = await Promise.all([
    prisma.vCompanyApplication.findMany({
      where: { id: { not: a.id }, OR: [{ registrationNumber: a.registrationNumber }, { contactEmail: a.contactEmail }, ...website] },
      take: 50,
    }),
    prisma.listedCompany.findMany({
      where: {
        id: a.listedCompanyId ? { not: a.listedCompanyId } : undefined,
        OR: [{ registrationNumber: { equals: a.registrationNumber, mode: 'insensitive' } }, ...website],
      },
      take: 50,
    }),
    prisma.staffUser.findUnique({ where: { email: a.contactEmail.toLowerCase() }, select: { companyId: true } }),
  ]);
  const ownerCompany =
    owner?.companyId && owner.companyId !== a.listedCompanyId && !companies.some((c) => c.id === owner.companyId)
      ? await prisma.listedCompany.findUnique({ where: { id: owner.companyId } })
      : null;

  const matched = (r: { registrationNumber: string | null; website: string | null }, email: boolean) =>
    [
      r.registrationNumber?.toUpperCase() === a.registrationNumber.toUpperCase() ? 'registrationNumber' : null,
      domain && domainOf(r.website) === domain ? 'website' : null,
      email ? 'contactEmail' : null,
    ].filter(Boolean) as string[];

  return [
    ...apps.map((o) => ({ kind: 'application', id: o.id, name: o.companyName, status: o.adminStatus, matchedOn: matched(o, o.contactEmail === a.contactEmail) })),
    ...[...companies, ...(ownerCompany ? [ownerCompany] : [])].map((c) => ({
      kind: 'company', id: c.id, name: c.name, status: c.status, matchedOn: matched(c, c.id === owner?.companyId),
    })),
  ].filter((d) => d.matchedOn.length);
}

async function findApplication(id: string) {
  const a = await prisma.vCompanyApplication.findUnique({ where: { id } });
  if (!a) throw notFoundError('This application does not exist.');
  return a;
}

/** Siddhanto ekbar-i: shudhu khola (received / waiting) application */
async function decideApplication(tx: Tx, id: string, data: Prisma.VCompanyApplicationUpdateManyMutationInput) {
  const claimed = await tx.vCompanyApplication.updateMany({
    where: { id, adminStatus: { in: ['received', 'waiting_for_company'] } },
    data,
  });
  if (claimed.count !== 1) throw new ApiError(409, 'already_decided', 'This application is already decided.');
}

export const adminApplicationsRouter = Router(); // /api/admin/applications
adminApplicationsRouter.use(permit('application.decide'));

// A16
adminApplicationsRouter.get('/', async (req, res) => {
  const q = parse(tableQuery.extend({ status: z.enum(['received', 'waiting_for_company', 'approved', 'rejected', 'duplicate']).optional() }), req.query);
  const like = q.q ? { contains: q.q, mode: 'insensitive' as const } : undefined;
  const where: Prisma.VCompanyApplicationWhereInput = {
    adminStatus: q.status,
    ...(like ? { OR: [{ companyName: like }, { registrationNumber: like }, { contactFullName: like }, { contactEmail: like }] } : {}),
  };
  const sort = sortOf(q.sort, ['receivedAt', 'name'], 'receivedAt');
  const orderBy = Object.entries(sort).map(([k, dir]) => ({ [k === 'name' ? 'companyName' : 'createdAt']: dir }));
  const [rows, total] = await Promise.all([
    prisma.vCompanyApplication.findMany({ where, orderBy: [...orderBy, { id: 'asc' }], skip: offsetOf(q.cursor), take: q.limit }),
    prisma.vCompanyApplication.count({ where }),
  ]);
  res.json(page(rows.map(applicationDto), q, total));
});

// A17
adminApplicationsRouter.get('/:id', async (req, res) => {
  const a = await findApplication(String(req.params.id));
  res.json({ ...applicationDto(a), duplicates: await duplicatesOf(a) });
});

const ownerBody = z.object({
  ownerEmail: emailField,
  ownerName: z.string().trim().min(1, 'Enter the owner name.').max(100),
  reason: reasonField.nullish(),
});

/** Company-te notun user, invite shoho */
async function inviteUser(tx: Tx, req: Request, companyId: string, email: string, name: string, companyRole: 'owner' | 'member') {
  if (await tx.staffUser.findUnique({ where: { email } })) throw emailInUse();
  const user = await tx.staffUser.create({ data: { kind: 'company_user', email, name, companyId, companyRole } });
  return { user, invite: await createInvite(tx, user.id, req.staff!.id) };
}

const inviteMail = (user: StaffUser, token: string, company: string) => mailInvite(user, token, `You're invited to manage ${company} on Vestora`);

// A18
adminApplicationsRouter.post('/:id/approve', async (req, res) => {
  const body = parse(ownerBody, req.body);
  const a = await findApplication(String(req.params.id));
  const slug = await freeSlug(a.companyName, (slug) => prisma.listedCompany.findUnique({ where: { slug }, select: { id: true } }));
  const result = await prisma.$transaction(async (tx) => {
    await decideApplication(tx, a.id, { adminStatus: 'approved', adminDecidedAt: new Date(), decidedBy: actorOf(req) });
    const company = await tx.listedCompany.create({
      data: {
        slug,
        name: a.companyName,
        category: a.sector,
        countries: [a.country],
        registrationNumber: a.registrationNumber,
        website: a.website,
        applicationId: a.id,
      },
    });
    await tx.vCompanyApplication.update({ where: { id: a.id }, data: { listedCompanyId: company.id } });
    const invited = await inviteUser(tx, req, company.id, body.ownerEmail, body.ownerName, 'owner');
    await record(tx, req, { action: 'application.approve', entity: 'Application', entityId: a.id, label: a.companyName, companyId: company.id, reason: body.reason });
    return { company, ...invited };
  });
  inviteMail(result.user, result.invite.token, result.company.name);
  res.json({ company: await companyAdminDto(result.company), invite: { email: result.user.email, expiresAt: iso(result.invite.expiresAt) } });
});

async function decideAndMail(
  req: Request,
  action: string,
  data: Prisma.VCompanyApplicationUpdateManyMutationInput,
  reason: string | null,
) {
  const a = await findApplication(String(req.params.id));
  await prisma.$transaction(async (tx) => {
    await decideApplication(tx, a.id, data);
    await record(tx, req, {
      action, entity: 'Application', entityId: a.id, label: a.companyName, reason,
      changes: [{ field: 'status', before: a.adminStatus, after: data.adminStatus }],
    });
  });
  return findApplication(a.id);
}

// A19
adminApplicationsRouter.post('/:id/request-info', async (req, res) => {
  const MESSAGE = 'Write 10 to 2,000 characters.';
  const { message } = parse(z.object({ message: z.string({ error: MESSAGE }).trim().min(10, MESSAGE).max(2000, MESSAGE) }), req.body);
  const a = await decideAndMail(
    req,
    'application.request_info',
    { adminStatus: 'waiting_for_company', infoRequest: { message, askedAt: iso(new Date()), answeredAt: null } },
    null,
  );
  void mail(a.contactEmail, `We need more information (${a.reference})`, `${message}\n\nSend the application again from the same email address.`);
  res.json(applicationDto(a));
});

// A20: reason company-r kache jay
adminApplicationsRouter.post('/:id/reject', async (req, res) => {
  const reason = reasonOf(req);
  const a = await decideAndMail(req, 'application.reject', { adminStatus: 'rejected', rejectionReason: reason, adminDecidedAt: new Date(), decidedBy: actorOf(req) }, reason);
  void mail(a.contactEmail, `Your application (${a.reference})`, reason);
  res.json(applicationDto(a));
});

// A21
adminApplicationsRouter.post('/:id/mark-duplicate', async (req, res) => {
  const { duplicateOfId } = parse(z.object({ duplicateOfId: z.string().min(1).max(100) }), req.body);
  const [other, company] = await Promise.all([
    prisma.vCompanyApplication.findUnique({ where: { id: duplicateOfId }, select: { id: true } }),
    prisma.listedCompany.findUnique({ where: { id: duplicateOfId }, select: { id: true } }),
  ]);
  if (duplicateOfId === req.params.id || (!other && !company)) throw validationError({ duplicateOfId: 'Choose the original application or company.' });
  const a = await decideAndMail(req, 'application.mark_duplicate', { adminStatus: 'duplicate', duplicateOfId, adminDecidedAt: new Date(), decidedBy: actorOf(req) }, null);
  res.json(applicationDto(a));
});

/* ------------------------------ companies --------------------------------- */

const companyDocsOrder: Prisma.ListedDocumentOrderByWithRelationInput[] = [{ sortOrder: 'asc' }, { id: 'asc' }];

async function profileOf(c: ListedCompany) {
  const documents = await prisma.listedDocument.findMany({ where: { companyId: c.id, productId: null }, orderBy: companyDocsOrder });
  return profileFrom(c, documents);
}

function profileFrom(c: ListedCompany, documents: ListedDocument[]) {
  return {
    id: c.id,
    slug: c.slug,
    verified: c.verified,
    name: c.name,
    logoFileId: c.logoFileId,
    logoUrl: c.logoUrl,
    category: c.category,
    countries: c.countries,
    foundedYear: c.foundedYear,
    employees: c.employees,
    about: c.about,
    salesChannels: c.salesChannels,
    valuationCents: c.valuationCents === null ? null : Number(c.valuationCents),
    documents: documents.map((d) => ({ fileId: d.fileId ?? d.id, title: d.title })),
    registrationNumber: c.registrationNumber,
    website: c.website,
    ...trustOf(c),
    createdAt: iso(c.createdAt),
  };
}

/**
 * `CompanyProfile` (A28): the profile plus how many products it lists and what they raised.
 * Onek company ek shathe: 3 query (`IN` / `GROUP BY companyId`), company proti 3 query-r bodole, tarpor Map join.
 */
async function companyProfileDtos(cs: ListedCompany[]) {
  const ids = cs.map((c) => c.id);
  if (!ids.length) return [];
  const [documents, counts, raised] = await Promise.all([
    prisma.listedDocument.findMany({ where: { companyId: { in: ids }, productId: null }, orderBy: companyDocsOrder }),
    prisma.listedProduct.groupBy({ by: ['companyId'], where: { companyId: { in: ids } }, _count: { _all: true } }),
    prisma.$queryRaw<{ companyId: string; cents: bigint }[]>`
      SELECT p."companyId", SUM(i."amountCents")::bigint AS cents
      FROM listed_investments i JOIN listed_products p ON p.id = i."productId"
      WHERE p."companyId" IN (${Prisma.join(ids)}) AND i.status <> 'cancelled'
      GROUP BY p."companyId"`,
  ]);
  const docsOf = new Map<string, ListedDocument[]>();
  for (const d of documents) {
    if (!d.companyId) continue;
    const list = docsOf.get(d.companyId);
    if (list) list.push(d);
    else docsOf.set(d.companyId, [d]);
  }
  const countOf = new Map(counts.map((r) => [r.companyId, r._count._all]));
  const raisedOf = new Map(raised.map((r) => [r.companyId, r.cents]));
  return cs.map((c) => ({
    ...profileFrom(c, docsOf.get(c.id) ?? []),
    productCount: countOf.get(c.id) ?? 0,
    raisedCents: Number(raisedOf.get(c.id) ?? 0n),
  }));
}

const companyProfileDto = async (c: ListedCompany) => (await companyProfileDtos([c]))[0]!;

export async function companyAdminDtos(cs: ListedCompany[]) {
  const profiles = await companyProfileDtos(cs);
  return cs.map((c, i) => ({
    ...profiles[i]!,
    status: c.status,
    applicationId: c.applicationId,
    suspendedAt: c.suspendedAt && iso(c.suspendedAt),
    suspensionReason: c.suspensionReason,
  }));
}

export const companyAdminDto = async (c: ListedCompany) => (await companyAdminDtos([c]))[0]!;

async function findCompany(id: string) {
  const c = await prisma.listedCompany.findUnique({ where: { id } });
  if (!c) throw notFoundError('This company does not exist.');
  return c;
}

const text = (max: number) => z.string().trim().max(max);
const webUrl = z.url({ protocol: /^https?$/, error: 'Enter a full web address, starting with https://' }).max(300);
const profileFields = z.object({
  name: text(120).min(2, 'Enter the company name.'),
  logoFileId: z.string().max(100).nullable(),
  category: text(60).min(2, 'Choose a category.'),
  countries: z.array(countryField).max(30),
  foundedYear: z.number().int().min(1800).max(2100).nullable(),
  employees: z.number().int().min(0).max(10_000_000).nullable(),
  about: text(5000),
  salesChannels: z.array(text(60).min(1)).max(20),
  valuationCents: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
  website: z.url({ protocol: /^https?$/, error: 'Enter a full web address.' }).max(300).nullable(),
  documents: z.array(z.object({ fileId: z.string().max(100), title: text(120).min(1, 'Name the document.') })).max(20),
  // trust profile
  legalName: text(160).nullable(),
  tagline: text(140).nullable(),
  legalStructure: z.enum(LEGAL_STRUCTURES, { error: 'Choose a legal structure.' }).nullable(),
  tradeLicenseNumber: text(64).nullable(),
  taxId: text(64).nullable(),
  address: z.object({
    line: text(200).nullable(),
    city: text(80).nullable(),
    postalCode: text(20).nullable(),
    country: countryField.nullable(),
  }),
  contactEmail: z.email('Enter an email address, like hello@company.com.').max(254).nullable(),
  contactPhone: z.string().trim().regex(/^\+?[0-9][0-9 ()-]{6,19}$/, 'Enter the number with its country code, like +8801712345678.').nullable(),
  socialLinks: z.object(Object.fromEntries(SOCIALS.map((k) => [k, webUrl.optional()])) as Record<(typeof SOCIALS)[number], z.ZodOptional<typeof webUrl>>),
  leaders: z.array(z.object({ name: text(100).min(1, 'Enter a name.'), role: text(80).min(1, 'Enter a role.'), linkedinUrl: webUrl.nullable() })).max(12),
  certifications: z.array(text(80).min(1)).max(20),
  annualRevenueCents: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
  auditor: text(120).nullable(),
  bankName: text(120).nullable(),
});
const adminOnlyFields = z.object({
  verified: z.boolean(),
  slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use small letters, numbers and dashes.').max(60),
  registrationNumber: text(64).min(2).nullable(),
  trustChecks: z.array(z.enum(TRUST_CHECKS)).max(TRUST_CHECKS.length),
});
const profilePatch = profileFields.partial();
const adminPatch = profileFields.extend(adminOnlyFields.shape).partial();
type CompanyPatch = z.output<typeof adminPatch>;

/** logo, document ar slug check kore Prisma data banay; `documents` alada lekha hoy */
async function writeProfile(tx: Tx, companyId: string, input: CompanyPatch) {
  const { documents, logoFileId, slug, valuationCents, annualRevenueCents, address, socialLinks, leaders, trustChecks, ...rest } = input;
  const data: Prisma.ListedCompanyUpdateInput = { ...rest };
  if (annualRevenueCents !== undefined) data.annualRevenueCents = annualRevenueCents === null ? null : BigInt(annualRevenueCents);
  if (address) {
    data.addressLine = address.line;
    data.city = address.city;
    data.postalCode = address.postalCode;
    data.hqCountry = address.country;
  }
  if (socialLinks) data.socialLinks = Object.fromEntries(Object.entries(socialLinks).filter(([, v]) => v));
  if (leaders) data.leaders = leaders;
  if (trustChecks) data.trustChecks = [...new Set(trustChecks)];
  if (slug !== undefined) {
    if (await tx.listedCompany.findFirst({ where: { slug, id: { not: companyId } }, select: { id: true } })) {
      throw validationError({ slug: 'Another company uses this address.' });
    }
    data.slug = slug;
  }
  if (valuationCents !== undefined) data.valuationCents = valuationCents === null ? null : BigInt(valuationCents);
  if (logoFileId !== undefined) {
    if (logoFileId) await ownFiles(companyId, [logoFileId], 'logo', 'logoFileId');
    data.logoFileId = logoFileId;
    data.logoUrl = logoFileId ? publicFileUrl(logoFileId) : null;
  }
  if (documents) {
    const existing = await tx.listedDocument.findMany({ where: { companyId, productId: null } });
    const old = new Map(existing.map((d) => [d.fileId ?? d.id, d]));
    const fresh = documents.filter((d) => !old.has(d.fileId));
    const files = await ownFiles(companyId, fresh.map((d) => d.fileId), 'document', 'documents');
    await tx.listedDocument.deleteMany({ where: { companyId, productId: null, id: { notIn: documents.flatMap((d) => old.get(d.fileId)?.id ?? []) } } });
    for (const [sortOrder, d] of documents.entries()) {
      const kept = old.get(d.fileId);
      if (kept) await tx.listedDocument.update({ where: { id: kept.id }, data: { title: d.title, sortOrder } });
      else {
        const f = files.get(d.fileId)!;
        await tx.listedDocument.create({
          data: { companyId, title: d.title, type: 'pdf', sizeBytes: f.sizeBytes, storageKey: f.storageKey, sortOrder, fileId: f.id },
        });
      }
    }
  }
  return tx.listedCompany.update({ where: { id: companyId }, data });
}

async function updateCompany(req: Request, companyId: string, input: CompanyPatch, action: string, reason: string | null) {
  const before = await findCompany(companyId);
  const beforeProfile = await profileOf(before);
  const updated = await prisma.$transaction(async (tx) => {
    const updated = await writeProfile(tx, companyId, input);
    const changes = diff(beforeProfile, input);
    if (changes.length) {
      await record(tx, req, { action, entity: 'Company', entityId: companyId, label: updated.name, companyId, changes, reason });
    }
    return updated;
  });
  invalidateCatalog();
  return updated;
}

export const adminCompaniesStaffRouter = Router(); // /api/admin/companies
adminCompaniesStaffRouter.use(permit('company.manage'));

// A22
adminCompaniesStaffRouter.get('/', async (req, res) => {
  const q = parse(tableQuery.extend({ status: z.enum(['active', 'suspended']).optional() }), req.query);
  const like = q.q ? { contains: q.q, mode: 'insensitive' as const } : undefined;
  const where: Prisma.ListedCompanyWhereInput = {
    status: q.status,
    ...(like ? { OR: [{ name: like }, { registrationNumber: like }, { slug: like }] } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.listedCompany.findMany({
      where,
      orderBy: [sortOf(q.sort, ['name', 'createdAt'], 'name'), { id: 'asc' }],
      skip: offsetOf(q.cursor),
      take: q.limit,
    }),
    prisma.listedCompany.count({ where }),
  ]);
  res.json(page(await companyAdminDtos(rows), q, total));
});

// A23
adminCompaniesStaffRouter.post('/', async (req, res) => {
  const body = parse(
    profileFields.partial().required({ name: true, category: true }).extend(adminOnlyFields.partial().shape).extend(ownerBody.shape),
    req.body,
  );
  const { ownerEmail, ownerName, reason, slug: wanted, ...fields } = body;
  const slug = await freeSlug(wanted ?? fields.name, (slug) => prisma.listedCompany.findUnique({ where: { slug }, select: { id: true } }));
  const result = await prisma.$transaction(async (tx) => {
    const created = await tx.listedCompany.create({ data: { slug, name: fields.name, category: fields.category } });
    // Notun company-r ekhono kono file nei: logo/document pore PATCH-e
    const company = await writeProfile(tx, created.id, fields);
    const invited = await inviteUser(tx, req, company.id, ownerEmail, ownerName, 'owner');
    await record(tx, req, { action: 'company.create', entity: 'Company', entityId: company.id, label: company.name, companyId: company.id, reason });
    return { company, ...invited };
  });
  invalidateCatalog();
  inviteMail(result.user, result.invite.token, result.company.name);
  res.status(201).json({ company: await companyAdminDto(result.company), invite: { email: result.user.email, expiresAt: iso(result.invite.expiresAt) } });
});

// A24
adminCompaniesStaffRouter.get('/:id', async (req, res) => {
  res.json(await companyAdminDto(await findCompany(String(req.params.id))));
});

// A25
adminCompaniesStaffRouter.patch('/:id', async (req, res) => {
  const { reason, ...input } = parse(adminPatch.extend({ reason: reasonField.nullish() }), req.body);
  res.json(await companyAdminDto(await updateCompany(req, String(req.params.id), input, 'company.profile.edit', reason ?? null)));
});

// A26
for (const [path, status] of [['suspend', 'suspended'], ['reactivate', 'active']] as const) {
  adminCompaniesStaffRouter.post(`/:id/${path}`, async (req, res) => {
    const reason = reasonOf(req);
    const c = await findCompany(String(req.params.id));
    const updated = await prisma.$transaction(async (tx) => {
      const updated = await tx.listedCompany.update({
        where: { id: c.id },
        data: {
          status,
          suspendedAt: status === 'suspended' ? (c.suspendedAt ?? new Date()) : null,
          suspensionReason: status === 'suspended' ? reason : null,
        },
      });
      if (status === 'suspended') {
        const users = await tx.staffUser.findMany({ where: { companyId: c.id }, select: { id: true } });
        await endSessions(tx, users.map((u) => u.id));
      }
      await record(tx, req, {
        action: `company.${path}`, entity: 'Company', entityId: c.id, label: c.name, companyId: c.id, reason,
        changes: [{ field: 'status', before: c.status, after: status }],
      });
      return updated;
    });
    res.json(await companyAdminDto(updated));
  });
}

// A27
adminCompaniesStaffRouter.post('/:id/owner', async (req, res) => {
  const body = parse(z.object({ email: emailField, name: z.string().trim().min(1, 'Enter a name.').max(100), reason: reasonField }), req.body);
  const c = await findCompany(String(req.params.id));
  const result = await prisma.$transaction(async (tx) => {
    const existing = await tx.staffUser.findUnique({ where: { email: body.email } });
    let user: StaffUser;
    let token: string | null = null;
    let expiresAt: Date | null = null;
    if (existing) {
      if (existing.companyId !== c.id) throw emailInUse();
      user = await tx.staffUser.update({ where: { id: existing.id }, data: { companyRole: 'owner' } });
      if (user.status === 'invited') ({ token, expiresAt } = await createInvite(tx, user.id, req.staff!.id));
    } else {
      const invited = await inviteUser(tx, req, c.id, body.email, body.name, 'owner');
      user = invited.user;
      ({ token, expiresAt } = invited.invite);
    }
    await record(tx, req, { action: 'company.set_owner', entity: 'StaffUser', entityId: user.id, label: user.name, companyId: c.id, reason: body.reason });
    return { user, token, expiresAt };
  });
  if (result.token) inviteMail(result.user, result.token, c.name);
  else void mail(result.user.email, `You are now an owner of ${c.name}`, `You are now an owner of ${c.name}.`);
  res.status(201).json({ email: result.user.email, expiresAt: result.expiresAt && iso(result.expiresAt) });
});

/* ------------------------------ A28: company profile ---------------------- */

export const companyProfileRouter = Router(); // /api/company/profile

companyProfileRouter.get('/', async (req, res) => {
  res.json(await companyProfileDto(await findCompany(req.company!.id)));
});

companyProfileRouter.patch('/', permit('company.profile.edit'), async (req, res) => {
  const body = req.body ?? {};
  if (req.staff!.kind !== 'admin' && Object.keys(adminOnlyFields.shape).some((k) => k in body)) {
    throw forbidden('Only an admin can change that.');
  }
  const { reason, ...input } = parse((req.staff!.kind === 'admin' ? adminPatch : profilePatch).extend({ reason: reasonField.nullish() }), body);
  res.json(await companyProfileDto(await updateCompany(req, req.company!.id, input, 'company.profile.edit', reason ?? null)));
});

/* ------------------------------ A30-A33: team ----------------------------- */

const memberDto = (u: StaffUser) => ({
  userId: u.id,
  name: u.name,
  email: u.email,
  role: u.companyRole,
  status: u.status,
  lastSignInAt: u.lastSignInAt && iso(u.lastSignInAt),
  invitedAt: iso(u.invitedAt),
});

export const companyTeamRouter = Router(); // /api/company/team

companyTeamRouter.get('/', async (req, res) => {
  const users = await prisma.staffUser.findMany({ where: { companyId: req.company!.id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  res.json(users.map(memberDto));
});

const roleField = z.enum(['owner', 'member'], { error: 'Choose owner or member.' });

// A31
companyTeamRouter.post('/invites', permit('company.team.manage'), async (req, res) => {
  const body = parse(z.object({ email: emailField, name: z.string().trim().min(1, 'Enter a name.').max(100), role: roleField }), req.body);
  const company = req.company!;
  const { user, invite } = await prisma.$transaction(async (tx) => {
    const result = await inviteUser(tx, req, company.id, body.email, body.name, body.role);
    await record(tx, req, { action: 'team.invite', entity: 'StaffUser', entityId: result.user.id, label: result.user.name });
    return result;
  });
  inviteMail(user, invite.token, company.name);
  res.status(201).json(memberDto(user));
});

/** Onno company-r user = 404. Owner shunno hote parbe na (lock diye) */
async function teamChange(req: Request, work: (tx: Tx, user: StaffUser) => Promise<StaffUser | null>) {
  const companyId = req.company!.id;
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`staff:team:${companyId}`}))`;
    const user = await tx.staffUser.findFirst({ where: { id: String(req.params.userId), companyId } });
    if (!user) throw notFoundError('This team member does not exist.');
    return work(tx, user);
  });
}

async function assertNotLastOwner(tx: Tx, user: StaffUser) {
  if (user.companyRole !== 'owner') return;
  const others = await tx.staffUser.count({
    where: { companyId: user.companyId, companyRole: 'owner', status: { not: 'suspended' }, id: { not: user.id } },
  });
  if (others === 0) throw new ApiError(422, 'last_owner', 'A company needs at least one owner.');
}

// A32
companyTeamRouter.patch('/:userId', permit('company.team.manage'), async (req, res) => {
  const { role } = parse(z.object({ role: roleField }), req.body);
  const updated = await teamChange(req, async (tx, user) => {
    if (role === user.companyRole) return user;
    if (role === 'member') await assertNotLastOwner(tx, user);
    const updated = await tx.staffUser.update({ where: { id: user.id }, data: { companyRole: role } });
    await record(tx, req, {
      action: 'team.role', entity: 'StaffUser', entityId: user.id, label: user.name,
      changes: [{ field: 'role', before: user.companyRole, after: role }],
    });
    return updated;
  });
  res.json(memberDto(updated!));
});

// A33: account mochhe jay (audit-e naam thake), session shathe shathe shesh
companyTeamRouter.delete('/:userId', permit('company.team.manage'), async (req, res) => {
  await teamChange(req, async (tx, user) => {
    if (user.id === req.staff!.id) throw new ApiError(422, 'cannot_remove_self', "You can't remove yourself.");
    await assertNotLastOwner(tx, user);
    await record(tx, req, { action: 'team.remove', entity: 'StaffUser', entityId: user.id, label: user.name });
    await tx.staffUser.delete({ where: { id: user.id } }); // session, token cascade
    return null;
  });
  res.status(204).end();
});
