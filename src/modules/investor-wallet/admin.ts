/**
 * Admin: crypto withdraw review (docs/admin/backend-docs/06-wallet-ops.md, A87-A92) ar coin/network setting (A94, A95).
 *
 * Path `/api/admin/withdrawals`, staff session diye.
 */
import { Router } from 'express';
import { z } from 'zod';
import type { CryptoWithdrawal, NetworkSetting, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { audit } from '../../lib/audit';
import { centsToNumber } from '../../lib/cents';
import { runIdempotent } from '../../lib/idempotency';
import { cursorPageQuery, decodeCursor, pageOf } from '../../lib/pagination';
import { requireRole } from '../../middleware/auth';
import { ApiError, notFoundError, parse } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { ASSETS, NETWORKS } from './chain';
import { openState, toTransaction } from './core';
import { provider } from './provider';
import { finishWithdrawal, sendToProvider } from './withdrawals';
import { autoSend, type AutoSendResult } from '../chain/payout';
import type { CryptoProvider } from './provider';
import { assertStepUp, permit, stepUp } from '../staff/core';
import type { Request } from 'express';

/** Approve-er por pathano: amader chain-e server nije (payout key), onno provider-e tader kache */
async function dispatch(id: string, active: CryptoProvider, by: string): Promise<AutoSendResult | null> {
  if (active.name === 'chain') return autoSend(id, by);
  await sendToProvider(id, active);
  return null;
}

const REVIEW_STATES = ['awaiting_review', 'on_hold', 'approved', 'rejected', 'sent', 'completed', 'failed'] as const;
const DAY_MS = 86_400_000;

const actor = (user: { id: string; name: string } | undefined) =>
  user ? { kind: 'admin', id: user.id, name: user.name, onBehalfOf: null } : null;

async function staffById(ids: (string | null)[]) {
  const users = await prisma.staffUser.findMany({
    where: { id: { in: ids.filter((id): id is string => !!id) } },
    select: { id: true, name: true },
  });
  return new Map(users.map((u) => [u.id, u]));
}

/** `WithdrawalAdmin`: investor-er withdrawal transaction + review-er tothyo */
async function toAdminWithdrawal(w: CryptoWithdrawal) {
  const [row, user, address, deposits, invests, sent, recent, staff] = await Promise.all([
    prisma.walletTransaction.findFirstOrThrow({ where: { withdrawalId: w.id, type: 'withdrawal' } }),
    prisma.user.findUniqueOrThrow({ where: { id: w.userId }, include: { kycCheck: { select: { fullName: true } } } }),
    prisma.withdrawalAddress.findUnique({ where: { id: w.addressId } }),
    prisma.walletTransaction.aggregate({ where: { userId: w.userId, type: 'deposit', status: 'completed' }, _sum: { amountCents: true } }),
    prisma.walletTransaction.aggregate({ where: { userId: w.userId, type: 'invest', status: 'completed' }, _sum: { amountCents: true } }),
    prisma.cryptoWithdrawal.findMany({ where: { userId: w.userId, state: 'completed' }, select: { amountCents: true, decidedAt: true } }),
    prisma.cryptoWithdrawal.aggregate({
      where: { userId: w.userId, confirmedAt: { gte: new Date(w.requestedAt.getTime() - DAY_MS) }, state: { notIn: ['rejected', 'failed', 'expired'] } },
      _sum: { amountCents: true },
    }),
    staffById([w.decidedById]),
  ]);
  const deposited = deposits._sum.amountCents ?? 0n;
  const invested = -(invests._sum.amountCents ?? 0n);
  const flags: { code: string; level: 'warning' | 'alert'; message: string }[] = [];
  if (w.amountCents > 100_000n || (recent._sum.amountCents ?? 0n) > 500_000n) {
    flags.push({ code: 'large_amount', level: 'warning', message: 'Over $1,000, or over $5,000 in 24 hours.' });
  }
  const age = w.requestedAt.getTime() - user.createdAt.getTime();
  if (!sent.length && age < 7 * DAY_MS) {
    flags.push({ code: 'first_withdrawal_7d', level: 'warning', message: `First withdrawal, account ${Math.floor(age / DAY_MS)} days old.` });
  }
  if (deposited > 0n && invested * 2n < deposited) {
    flags.push({ code: 'deposit_without_invest', level: 'warning', message: 'Most of the deposited money was never invested.' });
  }
  if (address && w.requestedAt.getTime() - address.createdAt.getTime() < 2 * DAY_MS) {
    flags.push({ code: 'address_new', level: 'warning', message: 'Address added under 48 hours ago.' });
  }
  if (address?.addedBy === 'support') {
    flags.push({ code: 'address_added_by_support', level: 'warning', message: 'The address was added by support.' });
  }
  const lastSent = sent.map((s) => s.decidedAt?.getTime() ?? 0).sort((a, b) => b - a)[0];

  return {
    ...toTransaction(row),
    id: w.id, // admin action-er URL-e withdrawal-er id
    investor: { id: user.id, name: user.kycCheck?.fullName ?? user.username, joinedAt: iso(user.createdAt), kycStatus: user.kycStatus },
    reviewStatus: w.state,
    address: {
      id: w.addressId,
      name: address?.label ?? '',
      asset: w.asset,
      network: w.network,
      address: w.address,
      addedAt: address ? iso(address.createdAt) : null,
      addedBy: address?.addedBy ?? 'investor',
    },
    quote: {
      amountCents: centsToNumber(w.amountCents),
      profitPartCents: centsToNumber(w.profitPartCents),
      withdrawalFeeCents: centsToNumber(w.feeCents),
      networkFeeCents: centsToNumber(w.networkFeeCents),
      receiveCents: centsToNumber(w.amountCents - w.feeCents - w.networkFeeCents),
    },
    flags,
    history: {
      depositedCents: centsToNumber(deposited),
      investedCents: centsToNumber(invested),
      withdrawnCents: centsToNumber(sent.reduce((n, s) => n + s.amountCents, 0n)),
      lastWithdrawalAt: lastSent ? iso(new Date(lastSent)) : null,
    },
    decidedBy: actor(staff.get(w.decidedById ?? '')),
    decidedAt: w.decidedAt && iso(w.decidedAt),
    rejectionReason: w.rejectionReason,
    holdNote: w.holdNote,
  };
}

const idParam = z.object({ id: z.string().min(1).max(64) });
async function find(id: string) {
  const w = await prisma.cryptoWithdrawal.findFirst({ where: { id, confirmedAt: { not: null } } });
  if (!w) throw notFoundError('This withdrawal does not exist.');
  return w;
}
const notAwaiting = () => new ApiError(409, 'not_awaiting_review', 'This withdrawal is not waiting for review.');

export const adminCryptoWithdrawalsRouter = Router(); // /api/admin/withdrawals
adminCryptoWithdrawalsRouter.use(requireRole('ADMIN'), permit('withdrawal.approve'));

const queueQuery = cursorPageQuery.extend({
  reviewStatus: z.enum(REVIEW_STATES).default('awaiting_review'),
  investorId: z.string().max(64).optional(),
  asset: z.enum(ASSETS).optional(),
  network: z.enum(NETWORKS).optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
const queueCursor = z.object({ at: z.iso.datetime(), id: z.string() });

// A87: purono age
adminCryptoWithdrawalsRouter.get('/', async (req, res) => {
  const q = parse(queueQuery, req.query);
  const after = q.cursor ? decodeCursor(q.cursor, queueCursor) : null;
  const where: Prisma.CryptoWithdrawalWhereInput = {
    state: q.reviewStatus,
    confirmedAt: { not: null },
    ...(q.investorId ? { userId: q.investorId } : {}),
    ...(q.asset ? { asset: q.asset } : {}),
    ...(q.network ? { network: q.network } : {}),
    ...(q.from || q.to ? { requestedAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.cryptoWithdrawal.findMany({
      where: after
        ? { AND: [where, { OR: [{ requestedAt: { gt: new Date(after.at) } }, { requestedAt: new Date(after.at), id: { gt: after.id } }] }] }
        : where,
      orderBy: [{ requestedAt: 'asc' }, { id: 'asc' }],
      take: q.limit + 1,
    }),
    prisma.cryptoWithdrawal.count({ where }),
  ]);
  const page = pageOf(rows, q.limit, (w) => ({ at: w.requestedAt.toISOString(), id: w.id }));
  res.json({ data: await Promise.all(page.data.map(toAdminWithdrawal)), nextCursor: page.nextCursor, total });
});

// A88
adminCryptoWithdrawalsRouter.get('/:id', async (req, res) => {
  res.json(await toAdminWithdrawal(await find(parse(idParam, req.params).id)));
});

const optionalReason = z.object({ reason: z.string().trim().max(500).nullish() });

function activeProvider() {
  const active = provider();
  if (!active) throw new ApiError(409, 'provider_not_configured', 'No payment provider is set up, so nothing can be sent.');
  return active;
}

/** `tx`-er bhitore: "approved" lekha. Provider-ke pathano commit-er por */
async function approve(tx: Prisma.TransactionClient, req: Request, id: string, reason: string | null) {
  const w = await tx.cryptoWithdrawal.findFirst({ where: { id, confirmedAt: { not: null } }, include: { user: { select: { accountStatus: true } } } });
  if (!w) throw notFoundError('This withdrawal does not exist.');
  if (w.user.accountStatus === 'frozen') throw new ApiError(409, 'investor_frozen', 'This investor is frozen.');
  const claimed = await tx.cryptoWithdrawal.updateMany({
    where: { id, state: 'awaiting_review' },
    data: { state: 'approved', decidedById: req.auth!.id, decidedAt: new Date() },
  });
  if (claimed.count !== 1) throw notAwaiting();
  await audit(tx, { actorId: req.auth!.id, actorKind: 'admin', actorName: req.staff!.name, action: 'withdrawal.approve', entity: 'CryptoWithdrawal', entityId: id, reason, ip: req.ip });
}

// A89: provider-e pathay (Idempotency-Key)
adminCryptoWithdrawalsRouter.post('/:id/approve', stepUp, async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { reason } = parse(optionalReason, req.body ?? {});
  const active = activeProvider();
  const result = await runIdempotent(req, async (tx) => {
    await approve(tx, req, id as string, reason ?? null);
    return { status: 200, body: { id } };
  });
  // Commit-er por pathai: DB-te "approved" lekha chhara taka kokhono jay na
  const send = result.replayed ? null : await dispatch(id, active, req.staff!.id);
  res.json({ ...(await toAdminWithdrawal(await find(id))), send });
});

const batchBody = z.object({
  ids: z.array(z.string().min(1).max(64)).min(1, 'Choose withdrawals.').max(50, 'Choose up to 50.'),
  reason: z.string().trim().max(500).nullish(),
});

// A90: lal flag thakle ek-ek kore approve korte hobe
adminCryptoWithdrawalsRouter.post('/approve-batch', async (req, res) => {
  await assertStepUp(req);
  const { ids, reason } = parse(batchBody, req.body);
  const active = activeProvider();
  const results: { id: string; ok: boolean; code?: string }[] = [];
  for (const id of [...new Set(ids)]) {
    try {
      const view = await toAdminWithdrawal(await find(id));
      if (view.flags.some((f) => f.level === 'alert')) {
        results.push({ id, ok: false, code: 'alert_flag' });
        continue;
      }
      await prisma.$transaction((tx) => approve(tx, req, id, reason ?? null));
      const send = await dispatch(id, active, req.staff!.id);
      results.push({ id, ok: true, ...(send && !send.sent ? { code: `not_sent_${send.reason}` } : {}) });
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      results.push({ id, ok: false, code: e.code });
    }
  }
  res.json({ results });
});

const REASON = 'Write the reason the investor will see (up to 140 characters).';
// A91: reason investor-er kache jay
adminCryptoWithdrawalsRouter.post('/:id/reject', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { reason } = parse(z.object({ reason: z.string({ error: REASON }).trim().min(1, REASON).max(140, REASON) }), req.body);
  const w = await find(id);
  await runIdempotent(req, async (tx) => {
    const done = await finishWithdrawal(
      tx, w, ['awaiting_review', 'on_hold'], 'rejected',
      { rejectionReason: reason, decidedById: req.auth!.id, decidedAt: new Date() },
      reason,
    );
    if (!done) throw notAwaiting();
    await audit(tx, { actorId: req.auth!.id, action: 'withdrawal.reject', entity: 'CryptoWithdrawal', entityId: id, meta: { reason }, ip: req.ip });
    return { status: 200, body: { id } };
  });
  res.json(await toAdminWithdrawal(await find(id)));
});

// A92
async function move(id: string, from: 'awaiting_review' | 'on_hold', to: 'awaiting_review' | 'on_hold', adminId: string, note: string | null) {
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.cryptoWithdrawal.updateMany({ where: { id, state: from }, data: { state: to, holdNote: note } });
    if (claimed.count !== 1) throw notAwaiting();
    await audit(tx, { actorId: adminId, action: to === 'on_hold' ? 'withdrawal.hold' : 'withdrawal.release_hold', entity: 'CryptoWithdrawal', entityId: id, meta: { note } });
  });
  return toAdminWithdrawal(await find(id));
}
adminCryptoWithdrawalsRouter.post('/:id/hold', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { note } = parse(z.object({ note: z.string({ error: 'Write a note.' }).trim().min(1, 'Write a note.').max(500) }), req.body);
  await find(id);
  res.json(await move(id, 'awaiting_review', 'on_hold', req.auth!.id, note));
});
adminCryptoWithdrawalsRouter.post('/:id/release-hold', async (req, res) => {
  const { id } = parse(idParam, req.params);
  await find(id);
  res.json(await move(id, 'on_hold', 'awaiting_review', req.auth!.id, null));
});

/* ------------------------------ A94, A95: networks ------------------------- */

async function toNetworkSetting(rows: NetworkSetting[]) {
  const staff = await staffById(rows.map((r) => r.updatedById));
  return rows.map((s) => ({
    asset: s.asset,
    network: s.network,
    depositsOpen: s.depositsOpen,
    withdrawalsOpen: s.withdrawalsOpen,
    minDepositCents: centsToNumber(s.minDepositCents),
    minWithdrawalCents: centsToNumber(s.minWithdrawalCents),
    networkFeeCents: centsToNumber(s.networkFeeCents),
    confirmationsRequired: s.confirmationsRequired,
    typicalMinutes: s.typicalMinutes,
    sortOrder: s.sortOrder,
    // false hole upor "open" thakle-o investor bondho dekhe
    providerReady: openState({ ...s, depositsOpen: true, withdrawalsOpen: true }).depositsOpen,
    updatedBy: actor(staff.get(s.updatedById ?? '')),
    updatedAt: iso(s.updatedAt),
  }));
}

export const adminNetworksRouter = Router(); // /api/admin/settings/networks
adminNetworksRouter.use(requireRole('ADMIN'), permit('settings.networks'));

adminNetworksRouter.get('/', async (_req, res) => {
  const rows = await prisma.networkSetting.findMany({ orderBy: [{ sortOrder: 'asc' }, { asset: 'asc' }, { network: 'asc' }] });
  res.json(await toNetworkSetting(rows));
});

const cents = (min: number) => z.number().int().min(min).max(100_000_000);
const settingBody = z.object({
  reason: z.string({ error: 'Write the reason.' }).trim().min(1, 'Write the reason.').max(500),
  depositsOpen: z.boolean().optional(),
  withdrawalsOpen: z.boolean().optional(),
  // Shobcheye kom $0.10 (test-e chhoto taka pathanor jonno); asol launch-e admin $20 boshabe
  minDepositCents: cents(10).optional(),
  minWithdrawalCents: cents(10).optional(),
  networkFeeCents: cents(0).optional(),
  confirmationsRequired: z.number().int().min(0).max(10_000).nullable().optional(),
  typicalMinutes: z.number().int().min(1).max(10_000).optional(),
  sortOrder: z.number().int().min(0).max(1000).optional(),
});

adminNetworksRouter.put('/:asset/:network', async (req, res) => {
  const key = parse(z.object({ asset: z.enum(ASSETS), network: z.enum(NETWORKS) }), req.params);
  const { reason, ...changes } = parse(settingBody, req.body);
  if (changes.depositsOpen === false || changes.withdrawalsOpen === false) await assertStepUp(req);
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.networkSetting.update({
      where: { asset_network: key },
      data: { ...changes, updatedById: req.auth!.id },
    });
    await audit(tx, { actorId: req.auth!.id, action: 'settings.networks', entity: 'NetworkSetting', entityId: `${key.asset}/${key.network}`, meta: { reason, changes }, ip: req.ip });
    return row;
  });
  res.json((await toNetworkSetting([updated]))[0]);
});
