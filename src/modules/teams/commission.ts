/**
 * Team commission (TEAM_COMMISSION_PLAN.md). Member-er protita labh (fee kata-r age) theke, shara jibon:
 *   - je anlo (User.referredById): recruiterPercent (default 5%), je team-ei thakuk
 *   - payout-er shomoy member-er team-er leader: leaderPercent (default 2%), team-er shob member-er labh theke
 * Taka reserve fund theke; member-er labh theke kichu kata hoy na. Leader nijei je anlo hole ekta-i (boro %).
 *
 * Payout-er transaction-e shudhu "due" row bose (onno wallet lock kore na, payout kokhono atke na).
 * Porer job (runCommissionTick) wallet-e dey; reserve kom hole "held", admin pore chharay.
 * "Je anlo" ekbar-i lekha: sign-up-er referral link, na hole prothom leader/moderator invite ba approve.
 *
 * Ei file teams/service.ts import kore na (service.ts ei file-ke dake).
 */
import { Router } from 'express';
import { z } from 'zod';
import type { InvestorTeam, Prisma, TeamCommission } from '@prisma/client';
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import { CURRENCY, centsToNumber } from '../../lib/cents';
import { getTeamRules } from '../../lib/settings';
import { AVAILABLE, post, RESERVE } from '../invest/ledger';
import { adjustWallet } from '../investor-wallet/core';
import { notify } from '../notifications/service';
import { offsetOf, page, permit, reasonField, record, stepUp, tableQuery } from '../staff/core';
import { parse, validationError } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { reserveCents } from './rewards';
import { commissionsFor } from './rules';

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

const dollars = (cents: bigint) => `$${(Number(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const newRef = () => `TC-${Math.floor(10_000_000 + Math.random() * 90_000_000)}`;
const BATCH = 100;
/** rewards.ts-er moto ek-i lock: reward approve ar commission ekshathe reserve dui bar gone na */
const lockReserve = (tx: Tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('team_reward_reserve'))`;

/** Taka pawar joggo: chalu investor account */
const canEarn = { role: 'USER' as const, status: 'ACTIVE' as const, accountStatus: 'active' as const };

/* --------------------------------- payout --------------------------------- */

/**
 * invest/payout.ts-er settleInvestment theke, ek-i transaction-e, labh > 0 hole.
 * Shudhu "due" row: kar, koto, ki karone. Ek payout-e ek dhoron ekbar-i (unique).
 */
export async function recordCommissions(tx: Tx, inv: { id: string; userId: string; profitCents: bigint }) {
  if (inv.profitCents <= 0n) return 0;
  const r = await getTeamRules(tx);
  if (!r.commissionEnabled) return 0;
  const investor = await tx.user.findUnique({
    where: { id: inv.userId },
    select: { referredById: true, teamMember: { select: { teamId: true, team: { select: { status: true } } } } },
  });
  if (!investor) return 0;
  const teamId = investor.teamMember?.team.status === 'active' ? investor.teamMember.teamId : null;
  const leader = teamId ? await tx.teamMember.findFirst({ where: { teamId, role: 'leader' }, select: { userId: true } }) : null;
  const ids = [investor.referredById, leader?.userId].filter((x): x is string => !!x);
  const ok = new Set((await tx.user.findMany({ where: { id: { in: ids }, ...canEarn }, select: { id: true } })).map((u) => u.id));
  const shares = commissionsFor({
    investorId: inv.userId,
    profitCents: inv.profitCents,
    recruiterId: investor.referredById && ok.has(investor.referredById) ? investor.referredById : null,
    leaderId: leader && ok.has(leader.userId) ? leader.userId : null,
    recruiterPercent: r.recruiterPercent,
    leaderPercent: r.leaderPercent,
  });
  if (!shares.length) return 0;
  const made = await tx.teamCommission.createMany({
    data: shares.map((s) => ({
      kind: s.kind, userId: s.userId, fromUserId: inv.userId, investmentId: inv.id, percent: s.percent,
      profitCents: inv.profitCents, amountCents: s.amountCents, teamId: s.kind === 'leader' || s.userId === leader?.userId ? teamId : null,
    })),
    skipDuplicates: true,
  });
  return made.count;
}

/** Reserve theke wallet-e (labh hishebe). Reserve-er hishab caller rakhe. */
async function payOne(tx: Tx, c: TeamCommission, now: Date, actorId: string | null) {
  await adjustWallet(tx, c.userId, { availableCents: c.amountCents, unwithdrawnProfitCents: c.amountCents });
  const reference = newRef();
  const label = c.kind === 'leader' ? 'Team commission (leader)' : 'Team commission';
  const row = await tx.walletTransaction.create({
    data: { userId: c.userId, type: 'team_commission', status: 'completed', amountCents: c.amountCents, reference, completedAt: now, note: `${label}: ${c.percent}% of investment ${c.investmentId}` },
  });
  await post(tx, { userId: c.userId, actorId: actorId ?? undefined, reference, at: now }, [
    { type: 'team_commission', from: RESERVE, to: AVAILABLE, amountCents: c.amountCents, note: `${label}, ${c.percent}%` },
  ]);
  await tx.teamCommission.update({ where: { id: c.id }, data: { status: 'paid', paidAt: now, walletTransactionId: row.id, ...(actorId ? { releasedById: actorId } : {}) } });
}

/**
 * Ek transaction-e kichu commission: reserve lock, ekbar gona, tarpor protita.
 * Kom porle baki gulo `held` (job theke) ba jemon chhilo (admin release theke).
 */
async function payBatch(ids: string[], now: Date, by: { staffId: string } | null) {
  return prisma.$transaction(async (tx) => {
    await lockReserve(tx);
    const rows = await tx.teamCommission.findMany({
      where: { id: { in: ids }, status: by ? { in: ['due', 'held'] } : 'due' },
      orderBy: [{ userId: 'asc' }, { createdAt: 'asc' }], // wallet lock ek-i krome (adjustWallet nije live jananay)
    });
    let reserve = await reserveCents(tx);
    const paid: TeamCommission[] = [];
    const held: string[] = [];
    for (const c of rows) {
      if (reserve < c.amountCents) {
        held.push(c.id);
        continue;
      }
      await payOne(tx, c, now, by?.staffId ?? null);
      reserve -= c.amountCents;
      paid.push(c);
    }
    if (held.length && !by) await tx.teamCommission.updateMany({ where: { id: { in: held }, status: 'due' }, data: { status: 'held', heldAt: now } });
    return { paid, held };
  }, { maxWait: 10_000, timeout: 30_000 });
}

/** Job: due commission wallet-e, tarpor ager diner jog-er notification */
export async function runCommissionTick(now: Date) {
  const due = await prisma.teamCommission.findMany({ where: { status: 'due' }, orderBy: { createdAt: 'asc' }, take: BATCH, select: { id: true } });
  let paid = 0;
  let held = 0;
  if (due.length) {
    const r = await payBatch(due.map((d) => d.id), now, null);
    paid = r.paid.length;
    held = r.held.length;
  }
  const told = await notifyDaily(now);
  return { paid, held, told };
}

const dayStart = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

/** Dine ekbar: ager din(gulo)-r paid commission jog kore ekta notification (bell bhore na jay) */
async function notifyDaily(now: Date) {
  const before = dayStart(now);
  const groups = await prisma.teamCommission.groupBy({
    by: ['userId'],
    where: { status: 'paid', notifiedAt: null, paidAt: { lt: before } },
    _sum: { amountCents: true },
    _count: true,
    take: 500,
    orderBy: { userId: 'asc' },
  });
  for (const g of groups) {
    const total = g._sum.amountCents ?? 0n;
    await prisma.$transaction(async (tx) => {
      const done = await tx.teamCommission.updateMany({ where: { userId: g.userId, status: 'paid', notifiedAt: null, paidAt: { lt: before } }, data: { notifiedAt: now } });
      if (!done.count) return;
      await notify(tx, {
        userId: g.userId, type: 'team_commission', title: `You earned ${dollars(total)} in team commission`,
        body: `From ${g._count} ${g._count === 1 ? 'profit' : 'profits'} by people you brought or lead. It is in your wallet.`,
        link: { kind: 'none' },
      });
    });
  }
  return groups.length;
}

/* ------------------------------ who brought ------------------------------- */

/** Sign-up: referral code (je anlo-r username). Bondho, bhul ba nijer hole null (sign-up atke na). */
export async function referrerForSignup(tx: Tx, code: string | undefined, username: string) {
  if (!code) return null;
  const clean = code.trim().toLowerCase();
  if (!clean || clean === username.toLowerCase()) return null;
  if (!(await getTeamRules(tx)).commissionEnabled) return null;
  const u = await tx.user.findFirst({ where: { username: clean, ...canEarn }, select: { id: true } });
  return u?.id ?? null;
}

/**
 * Team-e join-er shomoy (teams/service.ts addMember): age keu na anle, invite pathano ba request approve
 * kora leader/moderator-i "je anlo". Ekbar lekha hole ar bodlay na. Admin ba nije nije: keu na.
 */
export async function noteReferrer(tx: Tx, teamId: string, userId: string, recruiterId: string | null) {
  if (!recruiterId || recruiterId === userId) return;
  if (!(await getTeamRules(tx)).commissionEnabled) return;
  const m = await tx.teamMember.findUnique({ where: { userId: recruiterId }, select: { teamId: true, role: true } });
  if (!m || m.teamId !== teamId || m.role === 'member') return;
  await tx.user.updateMany({ where: { id: userId, referredById: null }, data: { referredById: recruiterId, referredAt: new Date() } });
}

/** Je anlo onno team-e gele / notun team khulle: tar ana manush-ra shudhu jane (keu nije theke shore na) */
export async function tellReferrals(tx: Tx, team: Pick<InvestorTeam, 'id' | 'name' | 'slug'>, userId: string) {
  if (!(await getTeamRules(tx)).commissionEnabled) return;
  const [me, people] = await Promise.all([
    tx.user.findUnique({ where: { id: userId }, select: { username: true } }),
    tx.user.findMany({
      where: { referredById: userId, OR: [{ teamMember: null }, { teamMember: { teamId: { not: team.id } } }] },
      select: { id: true },
      take: 500,
    }),
  ]);
  for (const p of people) {
    await notify(tx, {
      userId: p.id, type: 'team_referrer_moved', title: `@${me?.username} is now in ${team.name}`,
      body: 'You can ask to join their team if you like. Nothing changes unless you do.', link: { kind: 'team', id: team.slug },
    });
  }
}

/**
 * KYC approve-er por (kyc/admin.ts): referral link-e asha investor, team-e na thakle, je anlo-r team-e
 * join-er invite pay. Nije accept korle tobei join; auto na.
 */
export async function inviteFromReferrer(tx: Tx, userId: string) {
  const r = await getTeamRules(tx);
  if (!r.commissionEnabled) return;
  const u = await tx.user.findUnique({ where: { id: userId }, select: { referredById: true, teamMember: { select: { userId: true } } } });
  if (!u?.referredById || u.teamMember) return;
  const m = await tx.teamMember.findUnique({ where: { userId: u.referredById }, include: { team: true, user: { select: { username: true } } } });
  if (!m || m.team.status !== 'active') return;
  const open = await tx.teamJoinRequest.findFirst({ where: { teamId: m.teamId, userId, status: 'pending', expiresAt: { gt: new Date() } } });
  if (open) return;
  await tx.teamJoinRequest.create({
    data: { teamId: m.teamId, userId, kind: 'invite', createdById: u.referredById, expiresAt: new Date(Date.now() + r.inviteExpiryHours * 3_600_000) },
  });
  await notify(tx, {
    userId, type: 'team_invite', title: `@${m.user.username} invited you to ${m.team.name}`,
    body: `Open the team to accept or decline. The invite lasts ${r.inviteExpiryHours} hours.`, link: { kind: 'team', id: m.team.slug },
  });
}

/* -------------------------------- investor -------------------------------- */

const webOrigin = () => env.WEB_ORIGINS.split(',')[0]!.trim();
const sumOf = (rows: { _sum: { amountCents: bigint | null } }[]) => rows.reduce((n, r) => n + (r._sum.amountCents ?? 0n), 0n);

/**
 * GET /api/teams/referrals: nijer link, ke ke amar link ba invite-e eshechhe, protyeker theke koto (je anlo).
 * Leader-er commission shudhu mot: kon member-er theke koto, dekhay na (team-e kauke dollar dekhano hoy na).
 */
export async function referralsView(userId: string) {
  const r = await getTeamRules();
  const me = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { username: true } });
  const [people, byFrom, totals] = await Promise.all([
    prisma.user.findMany({
      where: { referredById: userId },
      select: { id: true, username: true, referredAt: true, teamMember: { select: { team: { select: { name: true, slug: true, status: true } } } } },
      orderBy: { referredAt: 'desc' },
      take: 200,
    }),
    prisma.teamCommission.groupBy({ by: ['fromUserId'], where: { userId, kind: 'recruiter', status: 'paid' }, _sum: { amountCents: true } }),
    prisma.teamCommission.groupBy({ by: ['kind', 'status'], where: { userId }, _sum: { amountCents: true } }),
  ]);
  const earned = new Map(byFrom.map((x) => [x.fromUserId, x._sum.amountCents ?? 0n]));
  const pick = (kind: 'recruiter' | 'leader', paid: boolean) => sumOf(totals.filter((t) => t.kind === kind && (t.status === 'paid') === paid));
  const total = await prisma.user.count({ where: { referredById: userId } });
  return {
    enabled: r.commissionEnabled,
    code: r.commissionEnabled ? me.username : null,
    link: r.commissionEnabled ? `${webOrigin()}/register?ref=${encodeURIComponent(me.username)}` : null,
    currency: CURRENCY,
    recruiterPercent: r.recruiterPercent,
    leaderPercent: r.leaderPercent,
    brought: total,
    earnedCents: centsToNumber(pick('recruiter', true)),
    leaderEarnedCents: centsToNumber(pick('leader', true)),
    pendingCents: centsToNumber(pick('recruiter', false) + pick('leader', false)),
    people: people.map((p) => ({
      username: p.username,
      since: p.referredAt ? iso(p.referredAt) : null,
      team: p.teamMember && p.teamMember.team.status === 'active' ? { name: p.teamMember.team.name, slug: p.teamMember.team.slug } : null,
      earnedCents: centsToNumber(earned.get(p.id) ?? 0n),
    })),
  };
}

const mineQuery = z.object({ cursor: z.string().regex(/^\d+$/).optional(), limit: z.coerce.number().int().min(1).max(100).default(20) });

/** GET /api/teams/commissions/mine: protita commission. Leader-er gulo-te kar labh, ta nai (shudhu team). */
export async function myCommissions(userId: string, query: unknown) {
  const q = parse(mineQuery, query);
  const skip = Number(q.cursor ?? 0);
  const rows = await prisma.teamCommission.findMany({
    where: { userId },
    include: { fromUser: { select: { username: true } }, team: { select: { name: true } } },
    orderBy: { createdAt: 'desc' },
    skip,
    take: q.limit + 1,
  });
  const more = rows.length > q.limit;
  return {
    currency: CURRENCY,
    data: rows.slice(0, q.limit).map((c) => ({
      id: c.id,
      kind: c.kind,
      status: c.status === 'paid' ? 'paid' : 'pending',
      percent: c.percent,
      amountCents: centsToNumber(c.amountCents),
      from: c.kind === 'recruiter' ? c.fromUser.username : null,
      team: c.team?.name ?? null,
      createdAt: iso(c.createdAt),
      paidAt: c.paidAt ? iso(c.paidAt) : null,
    })),
    nextCursor: more ? String(skip + q.limit) : null,
  };
}

/* ---------------------------------- admin ---------------------------------- */

function monthStart() {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

/** Admin overview-er team card ar commission page-er mathay */
export async function commissionTotals(db: Db = prisma) {
  const since = monthStart();
  const [month, held] = await Promise.all([
    db.teamCommission.groupBy({ by: ['kind'], where: { status: 'paid', paidAt: { gte: since } }, _sum: { amountCents: true } }),
    db.teamCommission.aggregate({ where: { status: 'held' }, _sum: { amountCents: true }, _count: true }),
  ]);
  const kind = (k: 'recruiter' | 'leader') => month.find((m) => m.kind === k)?._sum.amountCents ?? 0n;
  return {
    paidThisMonthCents: centsToNumber(kind('recruiter') + kind('leader')),
    recruiterThisMonthCents: centsToNumber(kind('recruiter')),
    leaderThisMonthCents: centsToNumber(kind('leader')),
    heldCount: held._count,
    heldCents: centsToNumber(held._sum.amountCents ?? 0n),
  };
}

const norm = (s: string | null | undefined) => (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

export const adminTeamCommissionsRouter = Router(); // /api/admin/teams/commissions
const read = permit('investor.read');
const release = permit('team.reward.approve');

const listQuery = tableQuery.extend({
  status: z.enum(['due', 'paid', 'held'], { error: 'Unknown status.' }).optional(),
  kind: z.enum(['recruiter', 'leader'], { error: 'Unknown kind.' }).optional(),
  userId: z.string().max(64).optional(),
  fromUserId: z.string().max(64).optional(),
});

/**
 * Commission list (notun age). `sameName`: je pelo ar jar labh, KYC-r naam ek (nijer dui account hote pare).
 * summary: ei mash-e koto gelo, koto atke ache, reserve, ar ei mash-e shobcheye beshi pawa 5 jon.
 */
adminTeamCommissionsRouter.get('/', read, async (req, res) => {
  const q = parse(listQuery, req.query);
  const where: Prisma.TeamCommissionWhereInput = {
    ...(q.status ? { status: q.status } : {}),
    ...(q.kind ? { kind: q.kind } : {}),
    ...(q.userId ? { userId: q.userId } : {}),
    ...(q.fromUserId ? { fromUserId: q.fromUserId } : {}),
  };
  const who = { select: { id: true, username: true, kycCheck: { select: { fullName: true } } } };
  const [rows, total, totals, reserve, top] = await Promise.all([
    prisma.teamCommission.findMany({ where, include: { user: who, fromUser: who, team: { select: { id: true, name: true } } }, orderBy: { createdAt: 'desc' }, skip: offsetOf(q.cursor), take: q.limit }),
    prisma.teamCommission.count({ where }),
    commissionTotals(),
    reserveCents(),
    prisma.teamCommission.groupBy({ by: ['userId'], where: { status: 'paid', paidAt: { gte: monthStart() } }, _sum: { amountCents: true }, orderBy: { _sum: { amountCents: 'desc' } }, take: 5 }),
  ]);
  const topUsers = await prisma.user.findMany({ where: { id: { in: top.map((t) => t.userId) } }, select: { id: true, username: true } });
  res.json({
    ...page(
      rows.map((c) => ({
        id: c.id,
        kind: c.kind,
        status: c.status,
        percent: c.percent,
        profitCents: centsToNumber(c.profitCents),
        amountCents: centsToNumber(c.amountCents),
        earner: { id: c.user.id, username: c.user.username },
        from: { id: c.fromUser.id, username: c.fromUser.username },
        team: c.team,
        investmentId: c.investmentId,
        sameName: !!norm(c.user.kycCheck?.fullName) && norm(c.user.kycCheck?.fullName) === norm(c.fromUser.kycCheck?.fullName),
        createdAt: iso(c.createdAt),
        paidAt: c.paidAt ? iso(c.paidAt) : null,
        heldAt: c.heldAt ? iso(c.heldAt) : null,
      })),
      q,
      total,
    ),
    summary: {
      currency: CURRENCY,
      ...totals,
      reserveCents: centsToNumber(reserve),
      topThisMonth: top.map((t) => ({ id: t.userId, username: topUsers.find((u) => u.id === t.userId)?.username ?? null, amountCents: centsToNumber(t._sum.amountCents ?? 0n) })),
    },
  });
});

const releaseBody = z.object({
  reason: reasonField,
  ids: z.array(z.string().min(1).max(64)).min(1, 'Choose at least one commission.').max(200, 'Up to 200 at a time.').optional(),
  all: z.literal(true).optional(),
}).refine((b) => !!b.ids !== !!b.all, 'Send ids, or all: true.');

/** Atke thaka (reserve kom chhilo) commission chharano: reserve jotota dey. Authenticator code ar karon. */
adminTeamCommissionsRouter.post('/release', release, stepUp, async (req, res) => {
  const body = parse(releaseBody, req.body);
  const ids = body.ids ?? (await prisma.teamCommission.findMany({ where: { status: 'held' }, orderBy: { createdAt: 'asc' }, take: 200, select: { id: true } })).map((c) => c.id);
  if (!ids.length) throw validationError({}, 'No commission is waiting.');
  const now = new Date();
  const r = await payBatch(ids, now, { staffId: req.staff!.id });
  const paidCents = r.paid.reduce((n, c) => n + c.amountCents, 0n);
  await prisma.$transaction((tx) =>
    record(tx, req, { action: 'team.commission.release', entity: 'TeamCommission', entityId: ids[0]!, label: `${r.paid.length} commissions, ${dollars(paidCents)}`, reason: body.reason }),
  );
  res.json({ paid: r.paid.length, paidCents: centsToNumber(paidCents), stillHeld: r.held.length });
});
