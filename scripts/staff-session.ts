/** SHUDHU test: sign-in chhara ekta staff session. Login flow nijei e2e-admin.ts-e porikkha hoy. */
import { randomBytes } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { sha256 } from '../src/modules/vestora/core/format';

export async function staffSession(
  prisma: PrismaClient,
  staff: { name: string; kind?: 'admin' | 'company_user'; companyId?: string; companyRole?: 'owner' | 'member' },
) {
  const user = await prisma.staffUser.create({
    data: {
      kind: staff.kind ?? 'admin',
      name: staff.name,
      email: `${randomBytes(8).toString('hex')}@staff.test`,
      status: 'active',
      companyId: staff.companyId,
      companyRole: staff.companyRole,
    },
  });
  const token = randomBytes(32).toString('base64url');
  await prisma.staffSession.create({
    data: {
      staffId: user.id,
      portal: user.kind === 'admin' ? 'admin' : 'company',
      accessHash: sha256(token),
      accessExpiresAt: new Date(Date.now() + 3_600_000),
      stepUpHash: sha256('test-step-up'), // e2e call() /api/admin-e ei header pathay
      stepUpExpiresAt: new Date(Date.now() + 3_600_000),
      refreshHash: sha256(`${token}.refresh`),
    },
  });
  return { id: user.id, token };
}
