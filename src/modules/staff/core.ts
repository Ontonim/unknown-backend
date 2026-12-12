/**
 * Staff app-er common jinish (admin docs 00): permission, step-up, reason, act-as company, audit, list.
 */
import type { Request, RequestHandler } from 'express';
import type { Prisma, StaffUser } from '@prisma/client';
import { z } from 'zod';
import { env, demoMode } from '../../config/env';
import { audit } from '../../lib/audit';
import { prisma } from '../../lib/prisma';
import { ApiError, forbidden, notFoundError, parse } from '../vestora/core/errors';
import { iso, sha256 } from '../vestora/core/format';
import { sendEmailSafely } from '../vestora/core/notify';

export const ACCESS_MS = 15 * 60_000;
export const IDLE_MS = 30 * 60_000;
export const MAX_SESSION_MS = 12 * 3_600_000;
export const STEP_UP_MS = 5 * 60_000;

const MEMBER = ['product.create', 'product.edit_draft', 'sales.write', 'content.write'];
const OWNER = [...MEMBER, 'company.profile.edit', 'company.team.manage', 'product.submit', 'campaign.pause', 'campaign.request', 'company.audit.read', 'company.funding.read'];

export const permissionsOf = (s: { kind: string; companyRole: string | null }): string[] =>
  s.kind === 'admin' ? ['*'] : s.companyRole === 'owner' ? OWNER : MEMBER;

export type Staff = StaffUser & { permissions: string[]; sessionId: string };
export type ActingCompany = { id: string; name: string; status: string };

declare module 'express-serve-static-core' {
  interface Request {
    staff?: Staff;
    company?: ActingCompany;
  }
}

export type Actor = {
  kind: 'admin' | 'company_user' | 'system';
  id: string;
  name: string;
  onBehalfOf: { kind: 'company'; id: string; name: string } | null;
};

export const actorOf = (req: Request): Actor => {
  const s = req.staff!;
  const acting = s.kind === 'admin' && req.company ? { kind: 'company' as const, id: req.company.id, name: req.company.name } : null;
  return { kind: s.kind as 'admin' | 'company_user', id: s.id, name: s.name, onBehalfOf: acting };
};

export const systemActor = (job: string): Actor => ({ kind: 'system', id: job, name: 'System', onBehalfOf: null });

/** Admin (nijer naame ba company-r hoye): company-r "request" lage emon kaj shorashori hoy */
export const isAdmin = (req: Request) => req.staff!.kind === 'admin';

const unauthenticated = () => new ApiError(401, 'unauthenticated', 'Please sign in to continue.');

/** Staff token. Investor token ekhane kaj kore na (S2), ulto-tao na. */
export const staffAuth: RequestHandler = async (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  const token = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '')?.[1];
  if (!token) throw unauthenticated();
  const session = await prisma.staffSession.findUnique({ where: { accessHash: sha256(token) }, include: { staff: true } });
  const now = Date.now();
  if (
    !session ||
    session.revokedAt ||
    session.accessExpiresAt.getTime() <= now ||
    now - session.lastActiveAt.getTime() > IDLE_MS ||
    now - session.createdAt.getTime() > MAX_SESSION_MS ||
    session.staff.status !== 'active'
  ) {
    throw unauthenticated();
  }
  if (now - session.lastActiveAt.getTime() > 60_000) {
    // Request-ke ataka na: shudhu idle timeout-er jonno, minute-e ekbar
    void prisma.staffSession.update({ where: { id: session.id }, data: { lastActiveAt: new Date() } }).catch(() => {});
  }
  req.staff = { ...session.staff, permissions: permissionsOf(session.staff), sessionId: session.id };
  next();
};

/** `/admin/*`: shudhu admin. `req.auth` ager admin handler-der jonno (actorId, idempotency) */
export const adminOnly: RequestHandler = (req, _res, next) => {
  const s = req.staff!;
  if (s.kind !== 'admin') throw forbidden();
  req.auth = { id: s.id, publicId: '', username: s.name, role: 'ADMIN', status: 'ACTIVE', kycStatus: 'not_started' };
  next();
};

/**
 * `/company/*` (S3, S8): company id shobshomoy session theke. Admin hole `Act-As-Company` header lage.
 * Suspended company: porte pare, kono write na.
 */
export const companyContext: RequestHandler = async (req, _res, next) => {
  const s = req.staff!;
  const header = req.get('act-as-company');
  if (s.kind === 'admin' && !header) {
    throw new ApiError(422, 'act_as_company_required', 'Choose a company to act as.');
  }
  const id = s.kind === 'admin' ? header! : s.companyId;
  const company = id ? await prisma.listedCompany.findUnique({ where: { id }, select: { id: true, name: true, status: true } }) : null;
  if (!company) throw notFoundError('We could not find that company.');
  req.company = company;
  req.auth = { id: s.id, publicId: '', username: s.name, role: 'COMPANY', status: 'ACTIVE', kycStatus: 'not_started' };
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && company.status === 'suspended') {
    throw new ApiError(403, 'company_suspended', `${company.name} is suspended. You can view, not change.`);
  }
  next();
};

export const can = (req: Request, permission: string) => req.staff!.permissions.includes('*') || req.staff!.permissions.includes(permission);

export const permit =
  (permission: string): RequestHandler =>
  (req, _res, next) => {
    if (!can(req, permission)) throw forbidden();
    next();
  };

const stepUpRequired = () => new ApiError(403, 'step_up_required', 'Enter your authenticator code to continue.');

/** S5: A6-er token, ei session-er, 5 minute */
export async function assertStepUp(req: Request) {
  const token = req.get('step-up-token');
  if (!token) throw stepUpRequired();
  const found = await prisma.staffSession.findFirst({
    where: { id: req.staff!.sessionId, stepUpHash: sha256(token), stepUpExpiresAt: { gt: new Date() } },
    select: { id: true },
  });
  if (!found) throw stepUpRequired();
}
export const stepUp: RequestHandler = async (req, _res, next) => {
  await assertStepUp(req);
  next();
};

const REASON = 'Write the reason (up to 500 characters).';
export const reasonField = z.string({ error: REASON }).trim().min(1, REASON).max(500, REASON);
export const reasonOf = (req: Request) => parse(z.object({ reason: reasonField }), req.body ?? {}).reason;

export type Change = { field: string; before: unknown; after: unknown };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export const diff = (before: Record<string, unknown>, after: Record<string, unknown>): Change[] =>
  Object.keys(after)
    .filter((k) => after[k] !== undefined && !same(before[k] ?? null, after[k]))
    .map((field) => ({ field, before: before[field] ?? null, after: after[field] ?? null }));

type Db = Prisma.TransactionClient | typeof prisma;
type Entry = {
  action: string;
  entity: string;
  entityId?: string;
  label?: string;
  companyId?: string | null;
  changes?: Change[];
  reason?: string | null;
};

/** S7: change-er sathe ek-i `tx`-e. `req` na dile system */
export async function record(db: Db, req: Request | null, e: Entry, actor: Actor = req?.staff ? actorOf(req) : systemActor('system')) {
  await audit(db, {
    actorId: actor.id,
    actorKind: actor.kind,
    actorName: actor.name,
    onBehalfOf: actor.onBehalfOf ?? undefined,
    action: e.action,
    entity: e.entity,
    entityId: e.entityId,
    entityLabel: e.label,
    companyId: e.companyId ?? req?.company?.id ?? null,
    changes: JSON.parse(JSON.stringify(e.changes ?? [])),
    reason: e.reason ?? null,
    ip: req?.ip,
    device: req?.get('user-agent')?.slice(0, 200),
    requestId: req ? String((req as { id?: unknown }).id ?? '') : undefined,
  });
}

/** S13: `?cursor=&limit=&sort=` (default 25, max 100) */
export const tableQuery = z.object({
  cursor: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  sort: z.string().max(40).optional(),
  q: z.string().trim().max(100).optional(),
});

export const offsetOf = (cursor: string | undefined) => {
  const n = cursor ? Number(Buffer.from(cursor, 'base64url').toString()) : 0;
  return Number.isInteger(n) && n >= 0 ? n : 0;
};

const cursorAt = (offset: number) => Buffer.from(String(offset)).toString('base64url');

/** Ek page: porer ar ager page-er cursor, ar ei page koto number theke shuru (admin table-e "26–50 of 312"). */
export function page<T>(rows: T[], q: { cursor?: string; limit?: number }, total: number) {
  const offset = offsetOf(q.cursor);
  const next = offset + rows.length;
  const size = q.limit ?? (rows.length || 25);
  const prev = offset > 0 ? Math.max(0, offset - size) : null;
  return {
    data: rows,
    nextCursor: next < total && rows.length ? cursorAt(next) : null,
    prevCursor: prev === null ? null : cursorAt(prev),
    offset,
    total,
  };
}

/** `sort=-name` -> { name: 'desc' }; ojana naam hole default */
export function sortOf(sort: string | undefined, allowed: string[], fallback: string) {
  const raw = sort && allowed.includes(sort.replace(/^-/, '')) ? sort : fallback;
  return { [raw.replace(/^-/, '')]: raw.startsWith('-') ? ('desc' as const) : ('asc' as const) };
}

export const appUrl = (portal: 'admin' | 'company') => (portal === 'admin' ? env.ADMIN_APP_URL : env.COMPANY_APP_URL);

export const mail = (to: string, subject: string, text: string) => sendEmailSafely({ to, subject, text: `${text}\n\nVestora` });

/** Doc 08: shob admin-ke (admin email bondho kora jay na) */
export async function mailAdmins(subject: string, text: string) {
  const admins = await prisma.staffUser.findMany({ where: { kind: 'admin', status: 'active' }, select: { email: true } });
  await Promise.all(admins.map((a) => mail(a.email, subject, text)));
}

export async function mailOwners(companyId: string, subject: string, text: string) {
  const owners = await prisma.staffUser.findMany({ where: { companyId, companyRole: 'owner', status: 'active' }, select: { email: true } });
  await Promise.all(owners.map((o) => mail(o.email, subject, text)));
}

export const staffDto = (s: StaffUser, company: { id: string; slug: string; name: string; status: string } | null) => ({
  id: s.id,
  kind: s.kind,
  name: s.name,
  email: s.email,
  status: s.status,
  companyRole: s.companyRole,
  company,
  permissions: permissionsOf(s),
  lastSignInAt: s.lastSignInAt && iso(s.lastSignInAt),
  createdAt: iso(s.createdAt),
  environment: demoMode ? 'test' : 'production',
});
