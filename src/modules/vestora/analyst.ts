/**
 * Analyst-er kaj (spec-e kono admin endpoint nai): invite pathano, KYC status, document review,
 * application tracker. `npm run vestora:admin` theke call hoy; pore admin panel banale eta-i reuse hobe.
 */
import type {
  PrismaClient,
  VApplicationStatus,
  VCompanyDocStatus,
  VCompanyDocType,
  VKycStatus,
  VTrackerStage,
} from '@prisma/client';
import { INVITE_TTL_DAYS, webUrl } from './config';
import { addSeconds, newId, newToken, sha256 } from './core/format';
import { sendEmail } from './core/notify';

type Analyst = { analystName?: string; analystEmail?: string };

async function applicationByReference(db: PrismaClient, reference: string) {
  const app = await db.vCompanyApplication.findUnique({ where: { reference } });
  if (!app) throw new Error(`Application ${reference} paoa jay ni`);
  return app;
}

/** Application accept for review: company record + one-time invite link */
export async function inviteCompany(db: PrismaClient, reference: string, analyst: Analyst = {}) {
  const app = await applicationByReference(db, reference);
  if (app.status === 'declined') throw new Error('Declined application-e invite jay na');
  const token = newToken();
  const expiresAt = addSeconds(new Date(), INVITE_TTL_DAYS * 86_400);

  await db.$transaction(async (tx) => {
    const company = await tx.vCompany.upsert({
      where: { country_registrationNumber: { country: app.country, registrationNumber: app.registrationNumber } },
      create: {
        id: newId('cmp'),
        name: app.companyName,
        country: app.country,
        registrationNumber: app.registrationNumber,
        website: app.website,
        sector: app.sector,
      },
      update: {},
    });
    await tx.vCompanyApplication.update({
      where: { id: app.id },
      data: {
        companyId: company.id,
        status: app.status === 'received' ? 'in_review' : app.status,
        ...analyst,
      },
    });
    // Ager unused invite batil
    await tx.vInvitation.deleteMany({ where: { applicationId: app.id, usedAt: null } });
    await tx.vInvitation.create({
      data: { id: newId('inv'), tokenHash: sha256(token), applicationId: app.id, email: app.contactEmail, expiresAt },
    });
  });

  const link = `${webUrl}/company/invite/${token}`;
  await sendEmail({
    to: app.contactEmail,
    subject: `Your Vestora company account (${app.reference})`,
    text: `Hello ${app.contactFullName},\n\nCreate your company account for ${app.companyName} here:\n${link}\n\nThe link works once and expires in ${INVITE_TTL_DAYS} days.`,
  });
  return { token, link, expiresAt, email: app.contactEmail };
}

export async function setKycStatus(db: PrismaClient, email: string, status: VKycStatus) {
  const r = await db.vUser.updateMany({ where: { email: email.toLowerCase() }, data: { kycStatus: status } });
  if (!r.count) throw new Error(`User ${email} paoa jay ni`);
}

export async function reviewDocument(
  db: PrismaClient,
  reference: string,
  type: VCompanyDocType,
  status: Extract<VCompanyDocStatus, 'accepted' | 'needs_changes'>,
  note?: string,
) {
  const app = await applicationByReference(db, reference);
  if (!app.companyId) throw new Error('Ei application-e ekhono company account nai');
  if (status === 'needs_changes' && !note) throw new Error('needs_changes dile --note lagbe');
  const r = await db.vCompanyDocument.updateMany({
    where: { companyId: app.companyId, type },
    data: { status, note: status === 'needs_changes' ? note : null, reviewedAt: new Date() },
  });
  if (!r.count) throw new Error(`${type} ekhono upload hoy ni`);
}

export type ApplicationUpdate = Analyst & {
  status?: VApplicationStatus;
  stage?: VTrackerStage;
  note?: string; // current/dewa stage-er note
  declineStage?: string;
  declineReason?: string;
  opportunitySlug?: string;
};

export async function updateApplication(db: PrismaClient, reference: string, u: ApplicationUpdate) {
  const app = await applicationByReference(db, reference);
  if (u.status === 'declined' && !(u.declineStage && u.declineReason)) {
    throw new Error('Decline korte --decline-stage ar --decline-reason lagbe (site kon stage ar keno seta bole)');
  }
  let opportunityId: string | undefined;
  if (u.opportunitySlug) {
    const o = await db.vOpportunity.findUnique({ where: { slug: u.opportunitySlug }, select: { id: true } });
    if (!o) throw new Error(`Opportunity ${u.opportunitySlug} paoa jay ni`);
    opportunityId = o.id;
  }
  const notes = { ...((app.stageNotes as Record<string, string> | null) ?? {}) };
  if (u.note) notes[u.stage ?? app.currentStage] = u.note;
  const decided = u.status === 'approved' || u.status === 'declined';

  return db.vCompanyApplication.update({
    where: { id: app.id },
    data: {
      status: u.status,
      currentStage: u.stage,
      stageNotes: notes,
      analystName: u.analystName,
      analystEmail: u.analystEmail,
      declineStage: u.declineStage,
      declineReason: u.declineReason,
      opportunityId,
      ...(decided ? { decidedAt: new Date() } : {}),
    },
  });
}
