import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { acting } from './actAs';

type Db = Prisma.TransactionClient | typeof prisma;

export type AuditInput = {
  actorId?: string;
  action: string;
  entity: string;
  entityId?: string;
  meta?: Prisma.InputJsonValue;
  ip?: string;
  // admin docs 01 (AuditEntry): staff app-er action-e bhora hoy
  actorKind?: 'admin' | 'company_user' | 'investor' | 'system';
  actorName?: string;
  onBehalfOf?: Prisma.InputJsonValue;
  companyId?: string | null;
  entityLabel?: string;
  changes?: Prisma.InputJsonValue;
  reason?: string | null;
  device?: string;
  requestId?: string;
};

/** Admin/Moderator-er important action record kore. Transaction-er `tx` dile oi transaction-er sathe commit hoy. */
export async function audit(db: Db, e: AuditInput) {
  const admin = acting();
  const asInvestor =
    admin && e.actorId === admin.userId
      ? { actorId: admin.staffId, actorKind: 'admin' as const, actorName: admin.adminName, onBehalfOf: { kind: 'investor', id: admin.userId } }
      : {};
  await db.auditLog.create({ data: { ...e, ...asInvestor } });
}
