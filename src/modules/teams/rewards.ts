/**
 * Team reward (TEAM_FEATURE_PLAN.md, dhap 4: §8).
 *
 *  Cycle puron hole SEI transaction-e `TeamReward` (pending) ar protyeker bhag (`TeamRewardShare`).
 *  Admin Approve korle ek transaction-e protyeker wallet-e: ledger `team_reward` reserve_fund -> investor_available,
 *  ar taka-ta profit hishebe (`unwithdrawnProfitCents`). Reserve-e kom thakle Approve hoy na.
 *  Reject korle karon shoho notification; cycle tobuo puron-i thake.
 *
 * Ei file cycles.ts import kore na (cycles.ts ei file-ke dake).
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import type { InvestorTeam, Prisma, TeamCycle, TeamCycleMember, TeamReward } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { audience, publish } from '../../lib/live';
import { CURRENCY, centsToNumber } from '../../lib/cents';
import type { TeamRules } from '../../lib/settings';
import { AVAILABLE, post, RESERVE } from '../invest/ledger';
import { adjustWallet } from '../investor-wallet/core';
import { notify } from '../notifications/service';
import { offsetOf, page, permit, reasonField, record, stepUp, tableQuery } from '../staff/core';
import { ApiError, notFoundError, parse } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { rewardAmount, rewardRate, splitReward } from './rules';

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;
const TX = { maxWait: 10_000, timeout: 30_000 };

const dollars = (cents: bigint) => `$${(Number(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const newRef = () => `TR-${Math.floor(10_000_000 + Math.random() * 90_000_000)}`;

/* --------------------------------- create --------------------------------- */

/**
 * Cycle puron-er muhurte, team lock kora transaction-e (settleCycle theke). Je chhere geche se bhag pay na
 * (tar obodan agei bad), majhe join kora jon nijer obodan onujayi pay. Ferot dey userId -> bhag (notification-er jonno).
 */
export async function createCycleReward(tx: Tx, team: InvestorTeam, cycle: TeamCycle, seats: TeamCycleMember[], rules: TeamRules) {
  // Shuru-te lock kora bhag (0024); purono cycle-e na thakle ekhonkar niyom
  const rate = cycle.rewardRate ?? rewardRate(cycle.memberCount, rules.rewardTiers);
  const amount = rewardAmount(cycle.targetCents, rate);
  const split = splitReward(amount, seats.filter((s) => !s.leftAt));
  const shares = new Map(split.map((s) => [s.userId, s.amountCents]));
  if (amount <= 0n || !split.length) return { reward: null, shares };
  const reward = await tx.teamReward.create({
    data: {
      teamId: team.id, kind: 'cycle', cycleId: cycle.id, amountCents: amount, ratePercent: Math.round(rate * 100_000) / 1000,
      shares: { create: split.map((s) => ({ userId: s.userId, amountCents: s.amountCents, sharePercent: s.sharePercent, contributedCents: s.contributedCents })) },
    },
  });
  await tx.teamEvent.create({ data: { teamId: team.id, type: 'reward_created', meta: { rewardId: reward.id, cycle: cycle.number, amountCents: amount.toString(), ratePercent: reward.ratePercent } } });
  return { reward, shares };
}

/* --------------------------------- reserve --------------------------------- */

/** Reserve fund-er ekhon koto (ledger theke) */
export async function reserveCents(db: Db = prisma): Promise<bigint> {
  const [row] = await db.$queryRaw<{ cents: bigint | null }[]>`
    SELECT (COALESCE(SUM(CASE WHEN "toAccount" = ${RESERVE} THEN "amountCents" ELSE 0 END), 0)
          - COALESCE(SUM(CASE WHEN "fromAccount" = ${RESERVE} THEN "amountCents" ELSE 0 END), 0))::bigint AS cents
    FROM platform_ledger WHERE "toAccount" = ${RESERVE} OR "fromAccount" = ${RESERVE}`;
  return row?.cents ?? 0n;
}

/** Ek-i shomoy dui admin approve korle reserve dui bar gona na hoy */
const lockReserve = (tx: Tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('team_reward_reserve'))`;

/* --------------------------------- decide --------------------------------- */

type Decider = { req: Request; staffId: string };

const lockReward = async (tx: Tx, id: string) => {
  await tx.$queryRaw`SELECT "id" FROM "team_rewards" WHERE "id" = ${id} FOR UPDATE`;
  const r = await tx.teamReward.findUnique({ where: { id }, include: { team: true, cycle: true, shares: true } });
  if (!r) throw notFoundError('We could not find that reward.');
  if (r.status !== 'pending') throw new ApiError(409, 'already_decided', `This reward was already ${r.status}.`);
  return r;
};

const what = (r: { kind: string; cycle: TeamCycle | null; milestone: number | null }) =>
  r.kind === 'cycle' && r.cycle ? `cycle ${r.cycle.number}` : r.kind === 'milestone' ? `the ${r.milestone}-member milestone` : 'a recruit reward';

/** Approve: protyeker bhag tar wallet-e, ek transaction-e */
export async function approveReward(id: string, by: Decider, reason: string) {
  const touched: string[] = [];
  const result = await prisma.$transaction(async (tx) => {
    await lockReserve(tx);
    const r = await lockReward(tx, id);
    const reserve = await reserveCents(tx);
    if (reserve < r.amountCents) {
      throw new ApiError(409, 'reserve_low', 'The reserve fund does not have enough for this reward.', { reserveCents: centsToNumber(reserve), amountCents: centsToNumber(r.amountCents) });
    }
    const now = new Date();
    for (const s of r.shares) {
      if (s.amountCents <= 0n) continue;
      await adjustWallet(tx, s.userId, { availableCents: s.amountCents, unwithdrawnProfitCents: s.amountCents });
      const reference = newRef();
      const row = await tx.walletTransaction.create({
        data: { userId: s.userId, type: 'team_reward', status: 'completed', amountCents: s.amountCents, reference, completedAt: now, note: `${r.team.name}, ${what(r)}` },
      });
      await post(tx, { userId: s.userId, actorId: by.staffId, reference, at: now }, [
        { type: 'team_reward', from: RESERVE, to: AVAILABLE, amountCents: s.amountCents, note: `Team reward: ${r.team.name}, ${what(r)}` },
      ]);
      await tx.teamRewardShare.update({ where: { rewardId_userId: { rewardId: r.id, userId: s.userId } }, data: { walletTransactionId: row.id, paidAt: now } });
      await notify(tx, {
        userId: s.userId, type: 'team_reward_paid', title: `${r.team.name}: reward paid`,
        body: `${dollars(s.amountCents)} from ${what(r)} is in your wallet.`, link: { kind: 'transaction', id: row.id },
      });
      touched.push(s.userId);
    }
    await tx.teamReward.update({ where: { id: r.id }, data: { status: 'approved', decidedById: by.staffId, decidedAt: now } });
    await tx.teamEvent.create({ data: { teamId: r.teamId, type: 'reward_paid', actorId: by.staffId, meta: { rewardId: r.id, amountCents: r.amountCents.toString() } } });
    await record(tx, by.req, { action: 'team.reward.approve', entity: 'TeamReward', entityId: r.id, label: `${r.team.name}, ${what(r)}`, reason, changes: [{ field: 'status', before: 'pending', after: 'approved' }] });
    return r.id;
  }, TX);
  publish(touched.map(audience.investor), 'teams'); // wallet: adjustWallet nije jananay
  return result;
}

/** Reject: karon shoho; cycle tobuo puron, porer cycle cholte thake */
export async function rejectReward(id: string, by: Decider, reason: string) {
  const touched: string[] = [];
  await prisma.$transaction(async (tx) => {
    const r = await lockReward(tx, id);
    await tx.teamReward.update({ where: { id: r.id }, data: { status: 'rejected', decidedById: by.staffId, decidedAt: new Date(), rejectReason: reason } });
    for (const s of r.shares) {
      await notify(tx, { userId: s.userId, type: 'team_reward_rejected', title: `${r.team.name}: reward not approved`, body: reason, link: { kind: 'team', id: r.team.slug } });
      touched.push(s.userId);
    }
    await tx.teamEvent.create({ data: { teamId: r.teamId, type: 'reward_rejected', actorId: by.staffId, meta: { rewardId: r.id, reason } } });
    await record(tx, by.req, { action: 'team.reward.reject', entity: 'TeamReward', entityId: r.id, label: `${r.team.name}, ${what(r)}`, reason, changes: [{ field: 'status', before: 'pending', after: 'rejected' }] });
  }, TX);
  publish(touched.map(audience.investor), 'teams');
}

/* -------------------------------- investor -------------------------------- */

/** GET /api/teams/rewards/mine: amar paoa ar opekkhay thaka bhag (nijer taka, tai dollar-e) */
export async function myRewards(userId: string, limit = 50) {
  const shares = await prisma.teamRewardShare.findMany({
    where: { userId },
    include: { reward: { include: { team: { select: { name: true, slug: true, status: true } }, cycle: { select: { number: true } } } } },
    orderBy: { reward: { createdAt: 'desc' } },
    take: limit,
  });
  const sum = (s: 'pending' | 'approved') => shares.filter((x) => x.reward.status === s).reduce((n, x) => n + x.amountCents, 0n);
  return {
    currency: CURRENCY,
    pendingCents: centsToNumber(sum('pending')),
    paidCents: centsToNumber(sum('approved')),
    data: shares.map((s) => ({
      rewardId: s.rewardId,
      kind: s.reward.kind,
      milestone: s.reward.milestone,
      team: { name: s.reward.team.name, slug: s.reward.team.status === 'active' ? s.reward.team.slug : null },
      cycle: s.reward.cycle?.number ?? null,
      status: s.reward.status,
      amountCents: centsToNumber(s.amountCents),
      sharePercent: s.sharePercent,
      rewardRatePercent: s.reward.ratePercent,
      rejectReason: s.reward.status === 'rejected' ? s.reward.rejectReason : null,
      createdAt: iso(s.reward.createdAt),
      paidAt: s.paidAt ? iso(s.paidAt) : null,
      transactionId: s.walletTransactionId,
    })),
  };
}

/** Cycle history-r jonno: reward-er obostha ar % (team page-e dollar nai) */
export async function rewardStateOf(cycleIds: string[]) {
  if (!cycleIds.length) return new Map<string, { status: string; ratePercent: number | null }>();
  const rows = await prisma.teamReward.findMany({ where: { cycleId: { in: cycleIds } }, select: { cycleId: true, status: true, ratePercent: true } });
  return new Map(rows.map((r) => [r.cycleId!, { status: r.status, ratePercent: r.ratePercent }]));
}

/* ---------------------------------- admin ---------------------------------- */

type FullReward = TeamReward & {
  team: Pick<InvestorTeam, 'id' | 'name' | 'slug' | 'status'>;
  cycle: Pick<TeamCycle, 'number' | 'memberCount' | 'targetCents' | 'totalCents' | 'completedAt'> | null;
  shares: (Prisma.TeamRewardShareGetPayload<{ include: { user: { select: { id: true; username: true; accountStatus: true; kycCheck: { select: { fullName: true } } } } } }>)[];
};
const adminInclude = {
  team: { select: { id: true, name: true, slug: true, status: true } },
  cycle: { select: { number: true, memberCount: true, targetCents: true, totalCents: true, completedAt: true } },
  shares: { include: { user: { select: { id: true, username: true, accountStatus: true, kycCheck: { select: { fullName: true } } } } }, orderBy: { amountCents: 'desc' } },
} satisfies Prisma.TeamRewardInclude;

async function rewardAdminDto(r: FullReward, staffNames: Map<string, string>) {
  return {
    id: r.id,
    kind: r.kind,
    milestone: r.milestone, // milestone: 10 / 25 / 50
    forInvestorId: r.forUserId, // recruit: kon notun member-er jonno
    status: r.status,
    team: { id: r.team.id, name: r.team.name, slug: r.team.slug, status: r.team.status },
    cycle: r.cycle
      ? { number: r.cycle.number, memberCount: r.cycle.memberCount, targetCents: centsToNumber(r.cycle.targetCents), totalCents: centsToNumber(r.cycle.totalCents), completedAt: r.cycle.completedAt ? iso(r.cycle.completedAt) : null }
      : null,
    amountCents: centsToNumber(r.amountCents),
    ratePercent: r.ratePercent,
    currency: CURRENCY,
    shares: r.shares.map((s) => ({
      investor: { id: s.user.id, username: s.user.username, fullName: s.user.kycCheck?.fullName ?? s.user.username, accountStatus: s.user.accountStatus },
      amountCents: centsToNumber(s.amountCents),
      sharePercent: s.sharePercent,
      contributedCents: centsToNumber(s.contributedCents),
      paidAt: s.paidAt ? iso(s.paidAt) : null,
      transactionId: s.walletTransactionId,
    })),
    decidedBy: r.decidedById ? { kind: 'admin', id: r.decidedById, name: staffNames.get(r.decidedById) ?? 'Admin', onBehalfOf: null } : null,
    decidedAt: r.decidedAt ? iso(r.decidedAt) : null,
    rejectReason: r.rejectReason,
    createdAt: iso(r.createdAt),
  };
}

async function namesOf(rows: { decidedById: string | null }[]) {
  const ids = [...new Set(rows.flatMap((r) => r.decidedById ?? []))];
  const staff = ids.length ? await prisma.staffUser.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
  return new Map(staff.map((s) => [s.id, s.name]));
}

/** Admin team detail-er "recent rewards" */
export async function teamRewardsAdmin(teamId: string, take = 10) {
  const rows = await prisma.teamReward.findMany({ where: { teamId }, include: adminInclude, orderBy: { createdAt: 'desc' }, take });
  const names = await namesOf(rows);
  return Promise.all(rows.map((r) => rewardAdminDto(r, names)));
}

export const adminTeamRewardsRouter = Router(); // /api/admin/teams/rewards

const read = permit('investor.read');
const approve = permit('team.reward.approve');
const decider = (req: Request): Decider => ({ req, staffId: req.staff!.id });

const listQuery = tableQuery.extend({
  status: z.enum(['pending', 'approved', 'rejected'], { error: 'Unknown status.' }).optional(),
  teamId: z.string().max(64).optional(),
});

/** Reward queue: opekkhay thaka (default), reserve, mot koto opekkhay */
adminTeamRewardsRouter.get('/', read, async (req, res) => {
  const q = parse(listQuery, req.query);
  const status = q.status ?? 'pending';
  const where: Prisma.TeamRewardWhereInput = { status, ...(q.teamId ? { teamId: q.teamId } : {}) };
  const [rows, total, reserve, waiting, paidMonth] = await Promise.all([
    prisma.teamReward.findMany({ where, include: adminInclude, orderBy: { createdAt: status === 'pending' ? 'asc' : 'desc' }, skip: offsetOf(q.cursor), take: q.limit }),
    prisma.teamReward.count({ where }),
    reserveCents(),
    prisma.teamReward.aggregate({ where: { status: 'pending' }, _sum: { amountCents: true }, _count: true }),
    prisma.teamReward.aggregate({ where: { status: 'approved', decidedAt: { gte: monthStart() } }, _sum: { amountCents: true } }),
  ]);
  const names = await namesOf(rows);
  const waitingCents = waiting._sum.amountCents ?? 0n;
  res.json({
    ...page(await Promise.all(rows.map((r) => rewardAdminDto(r, names))), q, total),
    summary: {
      currency: CURRENCY,
      reserveCents: centsToNumber(reserve),
      pendingCount: waiting._count,
      pendingCents: centsToNumber(waitingCents),
      reserveCoversAll: reserve >= waitingCents,
      paidThisMonthCents: centsToNumber(paidMonth._sum.amountCents ?? 0n),
    },
  });
});

function monthStart() {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

adminTeamRewardsRouter.get('/:rewardId', read, async (req, res) => {
  const id = parse(z.string().min(1).max(64), req.params.rewardId);
  const r = await prisma.teamReward.findUnique({ where: { id }, include: adminInclude });
  if (!r) throw notFoundError('We could not find that reward.');
  const reserve = await reserveCents();
  res.json({ ...(await rewardAdminDto(r, await namesOf([r]))), reserveCents: centsToNumber(reserve), canApprove: r.status === 'pending' && reserve >= r.amountCents });
});

const decideBody = z.object({ reason: reasonField });

/** Ekshathe onekgulo: protyekta alada transaction-e, ekta na holeo baki gulo hoy */
adminTeamRewardsRouter.post('/approve', approve, stepUp, async (req, res) => {
  const body = parse(decideBody.extend({ ids: z.array(z.string().min(1).max(64)).min(1, 'Choose at least one reward.').max(50, 'Up to 50 at a time.') }), req.body);
  const results: { id: string; status: 'approved' | 'failed'; error?: { code: string; message: string } }[] = [];
  for (const id of [...new Set(body.ids)]) {
    try {
      await approveReward(id, decider(req), body.reason);
      results.push({ id, status: 'approved' });
    } catch (err) {
      const e = err as { status?: number; code?: string; message?: string };
      if (!e.status || e.status >= 500) throw err;
      results.push({ id, status: 'failed', error: { code: String(e.code), message: String(e.message) } });
    }
  }
  res.json({ results, reserveCents: centsToNumber(await reserveCents()) });
});

adminTeamRewardsRouter.post('/:rewardId/approve', approve, stepUp, async (req, res) => {
  const id = parse(z.string().min(1).max(64), req.params.rewardId);
  const { reason } = parse(decideBody, req.body ?? {});
  await approveReward(id, decider(req), reason);
  const r = await prisma.teamReward.findUniqueOrThrow({ where: { id }, include: adminInclude });
  res.json(await rewardAdminDto(r, await namesOf([r])));
});

adminTeamRewardsRouter.post('/:rewardId/reject', approve, async (req, res) => {
  const id = parse(z.string().min(1).max(64), req.params.rewardId);
  const { reason } = parse(decideBody, req.body ?? {});
  await rejectReward(id, decider(req), reason);
  const r = await prisma.teamReward.findUniqueOrThrow({ where: { id }, include: adminInclude });
  res.json(await rewardAdminDto(r, await namesOf([r])));
});
