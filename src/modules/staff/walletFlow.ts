/**
 * Overview-er wallet hisab (WALLET_PLAN.md, 5): payout wallet-e (Reserve fund) koto, koto dhuklo, koto confirm holo;
 * deposit wallet-e koto elo, ke dilo, ke nilo. Company-r cash ekhane nei.
 */
import { prisma } from '../../lib/prisma';
import { centsToNumber } from '../../lib/cents';
import { iso } from '../vestora/core/format';
import { adapterFor, unitsToCents } from '../chain';
import { leavingCents } from '../chain/payout';
import { CHAIN_NETWORKS, isChainNetwork } from '../chain/types';

const LIST = 20;
const INVESTORS = 50;

const receive = (w: { amountCents: bigint; feeCents: bigint; networkFeeCents: bigint }) => w.amountCents - w.feeCents - w.networkFeeCents;
const sum = <T>(rows: T[], pick: (r: T) => bigint) => rows.reduce((n, r) => n + pick(r), 0n);
const nameOf = (u: { username: string; kycCheck: { fullName: string | null } | null }) => u.kycCheck?.fullName ?? u.username;
const who = { select: { id: true, username: true, kycCheck: { select: { fullName: true } } } } as const;

type InvestorRow = {
  id: string; username: string; fullName: string | null; deposited: bigint; deposits: number; lastDepositAt: Date | null; withdrawn: bigint; balance: bigint; invested: bigint; total: number;
};

/** `todayFrom` = Bangladesh-er aj-er midnight */
export async function walletFlow(todayFrom: number) {
  const CONFIRMED = { in: ['approved', 'sent', 'completed'] as ('approved' | 'sent' | 'completed')[] };
  const deposit = { type: 'deposit', status: 'completed' } as const;
  const [wallets, moves, confirmed, waiting, all, today, lastDeposits, lastPayouts, investors, leaving] = await Promise.all([
    prisma.treasuryWallet.findMany({ orderBy: { createdAt: 'asc' } }),
    prisma.treasuryTransfer.groupBy({ by: ['walletId', 'direction', 'kind'], _sum: { amountCents: true } }),
    prisma.cryptoWithdrawal.aggregate({ where: { state: CONFIRMED }, _sum: { amountCents: true, feeCents: true, networkFeeCents: true }, _count: { _all: true } }),
    prisma.cryptoWithdrawal.aggregate({ where: { state: { in: ['awaiting_review', 'on_hold'] }, confirmedAt: { not: null } }, _sum: { amountCents: true, feeCents: true, networkFeeCents: true }, _count: { _all: true } }),
    prisma.walletTransaction.aggregate({ where: deposit, _sum: { amountCents: true }, _count: { _all: true } }),
    prisma.walletTransaction.aggregate({ where: { ...deposit, OR: [{ completedAt: { gte: new Date(todayFrom) } }, { completedAt: null, createdAt: { gte: new Date(todayFrom) } }] }, _sum: { amountCents: true }, _count: { _all: true } }),
    prisma.walletTransaction.findMany({ where: deposit, orderBy: { createdAt: 'desc' }, take: LIST, include: { user: who } }),
    prisma.cryptoWithdrawal.findMany({ where: { state: CONFIRMED }, orderBy: { decidedAt: 'desc' }, take: LIST, include: { user: who } }),
    prisma.$queryRaw<InvestorRow[]>`
      SELECT u.id, u.username, k."fullName", d.cents AS deposited, d.n AS deposits, d.last AS "lastDepositAt", COALESCE(w.cents, 0)::bigint AS withdrawn,
        COALESCE(i."availableCents" + i."pendingCents", 0)::bigint AS balance, COALESCE(i."lockedLowRiskCents" + i."inHighRiskCents", 0)::bigint AS invested,
        COUNT(*) OVER ()::int AS total
      FROM users u
      JOIN (SELECT "userId", SUM("amountCents")::bigint AS cents, COUNT(*)::int AS n, MAX(COALESCE("completedAt", "createdAt")) AS last
            FROM wallet_transactions WHERE type = 'deposit' AND status = 'completed' GROUP BY 1) d ON d."userId" = u.id
      LEFT JOIN (SELECT "userId", SUM("amountCents" - "feeCents" - "networkFeeCents")::bigint AS cents
            FROM crypto_withdrawals WHERE state IN ('sent', 'completed') GROUP BY 1) w ON w."userId" = u.id
      LEFT JOIN investor_wallets i ON i."userId" = u.id
      LEFT JOIN kyc_checks k ON k."userId" = u.id
      ORDER BY d.last DESC LIMIT ${INVESTORS}`,
    Promise.all(CHAIN_NETWORKS.map((n) => leavingCents(n))),
  ]);

  const held = (w: (typeof wallets)[number]) => (w.usdtUnits === null ? 0n : unitsToCents(adapterFor(w.network), BigInt(w.usdtUnits)));
  const moved = (ids: Set<string>, direction: 'in' | 'out', kind?: string) =>
    sum(moves.filter((m) => ids.has(m.walletId) && m.direction === direction && (!kind || m.kind === kind)), (m) => m._sum.amountCents ?? 0n);
  const payoutRows = wallets.filter((w) => w.kind === 'payout');
  const depositRows = wallets.filter((w) => w.kind === 'hot');
  const payoutIds = new Set(payoutRows.map((w) => w.id));
  const depositIds = new Set(depositRows.map((w) => w.id));
  // Bodlano (purono) payout wallet theke server ar pathate pare na: oi taka alada dekhai
  const payoutHeld = sum(payoutRows.filter((w) => w.status !== 'disabled'), held);
  const added = moved(payoutIds, 'in', 'reserve');
  const movedIn = moved(payoutIds, 'in', 'internal');
  const net = (a: { _sum: { amountCents: bigint | null; feeCents: bigint | null; networkFeeCents: bigint | null } }) =>
    (a._sum.amountCents ?? 0n) - (a._sum.feeCents ?? 0n) - (a._sum.networkFeeCents ?? 0n);
  const leavingAll = leaving.reduce((n, x) => n + x, 0n);

  const byAddress = new Map(wallets.map((w) => [w.address.toLowerCase(), w]));
  const decided = lastPayouts.map((w) => w.id);
  const [staff, viaTelegram] = await Promise.all([
    prisma.staffUser.findMany({ where: { id: { in: lastPayouts.flatMap((w) => w.decidedById ?? []) } }, select: { id: true, name: true } }),
    prisma.auditLog.findMany({ where: { action: 'withdrawal.approve', entityId: { in: decided }, device: 'Telegram' }, select: { entityId: true } }),
  ]);
  const staffName = new Map(staff.map((s) => [s.id, s.name]));
  const telegram = new Set(viaTelegram.map((x) => x.entityId));
  const link = (network: string | null, hash: string | null) => (hash && network && isChainNetwork(network) ? adapterFor(network).explorerUrl(hash) : null);
  const last = lastDeposits[0];

  return {
    payout: {
      heldCents: centsToNumber(payoutHeld),
      replacedCents: centsToNumber(sum(payoutRows, held) - payoutHeld),
      addedCents: centsToNumber(added),
      movedInCents: centsToNumber(movedIn),
      // Payout wallet howar age ekhane asha deposit ityadi
      otherInCents: centsToNumber(moved(payoutIds, 'in') - added - movedIn),
      confirmedCents: centsToNumber(net(confirmed)),
      confirmedCount: confirmed._count._all,
      leavingCents: centsToNumber(leavingAll),
      waitingCents: centsToNumber(net(waiting)),
      waitingCount: waiting._count._all,
      // Minus hole oto-ta jog korte hobe
      leftCents: centsToNumber(payoutHeld - leavingAll - net(waiting)),
      wallets: payoutRows.filter((w) => w.status !== 'disabled' || held(w) > 0n).map((w) => ({ id: w.id, label: w.label, network: w.network, address: w.address, status: w.status, heldCents: centsToNumber(held(w)) })),
    },
    deposits: {
      heldCents: centsToNumber(sum(depositRows, held)),
      totalCents: centsToNumber(all._sum.amountCents ?? 0n),
      totalCount: all._count._all,
      todayCents: centsToNumber(today._sum.amountCents ?? 0n),
      todayCount: today._count._all,
      movedOutCents: centsToNumber(moved(depositIds, 'out', 'internal')),
      last: last ? { investorId: last.userId, name: nameOf(last.user), cents: centsToNumber(last.amountCents), at: iso(last.completedAt ?? last.createdAt) } : null,
      wallets: depositRows.filter((w) => w.status !== 'disabled' || held(w) > 0n).map((w) => ({
        id: w.id, label: w.label, network: w.network, address: w.address, status: w.status !== 'disabled' && !w.depositsOn ? 'paused' : w.status,
        heldCents: centsToNumber(held(w)), receivedCents: centsToNumber(moved(new Set([w.id]), 'in')), lastAt: w.lastTransferAt && iso(w.lastTransferAt),
      })),
    },
    recentDeposits: lastDeposits.map((d) => ({
      id: d.id, investorId: d.userId, name: nameOf(d.user), username: d.user.username, cents: centsToNumber(d.amountCents), at: iso(d.completedAt ?? d.createdAt),
      network: d.network, wallet: d.address ? (byAddress.get(d.address.toLowerCase())?.label ?? null) : null, txHash: d.txHash, explorerUrl: link(d.network, d.txHash),
    })),
    recentPayouts: lastPayouts.map((w) => ({
      id: w.id, reference: w.reference, investorId: w.userId, name: nameOf(w.user), username: w.user.username, cents: centsToNumber(receive(w)), at: iso(w.decidedAt ?? w.requestedAt),
      network: w.network, state: w.state, confirmedBy: w.decidedById ? (staffName.get(w.decidedById) ?? null) : null, via: telegram.has(w.id) ? 'telegram' : 'dashboard', txHash: w.txHash, explorerUrl: link(w.network, w.txHash),
    })),
    investorCount: investors[0]?.total ?? 0,
    investors: investors.map((i) => ({
      id: i.id, name: i.fullName ?? i.username, username: i.username, depositedCents: centsToNumber(i.deposited), deposits: i.deposits, withdrawnCents: centsToNumber(i.withdrawn),
      balanceCents: centsToNumber(i.balance), investedCents: centsToNumber(i.invested), lastDepositAt: i.lastDepositAt && iso(i.lastDepositAt),
    })),
  };
}
