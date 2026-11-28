/**
 * Sob role-er TEST account banay (Vestora /v1 + purono /api) ar login tothyo
 * TEST_CREDENTIALS.local.md file-e lekhe (git-e jay na). Password terminal-e print hoy na.
 *
 *   npm run demo:accounts                      # shudhu localhost database
 *   npm run demo:accounts -- --allow-remote    # jene-shune remote (demo/test) database-e
 *
 * Abar chalaile ei demo account gulor password NOTUN hoy ar file abar lekha hoy.
 * Age `npm run vestora:seed` chalao (company-r live round demo opportunity-te jora hoy).
 */
import 'dotenv/config';
import { randomBytes, randomInt } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { PrismaClient, type Role, type VAccountType, type VKycStatus } from '@prisma/client';
import { hashPassword } from '../src/lib/password';
import { newId, newToken, sha256 } from '../src/modules/vestora/core/format';
import { webUrl } from '../src/modules/vestora/config';

const FILE = 'TEST_CREDENTIALS.local.md';
const INVITE_DAYS = 30; // demo invite-er meyad
const DAY = 86_400_000;

// Ek-i password rule duto API-tei pass kore (boro + chhoto haat, number, symbol)
const newPassword = () => `Vt-${randomBytes(9).toString('base64url')}${randomInt(10, 99)}!`;

const url = process.env.DATABASE_URL ?? '';
const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
const db = new PrismaClient();

/* ------------------------------- purono /api ------------------------------- */

const oldAccounts: { username: string; mobile: string; role: Role }[] = [
  { username: 'test_admin', mobile: '+8801700000001', role: 'ADMIN' },
  { username: 'test_moderator', mobile: '+8801700000002', role: 'MODERATOR' },
  { username: 'test_company', mobile: '+8801700000003', role: 'COMPANY' },
  { username: 'test_user', mobile: '+8801700000004', role: 'USER' },
];

async function seedOld() {
  const rows: string[] = [];
  for (const a of oldAccounts) {
    const password = newPassword();
    const passwordHash = await hashPassword(password);
    const existing = await db.user.findUnique({ where: { username: a.username } });
    if (existing) {
      await db.user.update({ where: { id: existing.id }, data: { passwordHash, status: 'ACTIVE' } });
      await db.refreshToken.deleteMany({ where: { userId: existing.id } });
    } else {
      await db.user.create({
        data: {
          publicId: String(randomInt(1_000_000_000, 10_000_000_000)),
          username: a.username,
          mobile: a.mobile,
          passwordHash,
          role: a.role,
          status: 'ACTIVE',
          mobileVerifiedAt: new Date(),
        },
      });
    }
    rows.push(`| ${a.role} | \`${a.username}\` | \`${password}\` |`);
  }
  return rows;
}

/* -------------------------------- Vestora /v1 -------------------------------- */

async function vestoraUser(u: {
  email: string;
  phone: string;
  accountType: VAccountType;
  fullName: string;
  entityName?: string;
  country: string;
  kycStatus: VKycStatus;
  companyId?: string;
}) {
  const password = newPassword();
  const now = new Date();
  const data = {
    ...u,
    passwordHash: await hashPassword(password),
    phoneVerifiedAt: now,
    termsAcceptedAt: now,
    termsVersion: 'demo',
  };
  const user = await db.vUser.upsert({
    where: { email: u.email },
    create: { id: newId('usr'), ...data },
    update: data,
  });
  await db.vSession.deleteMany({ where: { userId: user.id } });
  await db.vLoginAttempt.deleteMany({ where: { email: u.email } });
  return { email: u.email, password };
}

async function demoCompany(c: {
  reference: string;
  name: string;
  country: string;
  registrationNumber: string;
  contactEmail: string;
  contactPhone: string;
  opportunitySlug?: string;
}) {
  const company = await db.vCompany.upsert({
    where: { country_registrationNumber: { country: c.country, registrationNumber: c.registrationNumber } },
    create: {
      id: newId('cmp'),
      name: c.name,
      country: c.country,
      registrationNumber: c.registrationNumber,
      sector: 'agriculture',
    },
    update: {},
  });
  const opportunity = c.opportunitySlug
    ? await db.vOpportunity.findUnique({ where: { slug: c.opportunitySlug }, include: { application: true } })
    : null;
  if (c.opportunitySlug && !opportunity) throw new Error('Age `npm run vestora:seed` chalao.');
  // Onno application-e jora thakle chhere dey na
  const free = opportunity && (!opportunity.application || opportunity.application.reference === c.reference);

  const live = Boolean(c.opportunitySlug);
  const data = {
    companyName: c.name,
    country: c.country,
    registrationNumber: c.registrationNumber,
    sector: 'agriculture' as const,
    annualRevenueBand: '1m_5m',
    raiseBand: '1m_3m',
    contactFullName: 'Demo Founder',
    contactJobTitle: 'CEO',
    contactEmail: c.contactEmail,
    contactPhone: c.contactPhone,
    termsAcceptedAt: new Date(),
    termsVersion: 'demo',
    companyId: company.id,
    status: live ? ('approved' as const) : ('in_review' as const),
    currentStage: live ? ('live_round' as const) : ('diligence' as const),
    stageNotes: live ? {} : { diligence: 'Financial review in progress' },
    analystName: 'Demo Analyst',
    analystEmail: 'analyst@vestora.example',
    ...(free ? { opportunityId: opportunity.id } : {}),
  };
  const application = await db.vCompanyApplication.upsert({
    where: { reference: c.reference },
    create: { id: newId('app'), reference: c.reference, ...data },
    update: data,
  });

  // Checklist-e shob rokom status dekhanor jonno koyekta row
  const documents = [
    { type: 'certificate_of_incorporation' as const, status: 'accepted' as const, note: null },
    { type: 'audited_accounts' as const, status: 'needs_changes' as const, note: "FY24 is missing the auditor's signature page" },
    { type: 'bank_statements' as const, status: 'submitted' as const, note: null },
  ];
  for (const d of documents) {
    await db.vCompanyDocument.upsert({
      where: { companyId_type: { companyId: company.id, type: d.type } },
      create: {
        companyId: company.id,
        ...d,
        storageKey: `company/${company.id}/${d.type}-demo.pdf`,
        fileName: `${d.type}.pdf`,
        mimeType: 'application/pdf',
        sizeBytes: 1024,
      },
      update: { status: d.status, note: d.note },
    });
  }
  return { company, application };
}

/** Endpoint 16-17 test: ekbar-use invite */
async function demoInvite() {
  const reference = 'APP-DEMO-0003';
  const email = 'invited.founder@example.com';
  const existing = await db.vUser.findUnique({ where: { email } });
  const data = {
    companyName: 'Demo Invite Foods Ltd',
    country: 'BD',
    registrationNumber: 'DEMO-INV-003',
    sector: 'agriculture' as const,
    annualRevenueBand: 'under_1m',
    raiseBand: '250k_1m',
    contactFullName: 'Invited Founder',
    contactJobTitle: 'CEO',
    contactEmail: email,
    contactPhone: '+8801700000209',
    termsAcceptedAt: new Date(),
    termsVersion: 'demo',
    status: 'in_review' as const,
  };
  const company = await db.vCompany.upsert({
    where: { country_registrationNumber: { country: 'BD', registrationNumber: data.registrationNumber } },
    create: { id: newId('cmp'), name: data.companyName, country: 'BD', registrationNumber: data.registrationNumber, sector: 'agriculture' },
    update: {},
  });
  const application = await db.vCompanyApplication.upsert({
    where: { reference },
    create: { id: newId('app'), reference, ...data, companyId: company.id },
    update: { ...data, companyId: company.id },
  });
  await db.vInvitation.deleteMany({ where: { applicationId: application.id, usedAt: null } });
  if (existing) return null; // age keu accept kore account khule feleche
  const token = newToken();
  await db.vInvitation.create({
    data: {
      id: newId('inv'),
      tokenHash: sha256(token),
      applicationId: application.id,
      email,
      expiresAt: new Date(Date.now() + INVITE_DAYS * DAY),
    },
  });
  return { token, email };
}

async function main() {
  if (!local && !process.argv.includes('--allow-remote')) {
    console.error('DATABASE_URL localhost na. Remote demo database-e jene-shune chalate: --allow-remote');
    process.exit(1);
  }

  const live = await demoCompany({
    reference: 'APP-DEMO-0001',
    name: 'Northwind Agritech Ltd',
    country: 'KE',
    registrationNumber: 'DEMO-NW-001',
    contactEmail: 'company.live@example.com',
    contactPhone: '+8801700000204',
    opportunitySlug: 'northwind-agritech',
  });
  const review = await demoCompany({
    reference: 'APP-DEMO-0002',
    name: 'Demo Review Mills Ltd',
    country: 'BD',
    registrationNumber: 'DEMO-RV-002',
    contactEmail: 'company.review@example.com',
    contactPhone: '+8801700000205',
  });

  const accounts: [label: string, what: string, login: { email: string; password: string }][] = [
    [
      'Investor (KYC approved)',
      'Data room unlocked, document download hobe',
      await vestoraUser({ email: 'investor.approved@example.com', phone: '+8801700000201', accountType: 'individual', fullName: 'Approved Investor', country: 'BD', kycStatus: 'approved' }),
    ],
    [
      'Investor (KYC nai)',
      'Data room locked, download-e `kyc_required`',
      await vestoraUser({ email: 'investor.new@example.com', phone: '+8801700000202', accountType: 'individual', fullName: 'New Investor', country: 'BD', kycStatus: 'not_started' }),
    ],
    [
      'Institutional (KYC pending)',
      '`entityName` shoho investor',
      await vestoraUser({ email: 'institution@example.com', phone: '+8801700000203', accountType: 'institutional', fullName: 'Fund Manager', entityName: 'Demo Family Office', country: 'MY', kycStatus: 'pending' }),
    ],
    [
      'Company (live round)',
      '`/company/application` = live, `/company/round` data dey',
      await vestoraUser({ email: 'company.live@example.com', phone: '+8801700000204', accountType: 'company', fullName: 'Live Founder', entityName: live.company.name, country: 'KE', kycStatus: 'approved', companyId: live.company.id }),
    ],
    [
      'Company (review-te)',
      'Tracker = in_review, `/company/round` = 404, document upload test',
      await vestoraUser({ email: 'company.review@example.com', phone: '+8801700000205', accountType: 'company', fullName: 'Review Founder', entityName: review.company.name, country: 'BD', kycStatus: 'not_started', companyId: review.company.id }),
    ],
  ];
  const invite = await demoInvite();
  const old = await seedOld();

  const target = new URL(url);
  const text = [
    '# Test credentials',
    '',
    '> Ei file git-e jay na (`.gitignore`). GitHub-e ba public jaygay dio na.',
    '',
    `Database: \`${target.hostname}:${target.port || 5432}${target.pathname}\`  |  Banano: ${new Date().toISOString()}`,
    '',
    '## Vestora API (`/v1`): login email + password',
    '',
    '`POST /v1/auth/login` body: `{ "email": "...", "password": "...", "remember": true }`',
    '',
    '| Role | Email | Password | Ki test korbe |',
    '|---|---|---|---|',
    ...accounts.map(([label, what, a]) => `| ${label} | \`${a.email}\` | \`${a.password}\` | ${what} |`),
    '',
    'Vestora API-te admin role nai (spec-e nai). Analyst-er kaj: `npm run vestora:admin`.',
    '',
    '### Company invite (endpoint 16, 17)',
    '',
    ...(invite
      ? [
          `- Email: \`${invite.email}\``,
          `- Token: \`${invite.token}\``,
          `- Website link: ${webUrl}/company/invite/${invite.token}`,
          `- ${INVITE_DAYS} din meyad, ekbar-i use. Accept-er phone: \`+8801700000209\``,
        ]
      : ['Demo invite age-i accept kora hoyeche.']),
    '',
    '## Purono API (`/api`): login username + password',
    '',
    '`POST /api/auth/login` body: `{ "username": "...", "password": "..." }`',
    '',
    '| Role | Username | Password |',
    '|---|---|---|',
    ...old,
    '',
  ].join('\n');
  await writeFile(FILE, text, 'utf8');
  console.log(`Test account ready: ${accounts.length} Vestora + ${old.length} purono API. Login tothyo: ${FILE}`);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
