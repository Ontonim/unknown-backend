import type { VUser } from '@prisma/client';
import { iso } from '../core/format';

/** GET /me er user object (login ar OTP verify-o eta-i return kore) */
export const toUserResponse = (u: VUser) => ({
  user: {
    id: u.id,
    accountType: u.accountType,
    fullName: u.fullName,
    entityName: u.entityName,
    email: u.email,
    emailVerified: u.emailVerifiedAt !== null,
    phone: u.phone,
    phoneVerified: u.phoneVerifiedAt !== null,
    country: u.country,
    kycStatus: u.kycStatus,
    createdAt: iso(u.createdAt),
    ...(u.accountType === 'company' ? { companyId: u.companyId } : {}),
  },
});
