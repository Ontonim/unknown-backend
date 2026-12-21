/** Investor (admin docs 05: A67-A74, A80, A82; docs 06: A93, A96; test A107) */
import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { Prisma, type User } from '@prisma/client';
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import { CURRENCY, centsToNumber } from '../../lib/cents';
import { clockNow } from '../../lib/clock';
import { runIdempotent } from '../../lib/idempotency';

import { invalidateAuthUser } from '../../middleware/auth';
import { onAccountStopped } from '../teams/service';
import { endActAs } from '../auth/actAs';
import { endSessions } from '../auth/sessions';
import { sendSecurityCode } from '../auth/codes';
import { deviceName } from '../auth/sessions';
import { AVAILABLE, post, RESERVE } from '../invest/ledger';
import { portfolioSummary, RUNNING } from '../invest/dto';
import { toAddress } from '../investor-wallet/addresses';
import { adjustWallet, newReference } from '../investor-wallet/core';
import { notify } from '../notifications/service';
import { ApiError, notFoundError, parse, validationError } from '../vestora/core/errors';
import { iso, sha256 } from '../vestora/core/format';
import { investorWalletSummary } from '../wallet/summary';
import { actorOf, diff, offsetOf, page, permit, reasonField, reasonOf, record, stepUp, tableQuery } from './core';
import { inviteFromReferrer } from '../teams/commission';

const ACT_AS_TOKEN_MS = 60_000;

const idParam = z.object({ id: z.string().min(1).max(64) });
export async function findInvestor(id: string) {
  const user = await prisma.user.findFirst({ where: { id, role: 'USER' }, include: { kycCheck: true } });
  if (!user) throw notFoundError('This investor does not exist.');
  return user;
}
type Investor = Awaited<ReturnType<typeof findInvestor>>;

const maskPhone = (m: string) => `${m.slice(0, 4)} •••• •••${m.slice(-3)}`;
const maskEmail = (e: string) => `${e.slice(0, 1)}••••${e.slice(e.indexOf('@'))}`;

const rowOf = (u: Investor, total: bigint) => ({
  id: u.id,
  fullName: u.kycCheck?.fullName ?? u.username,
  username: u.username,
  phoneMasked: maskPhone(u.mobile),
  emailMasked: u.email ? maskEmail(u.email) : null,
  country: u.country ?? u.kycCheck?.country ?? null,
  status: u.accountStatus,
  kycStatus: u.kycStatus,
  currency: CURRENCY,
  totalCents: centsToNumber(total),
  joinedAt: iso(u.createdAt),
  lastSeenAt: (u.lastSeenAt ?? u.lastLoginAt) && iso((u.lastSeenAt ?? u.lastLoginAt)!),
});

/**
 * Shob query ek shathe: investor khoja, wallet, portfolio ar count gulo kono tar jonno opekkha kore na,
 * tai DB-te ek round-trip-er shomoy lage (age 3-4 ta por por chilo). `found` dile sheta-i use hoy.
 */
async function investorAdmin(id: string, found?: Promise<Investor>) {
  const [u, wallet, portfolio, investments, deposits, withdrawals, openActAs] = await Promise.all([
    found ?? findInvestor(id),
    investorWalletSummary(id),
    clockNow().then((now) => portfolioSummary(id, now)),
    prisma.listedInvestment.count({ where: { userId: id } }),
    prisma.walletTransaction.count({ where: { userId: id, type: 'deposit' } }),
    prisma.cryptoWithdrawal.count({ where: { userId: id, confirmedAt: { not: null } } }),
    prisma.actAsSession.count({ where: { userId: id, endedAt: null, endsAt: { gt: new Date() } } }),
  ]);
  const k = u.kycCheck;
  return {
    ...rowOf(u, BigInt(wallet.totalCents)),
    phone: u.mobile,
    email: u.email,
    address: k?.line1 ? { line1: k.line1, line2: k.line2, city: k.city, postcode: k.postcode, country: k.country } : null,
    dateOfBirth: k?.dateOfBirth?.toISOString().slice(0, 10) ?? null,
    twoFactorEnabled: u.twoFactorEnabled,
    wallet,
    portfolio,
    frozen: u.accountStatus === 'frozen' ? u.frozen : null,
    // Document number neya hoy na, tai duplicate flag ekhono ber kora jay na
    flags: [] as { code: string; message: string }[],
    counts: { investments, deposits, withdrawals, openActAsSessions: openActAs },
  };
}

export const adminInvestorsRouter = Router(); // /api/admin/investors

const listQuery = tableQuery.extend({
  status: z.enum(['active', 'frozen', 'closed']).optional(),
  kycStatus: z.enum(['not_started', 'pending', 'approved', 'rejected']).optional(),
  country: z.string().length(2).optional(),
});

// List-e wallet shathe-i ane: balance-er jonno alada query lage na
const listInclude = { kycCheck: true, investorWallet: true } as const;
type ListUser = Prisma.UserGetPayload<{ include: typeof listInclude }>;
const walletTotal = (w: ListUser['investorWallet']) => (w ? w.availableCents + w.lockedLowRiskCents + w.inHighRiskCents + w.pendingCents : 0n);

// A67
adminInvestorsRouter.get('/', permit('investor.read'), async (req, res) => {
  const q = parse(listQuery, req.query);
  const has = (value: string) => ({ contains: value, mode: 'insensitive' as const });
  const where: Prisma.UserWhereInput = {
    role: 'USER',
    ...(q.status ? { accountStatus: q.status } : {}),
    ...(q.kycStatus ? { kycStatus: q.kycStatus } : {}),
    ...(q.country ? { OR: [{ country: q.country }, { country: null, kycCheck: { country: q.country } }] } : {}),
    ...(q.q
      ? {
          AND: {
            OR: [
              { id: q.q },
              { publicId: q.q },
              { username: has(q.q) },
              { mobile: has(q.q) },
              { email: has(q.q) },
              { kycCheck: { fullName: has(q.q) } },
              { depositAddresses: { some: { address: { equals: q.q, mode: 'insensitive' } } } },
              { walletTxns: { some: { txHash: { equals: q.q, mode: 'insensitive' } } } },
            ],
          },
        }
      : {}),
  };
  const sort = q.sort?.replace(/^-/, '');
  const dir = q.sort?.startsWith('-') ? ('desc' as const) : ('asc' as const);
  const skip = offsetOf(q.cursor);
  let total: number;
  let users: ListUser[];
  if (sort === 'totalCents') {
    // Balance alada table-e: filter-er id-gulo DB-te wallet-er sathe JOIN kore sort ar page (ORDER BY ... LIMIT),
    // shob user-er balance JS-e ene sort O(U log U)-er bodole. Wallet nai = 0
    const all = await prisma.user.findMany({ where, select: { id: true } });
    total = all.length;
    const ids = (
      await prisma.$queryRaw<{ id: string }[]>`
        SELECT u.id FROM unnest(${all.map((u) => u.id)}::text[]) AS u(id)
        LEFT JOIN investor_wallets w ON w."userId" = u.id
        ORDER BY COALESCE(w."availableCents" + w."lockedLowRiskCents" + w."inHighRiskCents" + w."pendingCents", 0) ${Prisma.raw(dir === 'asc' ? 'ASC' : 'DESC')}, u.id ASC
        OFFSET ${skip} LIMIT ${q.limit}`
    ).map((r) => r.id);
    const found = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, include: listInclude })).map((u) => [u.id, u]));
    users = ids.map((id) => found.get(id)!);
  } else {
    [total, users] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        include: listInclude,
        orderBy: [sort === 'name' ? { username: dir } : { createdAt: sort === 'joinedAt' ? dir : 'desc' }, { id: 'asc' }],
        skip,
        take: q.limit,
      }),
    ]);
  }
  res.json(page(users.map((u) => rowOf(u, walletTotal(u.investorWallet))), q, total));
});

// A68: puro phone/email, tai audit
adminInvestorsRouter.get('/:id', permit('investor.read'), async (req, res) => {
  const { id } = parse(idParam, req.params);
  const found = findInvestor(id);
  // Audit ar data ek shathe: investor paoa gelei view likha hoy, baki query-r jonno opekkha na kore
  const [body] = await Promise.all([
    investorAdmin(id, found),
    found.then((u) => record(prisma, req, { action: 'investor.view', entity: 'User', entityId: id, label: u.kycCheck?.fullName ?? u.username })),
  ]);
  res.json(body);
});

const editBody = z.object({
  fullName: z.string().trim().min(1).max(100).optional(),
  email: z.email('Enter a valid email.').toLowerCase().optional(),
  phone: z.string().regex(/^\+\d{8,15}$/, 'Use the number with country code, like +8801712345678.').optional(),
  country: z.string().regex(/^[A-Z]{2}$/, 'Use a two-letter country code.').optional(),
  reason: reasonField,
});

// A69
adminInvestorsRouter.patch('/:id', permit('investor.edit'), async (req, res) => {
  const { id } = parse(idParam, req.params);
  const input = parse(editBody, req.body);
  const u = await findInvestor(id);
  const inUse = () => new ApiError(409, 'in_use', 'Another account already uses that email or phone.');
  const data = {
    ...(input.email ? { email: input.email } : {}),
    ...(input.phone ? { mobile: input.phone } : {}),
    ...(input.country ? { country: input.country } : {}),
  };
  try {
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id }, data });
      if (input.fullName) await tx.kycCheck.upsert({ where: { userId: id }, create: { userId: id, fullName: input.fullName }, update: { fullName: input.fullName } });
      await record(tx, req, {
        action: 'investor.edit', entity: 'User', entityId: id, label: u.username, reason: input.reason,
        changes: diff(
          { fullName: u.kycCheck?.fullName ?? null, email: u.email, phone: u.mobile, country: u.country },
          { fullName: input.fullName, email: input.email, phone: input.phone, country: input.country },
        ),
      });
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw inUse();
    throw e;
  }
  if (input.phone && input.phone !== u.mobile) await endSessions(id);
  res.json(await investorAdmin(id));
});

// A70
for (const action of ['freeze', 'unfreeze'] as const) {
  adminInvestorsRouter.post(`/:id/${action}`, permit('investor.freeze'), async (req, res) => {
    const { id } = parse(idParam, req.params);
    const reason = reasonOf(req);
    const u = await findInvestor(id);
    const to = action === 'freeze' ? 'frozen' : 'active';
    if (u.accountStatus === 'closed') throw new ApiError(409, 'account_closed', 'This account is closed.');
    if (u.accountStatus !== to) {
      await prisma.$transaction(async (tx) => {
        await tx.user.update({
          where: { id },
          data: { accountStatus: to, frozen: to === 'frozen' ? { at: iso(new Date()), by: actorOf(req), reason } : Prisma.DbNull },
        });
        if (to === 'frozen') await onAccountStopped(tx, id, 'frozen'); // team leader hole leadership onnojoner
        await record(tx, req, { action: `investor.${action}`, entity: 'User', entityId: id, label: u.username, reason, changes: [{ field: 'status', before: u.accountStatus, after: to }] });
      });
      await invalidateAuthUser(id);
    }
    res.json(await investorAdmin(id));
  });
}

// A71: taka ba cholte thaka investment thakle na
adminInvestorsRouter.post('/:id/close', permit('investor.freeze'), async (req, res) => {
  const { id } = parse(idParam, req.params);
  const reason = reasonOf(req);
  const u = await findInvestor(id);
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "userId" FROM investor_wallets WHERE "userId" = ${id} FOR UPDATE`;
    const w = await tx.investorWallet.findUnique({ where: { userId: id } });
    const total = w ? w.availableCents + w.lockedLowRiskCents + w.inHighRiskCents + w.pendingCents : 0n;
    const running = await tx.listedInvestment.count({ where: { userId: id, status: { in: [...RUNNING] } } });
    if (total > 0n || running) throw new ApiError(409, 'not_empty', 'This account still has money or a running investment.');
    await tx.user.update({ where: { id }, data: { accountStatus: 'closed', closedAt: new Date() } });
    await onAccountStopped(tx, id, 'closed'); // team theke ber
    await record(tx, req, { action: 'investor.close', entity: 'User', entityId: id, label: u.username, reason });
  });
  await endSessions(id);
  await invalidateAuthUser(id);
  res.json(await investorAdmin(id));
});

// A72
adminInvestorsRouter.post('/:id/reset-2fa', permit('investor.edit'), async (req, res) => {
  const { id } = parse(idParam, req.params);
  const reason = reasonOf(req);
  const u = await findInvestor(id);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id }, data: { twoFactorEnabled: false } });
    await record(tx, req, { action: 'investor.reset_2fa', entity: 'User', entityId: id, label: u.username, reason });
  });
  await endSessions(id);
  await invalidateAuthUser(id);
  res.status(204).end();
});

adminInvestorsRouter.post('/:id/send-password-reset', permit('investor.edit'), async (req, res) => {
  const { id } = parse(idParam, req.params);
  const u: User = await findInvestor(id);
  await sendSecurityCode(u, 'password_reset');
  await record(prisma, req, { action: 'investor.send_password_reset', entity: 'User', entityId: id, label: u.username });
  res.status(204).end();
});

// A73
adminInvestorsRouter.get('/:id/devices', permit('investor.read'), async (req, res) => {
  const { id } = parse(idParam, req.params);
  const [, rows] = await Promise.all([findInvestor(id), prisma.refreshToken.findMany({
    where: { userId: id, revokedAt: null, expiresAt: { gt: new Date() }, NOT: { sessionId: { startsWith: 'actas-' } } },
    orderBy: { lastActiveAt: 'desc' },
    take: 100,
  })]);
  res.json(rows.map((r) => ({ id: r.sessionId, name: deviceName(r.userAgent), location: null, lastActiveAt: iso(r.lastActiveAt), current: false })));
});

adminInvestorsRouter.delete('/:id/devices/:deviceId', permit('investor.edit'), async (req, res) => {
  const p = parse(idParam.extend({ deviceId: z.string().min(1).max(80) }), req.params);
  await findInvestor(p.id);
  const ended = await endSessions(p.id, { sessionId: p.deviceId });
  if (!ended) throw notFoundError('That device is already signed out.');
  await record(prisma, req, { action: 'investor.device_sign_out', entity: 'User', entityId: p.id });
  res.status(204).end();
});

// A74
const noteDto = (n: { id: string; body: string; by: Prisma.JsonValue; createdAt: Date }) => ({ id: n.id, body: n.body, by: n.by, at: iso(n.createdAt) });

adminInvestorsRouter.get('/:id/notes', permit('investor.read'), async (req, res) => {
  const { id } = parse(idParam, req.params);
  const [, notes] = await Promise.all([findInvestor(id), prisma.investorNote.findMany({ where: { userId: id }, orderBy: { createdAt: 'desc' } })]);
  res.json(notes.map(noteDto));
});

adminInvestorsRouter.post('/:id/notes', permit('investor.edit'), async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { body } = parse(z.object({ body: z.string({ error: 'Write a note.' }).trim().min(1, 'Write a note.').max(2000) }), req.body);
  await findInvestor(id);
  const note = await prisma.$transaction(async (tx) => {
    const created = await tx.investorNote.create({ data: { userId: id, body, by: actorOf(req) } });
    await record(tx, req, { action: 'investor.note', entity: 'User', entityId: id });
    return created;
  });
  res.status(201).json(noteDto(note));
});

// A80: ekbar-i link
adminInvestorsRouter.post('/:id/act-as', permit('investor.act_as'), stepUp, async (req, res) => {
  const { id } = parse(idParam, req.params);
  const reason = reasonOf(req);
  const u = await findInvestor(id);
  if (u.accountStatus === 'closed' || u.status !== 'ACTIVE') throw new ApiError(409, 'account_closed', 'This account cannot be used.');
  const open = await prisma.actAsSession.findMany({ where: { userId: id, endedAt: null, endsAt: { gt: new Date() }, staffId: { not: req.staff!.id } } });
  const names = await prisma.staffUser.findMany({ where: { id: { in: open.map((s) => s.staffId) } }, select: { id: true, name: true } });
  const token = `ast_${randomBytes(32).toString('base64url')}`;
  const expiresAt = new Date(Date.now() + ACT_AS_TOKEN_MS);
  const session = await prisma.$transaction(async (tx) => {
    const created = await tx.actAsSession.create({ data: { userId: id, staffId: req.staff!.id, tokenHash: sha256(token), tokenExpiresAt: expiresAt } });
    await record(tx, req, { action: 'investor.act_as', entity: 'User', entityId: id, label: u.username, reason });
    return created;
  });
  res.json({
    sessionId: session.id,
    url: `${env.WEB_ORIGINS.split(',')[0]!.trim()}/act-as?token=${token}`,
    expiresAt: iso(expiresAt),
    othersActing: open.map((s) => ({ name: names.find((n) => n.id === s.staffId)?.name ?? 'Admin', since: iso(s.usedAt!) })),
  });
});

/* ----------------------------------- A93 ---------------------------------- */

const cents = z.number({ error: 'Enter an amount in cents.' }).int().min(-1_000_000_000_000).max(1_000_000_000_000);
const adjustBody = z.object({ amountCents: cents.refine((v) => v !== 0, 'Enter an amount.'), confirmAmountCents: cents, reason: reasonField });

adminInvestorsRouter.post('/:id/adjustments', permit('investor.adjust_balance'), stepUp, async (req, res) => {
  const { id } = parse(idParam, req.params);
  const input = parse(adjustBody, req.body);
  if (input.confirmAmountCents !== input.amountCents) throw validationError({ confirmAmountCents: 'The two amounts are not the same.' });
  const u = await findInvestor(id);
  const result = await runIdempotent(req, async (tx) => {
    const amount = BigInt(input.amountCents);
    if (!(await adjustWallet(tx, id, { availableCents: amount }))) {
      const w = await tx.investorWallet.findUnique({ where: { userId: id } });
      throw new ApiError(422, 'balance_below_zero', 'That would take the balance below zero.', { availableCents: centsToNumber(w?.availableCents ?? 0n) });
    }
    const reference = newReference('ADJ');
    const row = await tx.walletTransaction.create({
      data: { userId: id, type: 'adjustment', status: 'completed', amountCents: amount, reference, completedAt: new Date() },
    });
    await post(tx, { userId: id, actorId: req.staff!.id, reference }, [
      amount > 0n
        ? { type: 'adjustment', from: RESERVE, to: AVAILABLE, amountCents: amount }
        : { type: 'adjustment', from: AVAILABLE, to: RESERVE, amountCents: -amount },
    ]);
    const adj = await tx.adjustment.create({ data: { userId: id, amountCents: amount, transactionId: row.id, reason: input.reason, by: actorOf(req) } });
    await record(tx, req, { action: 'investor.adjust_balance', entity: 'User', entityId: id, label: u.username, reason: input.reason, changes: [{ field: 'amountCents', before: null, after: input.amountCents }] });
    return {
      status: 201,
      body: { id: adj.id, investorId: id, amountCents: input.amountCents, transactionId: row.id, reason: input.reason, by: actorOf(req), at: iso(adj.at) },
    };
  });
  res.status(result.status).json(result.body);
});

// A96
adminInvestorsRouter.delete('/:id/addresses/:addressId/cooling-off', permit('withdrawal.approve'), async (req, res) => {
  const p = parse(idParam.extend({ addressId: z.string().min(1).max(64) }), req.params);
  const reason = reasonOf(req);
  const a = await prisma.withdrawalAddress.findFirst({ where: { id: p.addressId, userId: p.id, deletedAt: null, confirmedAt: { not: null } } });
  if (!a) throw notFoundError('That address does not exist.');
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.withdrawalAddress.update({ where: { id: a.id }, data: { readyAt: new Date() } });
    await record(tx, req, { action: 'address.lift_cooling_off', entity: 'WithdrawalAddress', entityId: a.id, reason });
    return row;
  });
  res.json(toAddress(updated));
});

/* ----------------------------------- A82 ---------------------------------- */

export const adminActAsRouter = Router(); // /api/admin/act-as

adminActAsRouter.get('/', permit('investor.act_as'), async (req, res) => {
  const q = parse(z.object({ investorId: z.string().max(64).optional() }), req.query);
  const rows = await prisma.actAsSession.findMany({
    where: { endedAt: null, endsAt: { gt: new Date() }, ...(q.investorId ? { userId: q.investorId } : {}) },
    orderBy: { usedAt: 'desc' },
  });
  const staff = await prisma.staffUser.findMany({ where: { id: { in: rows.map((r) => r.staffId) } }, select: { id: true, name: true } });
  res.json(
    rows.map((r) => ({
      sessionId: r.id,
      investorId: r.userId,
      admin: { kind: 'admin', id: r.staffId, name: staff.find((s) => s.id === r.staffId)?.name ?? 'Admin', onBehalfOf: null },
      startedAt: iso(r.usedAt!),
      endsAt: iso(r.endsAt!),
    })),
  );
});

adminActAsRouter.delete('/:sessionId', permit('investor.act_as'), async (req, res) => {
  const { sessionId } = parse(z.object({ sessionId: z.string().min(1).max(64) }), req.params);
  const found = await prisma.actAsSession.findUnique({ where: { id: sessionId } });
  if (!found) throw notFoundError('That session does not exist.');
  await endActAs(found.id);
  await record(prisma, req, { action: 'investor.act_as_end', entity: 'User', entityId: found.userId });
  res.status(204).end();
});

/* ----------------------------------- A107 --------------------------------- */

export const testKycRouter = Router(); // /api/admin/test/kyc (adminTestRouter-er pore, tai production-e 404)
testKycRouter.post('/:id/approve', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const u = await findInvestor(id);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id }, data: { kycStatus: 'approved' } });
    await inviteFromReferrer(tx, id); // 0025: je anlo-r team-e join-er invite
    await notify(tx, { userId: id, type: 'kyc_approved', title: 'Your identity check is approved', body: 'You can now add money and invest.', link: { kind: 'none' } });
    await record(tx, req, { action: 'test.kyc.approve', entity: 'KycCheck', entityId: id, label: u.username });
  });
  await invalidateAuthUser(id);
  res.json({ investorId: id, kycStatus: 'approved' });
});
