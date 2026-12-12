/**
 * Identity check (docs/backend-docs/03-identity-check.md).
 *  - Status EKMATRO `User.kycStatus`-e; tothyo `KycCheck`-e.
 *  - Save/submit shudhu `not_started` ba `rejected`-e (na hole 409 kyc_locked). Check ar write ek transaction-e,
 *    user row lock kore, tai submit-er sathe sathe asha save pore kichu bodlate pare na.
 */
import type { KycCheck, KycStatus, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { cacheDel, INBOX_CACHE_KEY } from '../../lib/cache';
import { invalidateAuthUser } from '../../middleware/auth';
import { ApiError } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';

type Tx = Prisma.TransactionClient;
const EDITABLE: KycStatus[] = ['not_started', 'rejected'];

export const kycLocked = () =>
  new ApiError(409, 'kyc_locked', "Your identity check can't be changed while it is being reviewed or after approval.");

const dateOnly = (d: Date) => d.toISOString().slice(0, 10);
const when = (d: Date | null | undefined) => (d ? iso(d) : null);

/** API-r `KycState`: prottek field shobsomoy; step na hole null. Photo ba file key kokhono jay na. */
export function toKycState(status: KycStatus, k: KycCheck | null) {
  return {
    status,
    rejection: status === 'rejected' && k?.rejectionReason && k.redoStep ? { reason: k.rejectionReason, redoStep: k.redoStep } : null,
    personal:
      k?.fullName && k.dateOfBirth && k.nationality
        ? { fullName: k.fullName, dateOfBirth: dateOnly(k.dateOfBirth), nationality: k.nationality }
        : null,
    address:
      k?.line1 && k.city && k.postcode && k.country
        ? { line1: k.line1, line2: k.line2, city: k.city, postcode: k.postcode, country: k.country }
        : null,
    document: k?.documentType && k.documentUploadedAt ? { type: k.documentType, uploadedAt: iso(k.documentUploadedAt) } : null,
    selfie: k?.selfieKey && k.selfieUploadedAt ? { uploadedAt: iso(k.selfieUploadedAt) } : null,
    submittedAt: when(k?.submittedAt),
    reviewedAt: when(k?.reviewedAt),
  };
}

export async function getKycState(userId: string) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { kycStatus: true, kycCheck: true },
  });
  return toKycState(user.kycStatus, user.kycCheck);
}

/** Early check: file save korar age. Asol check `editKyc`-er bhitore. */
export async function assertEditable(userId: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { kycStatus: true } });
  if (!EDITABLE.includes(user.kycStatus)) throw kycLocked();
}

/**
 * User row lock kore (editable hole) `work` chalay. Lock-er UPDATE ek-i query-te
 * status-o ferot dey, tai porer state banate abar user porte hoy na.
 */
async function whileEditable<T>(userId: string, work: (tx: Tx, status: KycStatus) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    const [locked] = await tx.user.updateManyAndReturn({
      where: { id: userId, kycStatus: { in: EDITABLE } },
      data: { updatedAt: new Date() },
      select: { kycStatus: true },
    });
    if (!locked) throw kycLocked();
    return work(tx, locked.kycStatus);
  });
}

type StepData = Omit<Prisma.KycCheckUncheckedCreateInput, 'userId'>;

/** Ei field gulo bodlale purono photo muchte hoy, tai shudhu tokhon-i age-r row pori */
const PHOTO_FIELDS = ['documentFrontKey', 'documentBackKey', 'selfieKey'] as const;

/**
 * Ek ta step save. `replaced` = ei save-er age-r row (purono photo muchte; text step-e null).
 * State save-er row theke-i bane: transaction-er pore ar kono query nai.
 */
export async function saveStep(userId: string, data: StepData) {
  const touchesPhotos = PHOTO_FIELDS.some((f) => f in data);
  return whileEditable(userId, async (tx, status) => {
    const replaced = touchesPhotos ? await tx.kycCheck.findUnique({ where: { userId } }) : null;
    const row = await tx.kycCheck.upsert({ where: { userId }, create: { userId, ...data }, update: data });
    return { replaced, state: toKycState(status, row) };
  });
}

export async function submitKyc(userId: string, returnProductSlug: string | null) {
  const row = await whileEditable(userId, async (tx) => {
    const check = await tx.kycCheck.findUnique({ where: { userId } });
    const state = toKycState('not_started', check);
    if (!state.personal || !state.address || !state.document || !state.selfie) {
      throw new ApiError(422, 'kyc_incomplete', 'Finish every step before you send your identity check.');
    }
    const [updated] = await Promise.all([
      tx.kycCheck.update({
        where: { userId },
        data: { submittedAt: new Date(), reviewedAt: null, reviewedById: null, rejectionReason: null, redoStep: null, returnProductSlug },
      }),
      tx.user.update({ where: { id: userId }, data: { kycStatus: 'pending' } }),
    ]);
    return updated;
  });
  await invalidateAuthUser(userId);
  await cacheDel(INBOX_CACHE_KEY); // admin-er menu badge-e shathe shathe
  return toKycState('pending', row);
}
