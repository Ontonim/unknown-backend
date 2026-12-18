/**
 * Admin-er identity check review: docs/admin/backend-docs/05-investors-kyc.md, A75-A78.
 * Path `/api/admin/kyc` (admin API rule S1). Admin docs ekhono "Draft". Staff session diye chole (A1-A6).
 */
import { Router } from 'express';
import { z } from 'zod';
import type { KycStep, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { cacheDel, INBOX_CACHE_KEY } from '../../lib/cache';
import { audit } from '../../lib/audit';
import { cursorPageQuery, decodeCursor, pageOf } from '../../lib/pagination';
import { invalidateAuthUser, requireRole } from '../../middleware/auth';
import { onAccountStopped } from '../teams/service';
import { notify } from '../notifications/service';
import { ApiError, notFoundError, parse, validationError } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { signedUrl } from '../vestora/core/storage';
import { ageInYears } from './schema';
import { actorOf, permit, reasonOf } from '../staff/core';
import { toKycState } from './service';
import { inviteFromReferrer } from '../teams/commission';

const IMAGE_TTL_SEC = 5 * 60;

/** A78-er list. Reason investor hubohu dekhe */
export const REJECT_REASONS = [
  { reasonCode: 'document_blurry', reason: 'The photo of your ID is blurry.', redoStep: 'document' },
  { reasonCode: 'document_cut_off', reason: 'Part of your ID is cut off in the photo.', redoStep: 'document' },
  { reasonCode: 'document_expired', reason: 'Your ID has expired.', redoStep: 'document' },
  { reasonCode: 'selfie_unclear', reason: "Your selfie doesn't clearly show your face.", redoStep: 'selfie' },
  { reasonCode: 'name_mismatch', reason: "The name doesn't match your ID.", redoStep: 'personal' },
  { reasonCode: 'dob_mismatch', reason: "The date of birth doesn't match your ID.", redoStep: 'personal' },
  { reasonCode: 'address_incomplete', reason: 'We need a full address, including the postcode.', redoStep: 'address' },
] as const satisfies readonly { reasonCode: string; reason: string; redoStep: KycStep }[];

const emptyAsUndefined = (v: unknown) => (v === null || v === '' ? undefined : v);
const queueQuery = cursorPageQuery.extend({
  status: z.enum(['pending', 'approved', 'rejected']).default('pending'),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  // Search: naam, username, mobile ba investor id; filter: document ar desh
  q: z.preprocess(emptyAsUndefined, z.string().trim().max(100).optional()),
  documentType: z.preprocess(emptyAsUndefined, z.enum(['passport', 'national_id', 'driving_licence']).optional()),
  country: z.preprocess(emptyAsUndefined, z.string().trim().toUpperCase().length(2).optional()),
});
const queueCursor = z.object({ at: z.iso.datetime(), id: z.string() });
const idParam = z.object({ investorId: z.string().min(1).max(64) });

const rejectSchema = z.object({
  reasonCode: z.preprocess(emptyAsUndefined, z.enum(REJECT_REASONS.map((r) => r.reasonCode), { error: 'Unknown reason code.' }).optional()),
  reason: z.preprocess(emptyAsUndefined, z.string().trim().min(1).max(200, 'Use 200 characters or fewer.').optional()),
  redoStep: z.preprocess(emptyAsUndefined, z.enum(['personal', 'address', 'document', 'selfie'], { error: 'Unknown step.' }).optional()),
});
const approveSchema = z.object({ reason: z.preprocess(emptyAsUndefined, z.string().trim().max(500).optional()) });

async function review(investorId: string) {
  // Investor ar tar decision history ek shathe ana hoy
  const [user, entries] = await Promise.all([
    prisma.user.findUnique({ where: { id: investorId }, include: { kycCheck: true } }),
    prisma.auditLog.findMany({
      where: { entity: 'KycCheck', entityId: investorId, action: { in: ['kyc.approve', 'kyc.reject', 'kyc.revoke'] } },
      orderBy: { createdAt: 'asc' },
    }),
  ]);
  const check = user?.kycCheck;
  if (!user || !check) throw notFoundError('This investor has no identity check.');

  const image = (key: string | null, name: string) => {
    if (!key) return null;
    const link = signedUrl(key, `${name}${key.slice(key.lastIndexOf('.'))}`, { ttlSec: IMAGE_TTL_SEC, inline: true });
    return { url: link.url, expiresAt: iso(link.expiresAt) };
  };

  const actorIds = entries.map((e) => e.actorId).filter((id): id is string => !!id);
  const staff = actorIds.length === 0 ? [] : await prisma.staffUser.findMany({
    where: { id: { in: actorIds } },
    select: { id: true, name: true },
  });

  return {
    ...toKycState(user.kycStatus, check),
    images: {
      documentFront: image(check.documentFrontKey, 'document-front'),
      documentBack: image(check.documentBackKey, 'document-back'),
      selfie: image(check.selfieKey, 'selfie'),
    },
    documentNumber: null as string | null, // investor form-e document number neya hoy na
    ageYears: check.dateOfBirth ? ageInYears(check.dateOfBirth) : null,
    returnProductSlug: check.returnProductSlug,
    flags: [] as { code: string; message: string }[],
    history: entries.map((e) => ({
      status: e.action === 'kyc.approve' ? 'approved' : 'rejected',
      reason: (e.meta as { reason?: string | null } | null)?.reason ?? null,
      by: { kind: 'admin', id: e.actorId, name: staff.find((s) => s.id === e.actorId)?.name ?? 'Admin', onBehalfOf: null },
      at: iso(e.createdAt),
    })),
  };
}

/** Pending hole-i siddhanto neya jay; status, notification ar audit ek transaction-e */
async function decide(
  investorId: string,
  adminId: string,
  status: 'approved' | 'rejected',
  after: (tx: Prisma.TransactionClient) => Promise<void>,
) {
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.user.updateMany({ where: { id: investorId, kycStatus: 'pending' }, data: { kycStatus: status } });
    if (claimed.count !== 1) {
      const exists = await tx.user.findUnique({ where: { id: investorId }, select: { id: true } });
      if (!exists) throw notFoundError('This investor does not exist.');
      throw new ApiError(409, 'kyc_not_pending', 'This identity check is not waiting for review.');
    }
    await tx.kycCheck.update({ where: { userId: investorId }, data: { reviewedAt: new Date(), reviewedById: adminId } });
    await after(tx);
    if (status === 'approved') await inviteFromReferrer(tx, investorId); // 0025: je anlo-r team-e join-er invite
  });
  await Promise.all([invalidateAuthUser(investorId), cacheDel(INBOX_CACHE_KEY)]); // data room ar inbox badge shathe shathe
}

export const adminKycRouter = Router(); // /api/admin/kyc (staffAuth staffAdminRouter-e)
adminKycRouter.use(requireRole('ADMIN'), permit('kyc.review'));

// A75: queue, purono submit age
adminKycRouter.get('/', async (req, res) => {
  const q = parse(queueQuery, req.query);
  const has = (value: string) => ({ contains: value, mode: 'insensitive' as const });
  const digits = q.q?.replace(/[\s-]/g, '');
  const where: Prisma.KycCheckWhereInput = {
    submittedAt: { not: null },
    user: { kycStatus: q.status },
    ...(q.documentType ? { documentType: q.documentType } : {}),
    ...(q.country ? { country: q.country } : {}),
    ...(q.q
      ? {
          OR: [
            { userId: q.q },
            { fullName: has(q.q) },
            { user: { username: has(q.q.toLowerCase()) } },
            ...(digits && /^\+?\d{3,}$/.test(digits) ? [{ user: { mobile: { contains: digits.replace(/^0/, '') } } }] : []),
          ],
        }
      : {}),
  };
  const after = q.cursor ? decodeCursor(q.cursor, queueCursor) : null;
  const [rows, total] = await Promise.all([
    prisma.kycCheck.findMany({
      where: after
        ? { AND: [where, { OR: [{ submittedAt: { gt: new Date(after.at) } }, { submittedAt: new Date(after.at), userId: { gt: after.id } }] }] }
        : where,
      orderBy: [{ submittedAt: 'asc' }, { userId: 'asc' }],
      take: q.limit + 1,
    }),
    prisma.kycCheck.count({ where }),
  ]);
  const page = pageOf(rows, q.limit, (k) => ({ at: k.submittedAt!.toISOString(), id: k.userId }));
  res.json({
    data: page.data.map((k) => ({
      investorId: k.userId,
      fullName: k.fullName,
      country: k.country,
      documentType: k.documentType,
      submittedAt: iso(k.submittedAt!),
      waitingHours: Math.floor((Date.now() - k.submittedAt!.getTime()) / 3_600_000),
      flags: [] as string[],
    })),
    nextCursor: page.nextCursor,
    total,
  });
});

adminKycRouter.get('/reject-reasons', (_req, res) => {
  res.json(REJECT_REASONS);
});

// A76: photo-r link shoho; protibar audit
adminKycRouter.get('/:investorId', async (req, res) => {
  const { investorId } = parse(idParam, req.params);
  // Audit ar review ek shathe; audit shudhu check thakle (404-e photo dekhano hoy na, tai likhar kichu nei)
  const exists = prisma.kycCheck.findUnique({ where: { userId: investorId }, select: { userId: true } });
  const [body] = await Promise.all([
    review(investorId),
    exists.then((found) =>
      found ? audit(prisma, { actorId: req.auth!.id, action: 'kyc.view_images', entity: 'KycCheck', entityId: investorId, ip: req.ip }) : null,
    ),
  ]);
  res.json(body);
});

// A77
adminKycRouter.post('/:investorId/approve', async (req, res) => {
  const { investorId } = parse(idParam, req.params);
  const { reason } = parse(approveSchema, req.body);
  const adminId = req.auth!.id;
  await decide(investorId, adminId, 'approved', async (tx) => {
    const { returnProductSlug } = await tx.kycCheck.findUniqueOrThrow({ where: { userId: investorId } });
    await notify(tx, {
      userId: investorId,
      type: 'kyc_approved',
      title: 'Your identity check is approved',
      body: 'You can now add money and invest.',
      link: returnProductSlug ? { kind: 'product', id: returnProductSlug } : { kind: 'none' },
    });
    await audit(tx, { actorId: adminId, action: 'kyc.approve', entity: 'KycCheck', entityId: investorId, meta: { reason: reason ?? null }, ip: req.ip });
  });
  res.json(await review(investorId));
});

// A78: reasonCode, na hole nijer reason + redoStep
adminKycRouter.post('/:investorId/reject', async (req, res) => {
  const { investorId } = parse(idParam, req.params);
  const input = parse(rejectSchema, req.body);
  const preset = REJECT_REASONS.find((r) => r.reasonCode === input.reasonCode);
  const reason = preset?.reason ?? input.reason;
  const redoStep = preset?.redoStep ?? input.redoStep;
  if (!reason || !redoStep) {
    throw validationError({
      ...(reason ? {} : { reason: 'Choose a reason code or write a reason.' }),
      ...(redoStep ? {} : { redoStep: 'Choose the step to redo.' }),
    });
  }
  const adminId = req.auth!.id;
  await decide(investorId, adminId, 'rejected', async (tx) => {
    await tx.kycCheck.update({ where: { userId: investorId }, data: { rejectionReason: reason, redoStep } });
    await notify(tx, {
      userId: investorId,
      type: 'kyc_rejected',
      title: 'Check your identity details',
      body: 'Open your identity check to see what to redo.',
      link: { kind: 'kyc' },
    });
    await audit(tx, { actorId: adminId, action: 'kyc.reject', entity: 'KycCheck', entityId: investorId, meta: { reason, redoStep }, ip: req.ip });
  });
  res.json(await review(investorId));
});

// A79: approve kora check pore mittha pele: rejected + account freeze ek-i sathe. Notification nai
adminKycRouter.post('/:investorId/revoke', async (req, res) => {
  const { investorId } = parse(idParam, req.params);
  const reason = reasonOf(req);
  const adminId = req.auth!.id;
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.user.updateMany({
      where: { id: investorId, kycStatus: 'approved' },
      data: { kycStatus: 'rejected', accountStatus: 'frozen', frozen: { at: iso(new Date()), by: actorOf(req), reason } },
    });
    if (claimed.count !== 1) throw new ApiError(409, 'kyc_not_approved', 'This identity check is not approved.');
    await onAccountStopped(tx, investorId, 'frozen'); // team leader hole leadership onnojoner
    await tx.kycCheck.upsert({
      where: { userId: investorId },
      create: { userId: investorId, rejectionReason: 'We need your ID again.', redoStep: 'document' },
      update: { rejectionReason: 'We need your ID again.', redoStep: 'document', reviewedAt: new Date(), reviewedById: adminId },
    });
    await audit(tx, { actorId: adminId, action: 'kyc.revoke', entity: 'KycCheck', entityId: investorId, meta: { reason }, reason, ip: req.ip });
  });
  await Promise.all([invalidateAuthUser(investorId), cacheDel(INBOX_CACHE_KEY)]);
  res.json(await review(investorId));
});
