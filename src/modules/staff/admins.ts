/** Admin ar audit log: admin docs 01, A10-A15 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AuditLog, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { ApiError, notFoundError, parse } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { createInvite, endSessions, mailInvite, staffView } from './auth';
import { keyOf, mail, mailAdmins, offsetOf, page, permit, reasonField, reasonOf, record, stepUp, tableQuery } from './core';

export const adminsRouter = Router(); // /api/admin/admins
adminsRouter.use(permit('admin.manage'));

// A10
adminsRouter.get('/', async (req, res) => {
  const q = parse(tableQuery.extend({ status: z.enum(['active', 'suspended', 'invited']).optional() }), req.query);
  const where: Prisma.StaffUserWhereInput = { kind: 'admin', status: q.status };
  const [rows, total] = await Promise.all([
    prisma.staffUser.findMany({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], skip: offsetOf(q.cursor), take: q.limit }),
    prisma.staffUser.count({ where }),
  ]);
  res.json(page(await Promise.all(rows.map(staffView)), q, total));
});

export const emailField = z.string().trim().toLowerCase().pipe(z.email('Enter an email address.'));
export const emailInUse = () => new ApiError(409, 'email_in_use', 'This email already belongs to a staff account.');

// A11
adminsRouter.post('/invites', stepUp, async (req, res) => {
  const body = parse(z.object({ email: emailField, name: z.string().trim().min(1, 'Enter a name.').max(100) }), req.body);
  const { staff, invite } = await prisma.$transaction(async (tx) => {
    if (await tx.staffUser.findUnique({ where: { email: body.email } })) throw emailInUse();
    const staff = await tx.staffUser.create({ data: { kind: 'admin', name: body.name, email: body.email } });
    const invite = await createInvite(tx, staff.id, req.staff!.id);
    await record(tx, req, { action: 'admin.invite', entity: 'StaffUser', entityId: staff.id, label: staff.name });
    return { staff, invite };
  });
  mailInvite(staff, invite.token, "You're invited to Vestora admin");
  void mailAdmins('An admin was invited', `${req.staff!.name} invited ${staff.name} (${staff.email}).`);
  res.status(201).json({ email: staff.email, name: staff.name, expiresAt: iso(invite.expiresAt) });
});

// A12
adminsRouter.patch('/:id', stepUp, async (req, res) => {
  const body = parse(z.object({ status: z.enum(['active', 'suspended']), reason: reasonField }), req.body);
  const id = String(req.params.id);
  const updated = await prisma.$transaction(async (tx) => {
    // Duto admin eksathe onnojon-ke suspend korle "shesh admin" na haray
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('staff:admins'))`;
    const target = await tx.staffUser.findFirst({ where: { id, kind: 'admin' } });
    if (!target) throw notFoundError('This admin does not exist.');
    if (body.status === 'suspended') {
      if (target.id === req.staff!.id) throw new ApiError(422, 'cannot_suspend_self', "You can't suspend yourself.");
      const others = await tx.staffUser.count({ where: { kind: 'admin', status: 'active', id: { not: id } } });
      if (others === 0) throw new ApiError(422, 'last_admin', 'This is the last active admin.');
    }
    // Invite accept na kore thakle "active" kora jabe na
    const status = body.status === 'active' && !target.lastSignInAt ? 'invited' : body.status;
    const updated = await tx.staffUser.update({ where: { id }, data: { status } });
    if (body.status === 'suspended') await endSessions(tx, id);
    await record(tx, req, {
      action: body.status === 'suspended' ? 'admin.suspend' : 'admin.reactivate',
      entity: 'StaffUser',
      entityId: id,
      label: target.name,
      changes: [{ field: 'status', before: target.status, after: status }],
      reason: body.reason,
    });
    return updated;
  });
  void mailAdmins(`An admin was ${body.status === 'suspended' ? 'suspended' : 'reactivated'}`, `${req.staff!.name}: ${updated.name}.`);
  res.json(await staffView(updated));
});

// A13: admin ar company user dui-er jonno
adminsRouter.post('/:id/reset-2fa', stepUp, async (req, res) => {
  const reason = reasonOf(req);
  const id = String(req.params.id);
  const target = await prisma.staffUser.findUnique({ where: { id } });
  if (!target) throw notFoundError('This account does not exist.');
  await prisma.$transaction(async (tx) => {
    await tx.staffUser.update({ where: { id }, data: { totpSecret: null } });
    await endSessions(tx, id);
    await record(tx, req, { action: 'admin.reset_2fa', entity: 'StaffUser', entityId: id, label: target.name, companyId: target.companyId, reason });
  });
  void mail(target.email, 'Your two-step sign-in was reset', 'Your two-step sign-in was reset. Set it up again when you next sign in.');
  void mailAdmins('Two-step sign-in was reset', `${req.staff!.name} reset it for ${target.name}.`);
  res.status(204).end();
});

/* ------------------------------ A14, A15 ------------------------------ */

const auditQuery = tableQuery.extend({
  actorId: z.string().max(64).optional(),
  actorKind: z.enum(['admin', 'company_user', 'investor', 'system']).optional(),
  onBehalfOfId: z.string().max(64).optional(),
  companyId: z.string().max(64).optional(),
  action: z.string().max(60).optional(),
  entityType: z.string().max(60).optional(),
  entityId: z.string().max(100).optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  format: z.enum(['csv']).optional(),
});

function toEntry(e: AuditLog, names: Map<string, string>, forCompany: boolean) {
  // Ager admin route-er entry-te actorKind nai
  const kind = e.actorKind ?? (e.actorId ? (names.has(e.actorId) ? 'admin' : 'investor') : 'system');
  const hide = forCompany && kind === 'admin';
  return {
    id: e.id,
    at: iso(e.createdAt),
    actor: { kind, id: e.actorId ?? 'system', name: e.actorName ?? names.get(e.actorId ?? '') ?? (kind === 'system' ? 'System' : kind), onBehalfOf: e.onBehalfOf ?? null },
    action: e.action,
    entity: { type: e.entity, id: e.entityId, label: e.entityLabel },
    companyId: e.companyId,
    changes: e.changes ?? [],
    reason: e.reason ?? (e.meta as { reason?: string } | null)?.reason ?? null,
    ip: hide ? null : e.ip,
    device: hide ? null : e.device,
    requestId: e.requestId || null,
  };
}

const cell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  // Spreadsheet formula injection bondho
  return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};

export function sendCsv(res: Response, name: string, header: string[], rows: unknown[][]) {
  res.type('text/csv').attachment(name).send([header.join(','), ...rows.map((r) => r.map(cell).join(','))].join('\n'));
}

export async function sendAuditLog(req: Request, res: Response, companyId: string | null) {
  const q = parse(auditQuery, req.query);
  const where: Prisma.AuditLogWhereInput = {
    companyId: companyId ?? q.companyId,
    actorId: q.actorId,
    actorKind: q.actorKind,
    action: q.action ? { startsWith: q.action } : undefined,
    entity: q.entityType,
    entityId: q.entityId,
    createdAt: { gte: q.from ? new Date(q.from) : undefined, lte: q.to ? new Date(q.to) : undefined },
    ...(q.onBehalfOfId ? { onBehalfOf: { path: ['id'], equals: q.onBehalfOfId } } : {}),
  };
  const csv = q.format === 'csv';
  // Next page keyset (createdAt, id) < key: index-e shoja, O(log n + limit)
  const key = csv ? null : keyOf(q.cursor);
  const [rows, total] = await Promise.all([
    prisma.auditLog.findMany({
      where: key ? { AND: [where, { OR: [{ createdAt: { lt: key.at } }, { createdAt: key.at, id: { lt: key.id } }] }] } : where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: csv || key ? 0 : offsetOf(q.cursor),
      take: csv ? 10_000 : q.limit,
    }),
    prisma.auditLog.count({ where }),
  ]);
  const staff = await prisma.staffUser.findMany({ where: { id: { in: rows.flatMap((r) => r.actorId ?? []) } }, select: { id: true, name: true } });
  const names = new Map(staff.map((s) => [s.id, s.name]));
  const data = rows.map((r) => toEntry(r, names, companyId !== null));
  if (!csv) {
    const last = rows.at(-1);
    res.json(page(data, q, total, last && { at: last.createdAt, id: last.id }));
    return;
  }
  // S14: export-o audit hoy
  await record(prisma, req, { action: 'audit.export', entity: 'AuditLog', companyId });
  sendCsv(
    res,
    'audit-log.csv',
    ['at', 'actor', 'actorKind', 'action', 'entityType', 'entityId', 'entityLabel', 'changes', 'reason', 'ip'],
    data.map((e) => [e.at, e.actor.name, e.actor.kind, e.action, e.entity.type, e.entity.id, e.entity.label, e.changes, e.reason, e.ip]),
  );
}
