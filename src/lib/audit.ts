import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';

type Db = Prisma.TransactionClient | typeof prisma;

/** Admin/Moderator-er important action record kore. Transaction-er `tx` dile oi transaction-er sathe commit hoy. */
export async function audit(
  db: Db,
  e: { actorId?: string; action: string; entity: string; entityId?: string; meta?: Prisma.InputJsonValue; ip?: string },
) {
  await db.auditLog.create({
    data: { actorId: e.actorId, action: e.action, entity: e.entity, entityId: e.entityId, meta: e.meta, ip: e.ip },
  });
}
