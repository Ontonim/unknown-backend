import { Router, type Request, type RequestHandler } from 'express';
import { prisma } from '../../lib/prisma';
import { logger } from '../../lib/logger';
import { audience, publish } from '../../lib/live';
import { authenticate, requireRole } from '../../middleware/auth';
import { staffAuth } from '../staff/core';
import { openStream } from './stream';

/* --------------------------------- streams -------------------------------- */

/** GET /api/stream/me/events: investor-er nijer event ar market (client-er /api/live/me/events) */
export const investorLiveRouter = Router();
investorLiveRouter.get('/me/events', authenticate, requireRole('USER'), (req, res) => {
  openStream(req, res, [audience.investor(req.auth!.id), audience.market]);
});

/**
 * GET /api/staff/live/events: admin pay shob (staff + market), company user pay
 * nijer company ar market. Admin company hoye kaj korle (`Act-As-Company`) oi company-r-o.
 */
export const staffLiveRouter = Router();
staffLiveRouter.get('/events', staffAuth, (req, res) => {
  const s = req.staff!;
  const acting = s.kind === 'admin' ? req.get('act-as-company') : null;
  const rooms =
    s.kind === 'admin'
      ? [audience.staff, audience.market, ...(acting ? [audience.company(acting)] : [])]
      : [audience.market, ...(s.companyId ? [audience.company(s.companyId)] : [])];
  openStream(req, res, rooms);
});

/* ------------------------------ after a change ----------------------------- */

const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Sign-in, OTP ar stream nije: ekhane kono data bodlay na je onno keu dekhe */
const QUIET = [/^\/api\/auth(\/|$)/, /^\/api\/staff(\/|$)/, /^\/api\/stream(\/|$)/, /^\/api\/webhooks(\/|$)/, /^\/api\/legacy(\/|$)/, /^\/v1(\/|$)/];

/** Ei topic-gulo shudhu malik ar admin-er: market-e jay na */
const PRIVATE = new Set([
  'me', 'wallet', 'withdrawals', 'deposits', 'withdrawal-addresses', 'kyc', 'notifications', 'statements',
  'admins', 'audit-log', 'messages', 'inbox', 'act-as', 'investors', 'treasury', 'team', 'teams', 'files', 'funding', 'dashboard',
]);

/** "/api/admin/products/abc/approve" -> topic "products", productId "abc" */
export function describe(path: string): { topic: string; productId?: string } {
  const parts = path.split('?')[0]!.split('/').filter(Boolean);
  const at = parts[1] === 'admin' || parts[1] === 'company' ? 2 : 1;
  const topic = (parts[at] === 'test' ? parts[at + 1] : parts[at]) ?? 'data';
  const i = parts.indexOf('products');
  const productId = i >= 0 ? parts[i + 1] : undefined;
  return { topic, ...(productId ? { productId } : {}) };
}

const first = (re: RegExp, path: string) => re.exec(path)?.[1];

/** Admin-er kaj kon investor-ke chhuyeche (tar wallet/investment screen-o shathe shathe bodlabe) */
export async function investorsTouched(path: string, body: unknown): Promise<string[]> {
  const b = (body ?? {}) as Record<string, unknown>;
  const direct = first(/^\/api\/admin\/(?:test\/)?(?:investors|kyc)\/([^/]+)/, path);
  if (direct) return [direct];
  if (/^\/api\/admin\/withdrawals\/approve-batch/.test(path) && Array.isArray(b.ids)) {
    const rows = await prisma.cryptoWithdrawal.findMany({ where: { id: { in: b.ids.map(String).slice(0, 200) } }, select: { userId: true } });
    return rows.map((r) => r.userId);
  }
  const withdrawal = first(/^\/api\/admin\/(?:test\/)?withdrawals\/([^/]+)/, path);
  if (withdrawal) return [(await prisma.cryptoWithdrawal.findUnique({ where: { id: withdrawal }, select: { userId: true } }))?.userId].filter(Boolean) as string[];
  const investment = first(/^\/api\/admin\/(?:test\/)?investments\/([^/]+)/, path);
  if (investment) return [(await prisma.listedInvestment.findUnique({ where: { id: investment }, select: { userId: true } }))?.userId].filter(Boolean) as string[];
  if (/^\/api\/admin\/deposits\/match/.test(path) && typeof b.investorId === 'string') return [b.investorId];
  const deposit = first(/^\/api\/admin\/deposits\/([^/]+)/, path);
  if (deposit) return [(await prisma.walletTransaction.findUnique({ where: { id: deposit }, select: { userId: true } }))?.userId].filter(Boolean) as string[];
  return [];
}

/** Ke ke ei change-ta jante chay */
export async function audiencesFor(req: Pick<Request, 'originalUrl' | 'body' | 'staff' | 'company' | 'auth'>): Promise<{ rooms: string[]; topic: string; productId?: string }> {
  const path = req.originalUrl;
  const { topic, productId } = describe(path);
  const rooms: string[] = [audience.staff];
  if (!PRIVATE.has(topic)) rooms.push(audience.market);
  if (req.staff) {
    if (req.company) rooms.push(audience.company(req.company.id));
    else if (req.staff.companyId) rooms.push(audience.company(req.staff.companyId));
    if (req.staff.kind === 'admin') for (const id of await investorsTouched(path, req.body)) rooms.push(audience.investor(id));
  } else if (req.auth?.role === 'USER') {
    rooms.push(audience.investor(req.auth.id));
  }
  return { rooms, topic, ...(productId ? { productId } : {}) };
}

/** Notun investor (register, mobile verify): shudhu admin-er Overview jane */
const SIGNUPS = /^\/api\/auth\/(register|otp\/verify)(\?|$)/;

/**
 * Protiti shofol write-er (POST/PUT/PATCH/DELETE, status < 400) response jawar por
 * live shongket pathay. Handler-gulo response-er age-i commit kore, tai screen
 * abar porle notun data pay. Kono vul hole shudhu log: request-er kichu hoy na.
 */
export const liveAfterWrite: RequestHandler = (req, res, next) => {
  if (req.method === 'POST' && SIGNUPS.test(req.originalUrl)) {
    res.on('finish', () => {
      if (res.statusCode < 400) publish([audience.staff], 'signups');
    });
    return next();
  }
  if (!WRITES.has(req.method) || QUIET.some((re) => re.test(req.originalUrl))) return next();
  res.on('finish', () => {
    if (res.statusCode >= 400) return;
    audiencesFor(req)
      .then(({ rooms, topic, productId }) => publish(rooms, topic, productId))
      .catch((err) => logger.warn({ err, path: req.originalUrl }, 'live event failed'));
  });
  next();
};
