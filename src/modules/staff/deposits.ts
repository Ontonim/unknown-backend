/** Deposit (admin docs 06: A83-A86). Investor-er kache mele ni emon payment `unmatched_deposits`-e. */
import { Router } from 'express';
import { z } from 'zod';
import type { Prisma, UnmatchedDeposit, WalletTransaction } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { centsToNumber } from '../../lib/cents';
import { runIdempotent } from '../../lib/idempotency';
import { AVAILABLE, OUTSIDE, post } from '../invest/ledger';
import { ASSETS, NETWORKS, usd } from '../investor-wallet/chain';
import { adjustWallet, newReference, toTransaction } from '../investor-wallet/core';
import { received } from '../investor-wallet/events';
import { ApiError, notFoundError, parse } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { actorOf, offsetOf, page, permit, reasonField, reasonOf, record, stepUp, tableQuery } from './core';

const STUCK_MS = 3_600_000;
const MIN_CENTS = 2000n;
type Row = WalletTransaction & { user: { username: string; kycCheck: { fullName: string | null } | null } };
const include = { user: { select: { username: true, kycCheck: { select: { fullName: true } } } } };

function adminStatusOf(t: WalletTransaction) {
  if (t.status === 'pending') return 'confirming';
  if (t.status === 'completed') return 'credited';
  if (t.status === 'reversed') return 'reversed';
  return t.amountCents < MIN_CENTS ? 'below_minimum' : 'wrong_network';
}

const fromRow = (t: Row) => ({
  ...toTransaction(t),
  investor: { id: t.userId, name: t.user.kycCheck?.fullName ?? t.user.username },
  adminStatus: adminStatusOf(t),
  provider: { name: 'provider', paymentId: t.chainKey, receivedAt: iso(t.createdAt) },
  onChainAmount: t.onChainAmount,
  matchedBy: t.matchedBy,
  note: t.note,
});

const fromUnmatched = (u: UnmatchedDeposit) => ({
  id: u.id,
  type: 'deposit' as const,
  status: 'pending' as const,
  currency: 'USD',
  amountCents: centsToNumber(u.amountCents),
  feeCents: 0,
  reference: u.paymentId,
  investmentId: null,
  createdAt: iso(u.receivedAt),
  completedAt: null,
  crypto: { asset: u.asset, network: u.network, address: u.address, txHash: u.txHash, explorerUrl: null, confirmations: null, confirmationsRequired: null },
  investor: null,
  adminStatus: u.status,
  provider: { name: u.provider, paymentId: u.paymentId, receivedAt: iso(u.receivedAt) },
  onChainAmount: u.onChainAmount,
  matchedBy: null,
  note: null,
});

export const adminDepositsRouter = Router(); // /api/admin/deposits
adminDepositsRouter.use(permit('deposit.manage'));

const listQuery = tableQuery.extend({
  status: z.enum(['pending', 'completed', 'failed', 'reversed']).optional(),
  adminStatus: z.enum(['confirming', 'credited', 'below_minimum', 'wrong_network', 'reversed', 'unmatched']).optional(),
  asset: z.enum(ASSETS).optional(),
  network: z.enum(NETWORKS).optional(),
  investorId: z.string().max(64).optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  stuck: z.enum(['true', 'false']).optional(),
});

// A83
adminDepositsRouter.get('/', async (req, res) => {
  const q = parse(listQuery, req.query);
  const skip = offsetOf(q.cursor);
  const range = q.from || q.to ? { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } : undefined;

  if (q.adminStatus === 'unmatched') {
    const where: Prisma.UnmatchedDepositWhereInput = {
      matchedTxId: null,
      ...(q.asset ? { asset: q.asset } : {}),
      ...(q.network ? { network: q.network } : {}),
      ...(q.q ? { OR: [{ txHash: q.q }, { address: q.q }] } : {}),
      ...(range ? { receivedAt: range } : {}),
    };
    const [rows, total] = await Promise.all([
      prisma.unmatchedDeposit.findMany({ where, orderBy: { receivedAt: 'desc' }, skip, take: q.limit }),
      prisma.unmatchedDeposit.count({ where }),
    ]);
    res.json(page(rows.map(fromUnmatched), q, total));
    return;
  }

  const filters: Prisma.WalletTransactionWhereInput[] = [{ type: 'deposit' }];
  const by: Record<string, Prisma.WalletTransactionWhereInput> = {
    confirming: { status: 'pending' },
    credited: { status: 'completed' },
    reversed: { status: 'reversed' },
    below_minimum: { status: 'failed', amountCents: { lt: MIN_CENTS } },
    wrong_network: { status: 'failed', amountCents: { gte: MIN_CENTS } },
  };
  if (q.adminStatus) filters.push(by[q.adminStatus]!);
  if (q.status) filters.push({ status: q.status });
  if (q.stuck === 'true') filters.push({ status: 'pending', createdAt: { lt: new Date(Date.now() - STUCK_MS) } });
  if (q.asset) filters.push({ asset: q.asset });
  if (q.network) filters.push({ network: q.network });
  if (q.investorId) filters.push({ userId: q.investorId });
  if (range) filters.push({ createdAt: range });
  if (q.q) filters.push({ OR: [{ txHash: q.q }, { address: q.q }, { reference: q.q }] });
  const where = { AND: filters };
  const [rows, total] = await Promise.all([
    prisma.walletTransaction.findMany({ where, include, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip, take: q.limit }),
    prisma.walletTransaction.count({ where }),
  ]);
  res.json(page(rows.map(fromRow), q, total));
});

const idParam = z.object({ id: z.string().min(1).max(64) });
const findRow = async (id: string) => prisma.walletTransaction.findFirst({ where: { id, type: 'deposit' }, include });

// A84
adminDepositsRouter.get('/:id', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const row = await findRow(id);
  if (row) return void res.json(fromRow(row));
  const un = await prisma.unmatchedDeposit.findUnique({ where: { id } });
  if (!un) throw notFoundError('That deposit does not exist.');
  res.json(fromUnmatched(un));
});

const matchBody = z.object({
  txHash: z.string().min(8).max(100),
  asset: z.enum(ASSETS),
  network: z.enum(NETWORKS),
  investorId: z.string().min(1).max(64),
  reason: reasonField,
});

// A85: provider-er pathano (kintu na mela) payment hate melano
adminDepositsRouter.post('/match', stepUp, async (req, res) => {
  const input = parse(matchBody, req.body);
  const investor = await prisma.user.findFirst({ where: { id: input.investorId, role: 'USER' }, select: { id: true } });
  if (!investor) throw notFoundError('This investor does not exist.');

  const result = await runIdempotent(req, async (tx) => {
    const same = { txHash: { equals: input.txHash, mode: 'insensitive' as const }, asset: input.asset, network: input.network };
    if (await tx.walletTransaction.findFirst({ where: { type: 'deposit', status: { in: ['completed', 'pending'] }, ...same } })) {
      throw new ApiError(409, 'already_credited', 'This transaction was already credited.');
    }
    const found = await tx.unmatchedDeposit.findFirst({ where: same });
    if (!found) throw new ApiError(404, 'not_found_at_provider', 'The provider has not reported this transaction.');
    if (found.amountCents < MIN_CENTS) throw new ApiError(422, 'below_minimum', `The smallest deposit is ${usd(MIN_CENTS)}`);
    const claimed = await tx.unmatchedDeposit.updateMany({ where: { id: found.id, matchedTxId: null }, data: { matchedTxId: 'matching' } });
    if (claimed.count !== 1) throw new ApiError(409, 'already_credited', 'This transaction was already credited.');
    const row = await tx.walletTransaction.create({
      data: {
        userId: investor.id, type: 'deposit', status: 'completed', amountCents: found.amountCents, reference: newReference('DEP'),
        asset: found.asset, network: found.network, address: found.address, txHash: found.txHash, onChainAmount: found.onChainAmount,
        chainKey: found.chainKey, matchedBy: actorOf(req), note: input.reason, completedAt: new Date(),
      },
    });
    await tx.unmatchedDeposit.update({ where: { id: found.id }, data: { matchedTxId: row.id } });
    await adjustWallet(tx, investor.id, { availableCents: found.amountCents });
    await post(tx, { userId: investor.id, actorId: req.staff!.id, reference: row.reference }, [
      { type: 'deposit', from: OUTSIDE, to: AVAILABLE, amountCents: found.amountCents },
    ]);
    await received(tx, investor.id, row.id, found.amountCents, found.asset);
    await record(tx, req, { action: 'deposit.match', entity: 'WalletTransaction', entityId: row.id, label: row.reference, reason: input.reason });
    return { status: 201, body: { id: row.id } };
  });
  res.status(result.status).json(fromRow((await findRow((result.body as { id: string }).id))!));
});

// A86: bhul kore credit hole ferot neowa; balance kokhono negative na
adminDepositsRouter.post('/:id/reverse', stepUp, async (req, res) => {
  const { id } = parse(idParam, req.params);
  const reason = reasonOf(req);
  await runIdempotent(req, async (tx) => {
    const row = await tx.walletTransaction.findFirst({ where: { id, type: 'deposit' } });
    if (!row) throw notFoundError('That deposit does not exist.');
    const claimed = await tx.walletTransaction.updateMany({ where: { id, status: 'completed' }, data: { status: 'reversed', note: reason } });
    if (claimed.count !== 1) throw new ApiError(409, 'not_credited', 'Only a credited deposit can be reversed.');
    if (!(await adjustWallet(tx, row.userId, { availableCents: -row.amountCents }))) {
      throw new ApiError(409, 'insufficient_available', "The investor's Available balance is smaller than this deposit.");
    }
    await post(tx, { userId: row.userId, actorId: req.staff!.id, reference: row.reference }, [
      { type: 'deposit_reversal', from: AVAILABLE, to: OUTSIDE, amountCents: row.amountCents },
    ]);
    await record(tx, req, { action: 'deposit.reverse', entity: 'WalletTransaction', entityId: id, label: row.reference, reason });
    return { status: 200, body: { id } };
  });
  res.json(fromRow((await findRow(id))!));
});
