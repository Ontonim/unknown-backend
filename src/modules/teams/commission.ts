/**
 * Team commission (TEAM_LEADER_COMMISSION_PLAN.md). Member-er protita labh (fee kata-r age) theke:
 *   - leader: leaderPercent (default 5%), jodi member je team theke invest korechhe payout porjonto ektana shekhane thake.
 *     Majhe chharle oi investment-e keu pay na, fire ashleo na
 *   - je anlo (User.referredById): recruiterPercent, default 0 (bondho). Admin chalu korle shara jibon, je team-ei thakuk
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
import { getTeamRules, type TeamRules } from '../../lib/settings';
import { markInvestor } from '../../lib/live';
import { AVAILABLE, postMany, RESERVE } from '../invest/ledger';
import { notify, notifyMany } from '../notifications/service';
import { offsetOf, page, permit, reasonField, record, stepUp, tableQuery } from '../staff/core';
import { parse, validationError } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { reserveCents } from './rewards';
import { commissionsFor, stayedInTeam } from './rules';

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

const dollars = (cents: bigint) => `$${(Number(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const newRef = () => `TC-${Math.floor(10_000_000 + Math.random() * 90_000_000)}`;
const BATCH = 50;
/** rewards.ts-er moto ek-i lock: reward approve ar commission ekshathe reserve dui bar gone na */
const lockReserve = (tx: Tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('team_reward_reserve'))`;

/** Taka pawar joggo: chalu investor account */
const canEarn = { role: 'USER' as const, status: 'ACTIVE' as const, accountStatus: 'active' as const };

/* --------------------------------- payout --------------------------------- */

const earnerFields = { id: true, role: true, status: true, accountStatus: true } as const;
const earns = (u: { role: string; status: string; accountStatus: string } | null | undefined): boolean =>
  !!u && u.role === canEarn.role && u.status === canEarn.status && u.accountStatus === canEarn.accountStatus;

/** `teamId`, `investedAt`: invest-er shomoyer team ar shomoy (ListedInvestment.teamId, createdAt) */
type Paid = { id: string; userId: string; profitCents: bigint; teamId: string | null; investedAt: Date };

/**
 * invest/payout.ts-er settleInvestment theke, ek-i transaction-e, labh > 0 hole.
 * Shudhu "due" row: kar, koto, ki karone. Ek payout-e ek dhoron ekbar-i (unique).
 * `rules` caller age (cache theke) pore dile tx-e ar query na.
 */
export function recordCommissions(tx: Tx, inv: Paid, rules?: TeamRules) {
  return recordCommissionsMany(tx, [inv], rules);
}

/**
 * Onek payout ekshathe: shob investor-er je anlo, team ar leader ek query-te, shob row ek createMany-te.
 * Query 2 ta, payout joto-i hok (rules dile). O(N).
 */
export async function recordCommissionsMany(tx: Tx, invs: Paid[], rules?: TeamRules): Promise<number> {
  const withProfit = invs.filter((i) => i.profitCents > 0n);
  if (!withProfit.length) return 0;
  const r = rules ?? (await getTeamRules(tx));
  if (!r.commissionEnabled) return 0;
  const investors = await tx.user.findMany({
    where: { id: { in: [...new Set(withProfit.map((i) => i.userId))] } },
    select: {
      id: true,
      referredById: true,
      referredBy: { select: earnerFields },
      teamMember: { select: { teamId: true, joinedAt: true, team: { select: { status: true, members: { where: { role: 'leader' }, take: 1, select: { user: { select: earnerFields } } } } } } },
    },
  });
  const byId = new Map(investors.map((u) => [u.id, u]));
  const data: Prisma.TeamCommissionCreateManyInput[] = [];
  for (const inv of withProfit) {
    const investor = byId.get(inv.userId);
    if (!investor) continue;
    const member = investor.teamMember;
    const teamId = member?.team.status === 'active' && stayedInTeam(member, inv) ? member.teamId : null;
    const leaderUser = teamId ? member?.team.members[0]?.user ?? null : null;
    const shares = commissionsFor({
      investorId: inv.userId,
      profitCents: inv.profitCents,
      recruiterId: investor.referredById && earns(investor.referredBy) ? investor.referredById : null,
      leaderId: leaderUser && earns(leaderUser) ? leaderUser.id : null,
      recruiterPercent: r.recruiterPercent,
      leaderPercent: r.leaderPercent,
    });
    for (const s of shares) {
      data.push({
        kind: s.kind, userId: s.userId, fromUserId: inv.userId, investmentId: inv.id, percent: s.percent,
        profitCents: inv.profitCents, amountCents: s.amountCents, teamId: s.kind === 'leader' || s.userId === leaderUser?.id ? teamId : null,
      });
    }
  }
  if (!data.length) return 0;
  return (await tx.teamCommission.createMany({ data, skipDuplicates: true })).count;
}

/** Ek batch-e protita reference alada, jate wallet transaction-er id commission-e melano jay */
function newRefs(n: number) {
  const refs = new Set<string>();
  while (refs.size < n) refs.add(newRef());
  return [...refs];
}

/**
 * Reserve theke wallet-e (labh hishebe), shob ekshathe. Reserve-er hishab caller rakhe.
 * User proti jog kore wallet ekbar bare; wallet lock userId-er krome (ager moto).
 * Query 7 ta, commission joto-i hok (ager payOne-e protita-y ~4). Memory-te O(N log U).
 */
async function payAll(tx: Tx, rows: TeamCommission[], now: Date, actorId: string | null) {
  if (!rows.length) return;
  const byUser = new Map<string, bigint>();
  for (const c of rows) byUser.set(c.userId, (byUser.get(c.userId) ?? 0n) + c.amountCents);
  const userIds = [...byUser.keys()].sort();
  const sums = userIds.map((u) => String(byUser.get(u)));
  for (const u of userIds) markInvestor(u); // live: oi investor-er screen bodlay
  await tx.investorWallet.createMany({ data: userIds.map((userId) => ({ userId })), skipDuplicates: true });
  await tx.$queryRaw`SELECT "userId" FROM investor_wallets WHERE "userId" = ANY(${userIds}::text[]) ORDER BY "userId" FOR UPDATE`;
  await tx.$executeRaw`UPDATE investor_wallets w
    SET "availableCents" = w."availableCents" + d.cents, "unwithdrawnProfitCents" = w."unwithdrawnProfitCents" + d.cents, "updatedAt" = (now() AT TIME ZONE 'utc')
    FROM unnest(${userIds}::text[], ${sums}::text[]::bigint[]) AS d("userId", cents)
    WHERE w."userId" = d."userId"`;

  const refs = newRefs(rows.length);
  const label = (c: TeamCommission) => (c.kind === 'leader' ? 'Team commission (leader)' : 'Team commission');
  const made = await tx.walletTransaction.createManyAndReturn({
    data: rows.map((c, i) => ({
      userId: c.userId, type: 'team_commission', status: 'completed', amountCents: c.amountCents, reference: refs[i]!, completedAt: now,
      note: `${label(c)}: ${c.percent}% of investment ${c.investmentId}`,
    })),
    select: { id: true, reference: true },
  });
  const txIdByRef = new Map(made.map((m) => [m.reference, m.id]));
  await postMany(tx, rows.map((c, i) => ({
    about: { userId: c.userId, actorId: actorId ?? undefined, reference: refs[i], at: now },
    entries: [{ type: 'team_commission', from: RESERVE, to: AVAILABLE, amountCents: c.amountCents, note: `${label(c)}, ${c.percent}%` }],
  })));

  const ids = rows.map((c) => c.id);
  const txIds = refs.map((r) => txIdByRef.get(r)!);
  await tx.teamCommission.updateMany({ where: { id: { in: ids } }, data: { status: 'paid', paidAt: now, ...(actorId ? { releasedById: actorId } : {}) } });
  await tx.$executeRaw`UPDATE team_commissions t SET "walletTransactionId" = d.wt
    FROM unnest(${ids}::text[], ${txIds}::text[]) AS d(id, wt)
    WHERE t.id = d.id`;
}

/**
 * Ek transaction-e kichu commission: reserve lock, ekbar gona, memory-te kon gulo pay hobe thik kore, tarpor ekshathe.
 * Kom porle baki gulo `held` (job theke) ba jemon chhilo (admin release theke).
 */
async function payBatch(ids: string[], now: Date, by: { staffId: string } | null) {
  return prisma.$transaction(async (tx) => {
    await lockReserve(tx);
    const rows = await tx.teamCommission.findMany({
      where: { id: { in: ids }, status: by ? { in: ['due', 'held'] } : 'due' },
      orderBy: [{ userId: 'asc' }, { createdAt: 'asc' }],
    });
    let reserve = await reserveCents(tx);
    const paid: TeamCommission[] = [];
    const held: string[] = [];
    for (const c of rows) {
      if (reserve < c.amountCents) {
        held.push(c.id);
        continue;
      }
      reserve -= c.amountCents;
      paid.push(c);
    }
    await payAll(tx, paid, now, by?.staffId ?? null);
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
  if (!groups.length) return 0;
  // Shob user ek transaction-e: claim (RETURNING) theke jog, tai dui server-e cholleo ek-i taka dubar na. Query 3 ta.
  return prisma.$transaction(async (tx) => {
    const done = await tx.teamCommission.updateManyAndReturn({
      where: { userId: { in: groups.map((g) => g.userId) }, status: 'paid', notifiedAt: null, paidAt: { lt: before } },
      data: { notifiedAt: now },
      select: { userId: true, amountCents: true },
    });
    const byUser = new Map<string, { total: bigint; count: number }>();
    for (const c of done) {
      const s = byUser.get(c.userId) ?? { total: 0n, count: 0 };
      s.total += c.amountCents;
      s.count += 1;
      byUser.set(c.userId, s);
    }
    await notifyMany(tx, [...byUser].map(([userId, s]) => ({
      userId, type: 'team_commission', title: `You earned ${dollars(s.total)} in team commission`,
      body: `From ${s.count} member ${s.count === 1 ? 'profit' : 'profits'}. It is in your wallet.`,
      link: { kind: 'none' },
    })));
    return byUser.size;
  });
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
  await notifyMany(tx, people.map((p) => ({
    userId: p.id, type: 'team_referrer_moved' as const, title: `@${me?.username} is now in ${team.name}`,
    body: 'You can ask to join their team if you like. Nothing changes unless you do.', link: { kind: 'team' as const, id: team.slug },
  })));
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
