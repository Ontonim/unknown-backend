/**
 * /api/admin/teams: admin investor team dekhe ar thik kore (TEAM_FEATURE_PLAN.md, dhap 6).
 * Protita bodol-e karon lage, ar SEI transaction-e AuditLog-e jay. Niyom (leader ek jon, moderator-er
 * shima, ek jon ek team) investor app-er shomoy ja, ekhaneo ta-i: helper gulo service.ts-er.
 */
import { Router } from 'express';
import { z } from 'zod';
import { Prisma, type InvestorTeam, type TeamMember } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { audience, publish } from '../../lib/live';
import { CURRENCY, centsToNumber } from '../../lib/cents';
import { RUNNING } from '../invest/dto';
import { notify } from '../notifications/service';
import { diff, offsetOf, page, permit, reasonField, reasonOf, record, stepUp, tableQuery } from '../staff/core';
import { ApiError, notFoundError, parse, validationError } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { deleteFile } from '../vestora/core/storage';
import { descriptionField, nameField, slugField, who } from './routes';
import { moderatorLimit, needPercent, percentOf } from './rules';
import { boardRows, openCycleOf } from './cycles';
import { benefitsOf } from './benefits';
import { adminTeamRewardsRouter, teamRewardsAdmin } from './rewards';
import { adminTeamCommissionsRouter } from './commission';
import { getTeamRules } from '../../lib/settings';
import {
  closeTeam, decideIn, dropMember, event, inviteIn, isUnique, live, lockTeam, logoUrl, noTeam, passLeadership,
  refreshTeam, setLeader, slugTaken, tell, trimModerators, TX, type Tx,
} from './service';

export const adminTeamsRouter = Router(); // /api/admin/teams (staffAuth, adminOnly)

// Dhap 4: reward queue. `/:id`-er AGE, na hole 'rewards' team id hoye jay
adminTeamsRouter.use('/rewards', adminTeamRewardsRouter);
adminTeamsRouter.use('/commissions', adminTeamCommissionsRouter);

const read = permit('investor.read');
const edit = permit('investor.edit');

const idOf = (raw: unknown) => parse(z.string().min(1).max(64), raw);
const nameOf = (u: { username: string; kycCheck: { fullName: string | null } | null }) => u.kycCheck?.fullName ?? u.username;
const person = { select: { id: true, username: true, kycCheck: { select: { fullName: true } } } } as const;
const toPerson = (u: { id: string; username: string; kycCheck: { fullName: string | null } | null }) => ({ id: u.id, username: u.username, fullName: nameOf(u) });

/* ---------------------------------- list ---------------------------------- */

const listInclude = {
  members: { where: { role: 'leader' as const }, select: { user: person } },
} satisfies Prisma.InvestorTeamInclude;

/** Team -> tar member-der ekhon cholte thaka investment-er jog */
async function runningByTeam(teamIds: string[]): Promise<Map<string, bigint>> {
  if (!teamIds.length) return new Map();
  const rows = await prisma.$queryRaw<{ teamId: string; cents: bigint }[]>`
    SELECT m."teamId", SUM(i."amountCents")::bigint AS cents
    FROM "team_members" m
    JOIN "listed_investments" i ON i."userId" = m."userId" AND i."status"::text IN (${Prisma.join([...RUNNING])})
    WHERE m."teamId" IN (${Prisma.join(teamIds)})
    GROUP BY m."teamId"`;
  return new Map(rows.map((r) => [r.teamId, r.cents]));
}

/** Team -> koyta khola request / invite */
async function openByTeam(teamIds: string[]) {
  const rows = await prisma.teamJoinRequest.groupBy({ by: ['teamId', 'kind'], where: { teamId: { in: teamIds }, ...live() }, _count: true });
  return (id: string, kind: 'request' | 'invite') => rows.find((r) => r.teamId === id && r.kind === kind)?._count ?? 0;
}

async function rowsOf(teams: Prisma.InvestorTeamGetPayload<{ include: typeof listInclude }>[]) {
  const ids = teams.map((t) => t.id);
  const [running, open, last] = await Promise.all([
    runningByTeam(ids),
    openByTeam(ids),
    prisma.teamEvent.groupBy({ by: ['teamId'], where: { teamId: { in: ids } }, _max: { at: true } }),
  ]);
  return teams.map((t) => ({
    id: t.id,
    name: t.name,
    slug: t.slug,
    logoUrl: t.status === 'active' ? logoUrl(t) : null,
    status: t.status,
    memberCount: t.memberCount,
    cyclesCompleted: t.cyclesCompleted,
    hideOnBoard: t.hideOnBoard,
    activeMembers: t.activeMembers,
    benefitLevel: t.benefitLevel,
    leader: t.members[0] ? toPerson(t.members[0].user) : null,
    waitingRequests: open(t.id, 'request'),
    openInvites: open(t.id, 'invite'),
    currency: CURRENCY,
    investedNowCents: centsToNumber(running.get(t.id) ?? 0n),
    createdAt: iso(t.createdAt),
    closedAt: t.closedAt && iso(t.closedAt),
    lastEventAt: ((at) => at && iso(at))(last.find((e) => e.teamId === t.id)?._max.at ?? null),
  }));
}

const listQuery = tableQuery.extend({
  status: z.enum(['active', 'closed']).optional(),
  waiting: z.enum(['yes']).optional(), // join request-er uttor baki
});

adminTeamsRouter.get('/', read, async (req, res) => {
  const q = parse(listQuery, req.query);
  const has = (value: string) => ({ contains: value, mode: 'insensitive' as const });
  const search = q.q?.replace(/^@/, '');
  const where: Prisma.InvestorTeamWhereInput = {
    ...(q.status ? { status: q.status } : {}),
    ...(q.waiting ? { requests: { some: { kind: 'request', ...live() } } } : {}),
    ...(search
      ? { OR: [{ id: search }, { name: has(search) }, { slug: has(search) }, { members: { some: { user: { OR: [{ username: has(search) }, { kycCheck: { fullName: has(search) } }] } } } }] }
      : {}),
  };
  const skip = offsetOf(q.cursor);
  const key = q.sort?.replace(/^-/, '');
  const dir = q.sort?.startsWith('-') ? ('desc' as const) : ('asc' as const);

  if (key === 'investedNowCents') {
    // Jog alada table-e: id shajiye tarpor page
    const all = (await prisma.investorTeam.findMany({ where, select: { id: true } })).map((t) => t.id);
    const sums = await runningByTeam(all);
    const sign = dir === 'asc' ? 1 : -1;
    const ids = all.sort((a, b) => sign * Number((sums.get(a) ?? 0n) - (sums.get(b) ?? 0n)) || a.localeCompare(b)).slice(skip, skip + q.limit);
    const found = await prisma.investorTeam.findMany({ where: { id: { in: ids } }, include: listInclude });
    res.json(page(await rowsOf(ids.flatMap((id) => found.find((t) => t.id === id) ?? [])), q, all.length));
    return;
  }
  const order =
    key === 'name' ? { name: dir } : key === 'memberCount' ? { memberCount: dir } : key === 'cyclesCompleted' ? { cyclesCompleted: dir } : key === 'activeMembers' ? { activeMembers: dir } : { createdAt: key === 'createdAt' ? dir : ('desc' as const) };
  const [total, teams] = await Promise.all([
    prisma.investorTeam.count({ where }),
    prisma.investorTeam.findMany({ where, include: listInclude, orderBy: [order, { id: 'asc' }], skip, take: q.limit }),
  ]);
  res.json(page(await rowsOf(teams), q, total));
});

/** List-er upor-er char-ta shongkhya */
adminTeamsRouter.get('/summary', read, async (_req, res) => {
  const [active, members, waiting, sum, cycles] = await Promise.all([
    prisma.investorTeam.count({ where: { status: 'active' } }),
    prisma.teamMember.count(),
    prisma.teamJoinRequest.count({ where: { kind: 'request', ...live(), team: { status: 'active' } } }),
    prisma.listedInvestment.aggregate({ where: { status: { in: [...RUNNING] }, user: { teamMember: { isNot: null } } }, _sum: { amountCents: true } }),
    prisma.teamCycle.groupBy({ by: ['status'], where: { status: { in: ['open', 'completed'] } }, _count: true }),
  ]);
  // Dhap 3: ei mashe koto withdraw fee maaf (shudhu report)
  const month = new Date();
  month.setUTCDate(1);
  month.setUTCHours(0, 0, 0, 0);
  const [waived, early, fee] = await Promise.all([
    prisma.cryptoWithdrawal.aggregate({ where: { state: 'completed', feeWaivedCents: { gt: 0n }, requestedAt: { gte: month } }, _sum: { feeWaivedCents: true } }),
    prisma.investorTeam.count({ where: { status: 'active', benefitLevel: { gte: 1 } } }),
    prisma.investorTeam.count({ where: { status: 'active', benefitLevel: { gte: 2 } } }),
  ]);
  const cycleCount = (s: 'open' | 'completed') => cycles.find((c) => c.status === s)?._count ?? 0;
  res.json({
    activeTeams: active, members, waitingRequests: waiting, currency: CURRENCY, investedNowCents: centsToNumber(sum._sum.amountCents ?? 0n),
    runningCycles: cycleCount('open'), cyclesCompleted: cycleCount('completed'),
    earlyAccessTeams: early, feeWaiverTeams: fee, feesWaivedThisMonthCents: centsToNumber(waived._sum.feeWaivedCents ?? 0n),
  });
});

/* --------------------------------- detail --------------------------------- */

const RANK = { leader: 0, moderator: 1, member: 2 };

async function teamAdmin(id: string) {
  const team = await prisma.investorTeam.findUnique({ where: { id }, include: listInclude });
  if (!team) throw noTeam();
  const [[row], members, open] = await Promise.all([
    rowsOf([team]),
    prisma.teamMember.findMany({ where: { teamId: id }, include: { user: { include: { kycCheck: { select: { fullName: true } } } } }, orderBy: { joinedAt: 'asc' } }),
    prisma.teamJoinRequest.findMany({ where: { teamId: id, ...live() }, include: { user: person }, orderBy: { createdAt: 'desc' } }),
  ]);
  const userIds = members.map((m) => m.userId);
  const [sums, recent] = await Promise.all([
    prisma.listedInvestment.groupBy({ by: ['userId', 'status'], where: { userId: { in: userIds }, status: { not: 'cancelled' } }, _sum: { amountCents: true }, _count: true }),
    prisma.listedInvestment.findMany({ where: { userId: { in: userIds } }, include: { product: { select: { name: true } }, user: person }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 10 }),
  ]);
  const isRunning = (s: string) => (RUNNING as readonly string[]).includes(s);
  const money = (userId: string, running: boolean) => {
    const mine = sums.filter((s) => s.userId === userId && (!running || isRunning(s.status)));
    return { cents: centsToNumber(mine.reduce((n, s) => n + (s._sum.amountCents ?? 0n), 0n)), count: mine.reduce((n, s) => n + s._count, 0) };
  };
  return {
    ...row!,
    description: team.description,
    memberVisibility: team.memberVisibility,
    moderatorLimit: moderatorLimit(team.memberCount, (await getTeamRules()).moderatorTiers),
    rank: ((r) => (r ? Number(r.rank) : null))((await boardRows(prisma, { teamId: id }))[0]),
    cycle: await cycleAdmin(id, team.memberCount),
    benefits: await benefitsOf(team),
    rewards: await teamRewardsAdmin(id),
    members: members
      .sort((a, b) => RANK[a.role] - RANK[b.role] || a.joinedAt.getTime() - b.joinedAt.getTime())
      .map((m) => ({
        ...toPerson(m.user),
        role: m.role,
        status: m.user.accountStatus,
        joinedAt: iso(m.joinedAt),
        lastSeenAt: ((at) => at && iso(at))(m.user.lastSeenAt ?? m.user.lastLoginAt),
        investedNowCents: money(m.userId, true).cents,
        runningCount: money(m.userId, true).count,
        investedTotalCents: money(m.userId, false).cents,
      })),
    open: open.map((r) => ({ id: r.id, kind: r.kind, investor: toPerson(r.user), createdAt: iso(r.createdAt), expiresAt: iso(r.expiresAt) })),
    recentInvestments: recent.map((i) => ({
      id: i.id, investor: toPerson(i.user), productName: i.product.name, plan: i.plan, status: i.status, amountCents: centsToNumber(i.amountCents), createdAt: iso(i.createdAt),
    })),
  };
}

/** Cholte thaka cycle, admin-er jonno dollar shoho */
async function cycleAdmin(teamId: string, memberCount: number) {
  const [cycle, rules] = await Promise.all([openCycleOf(prisma, teamId), getTeamRules()]);
  if (!cycle) return null;
  const seats = await prisma.teamCycleMember.findMany({ where: { cycleId: cycle.id }, include: { user: person }, orderBy: [{ leftAt: { sort: 'desc', nulls: 'first' } }, { contributedCents: 'desc' }] });
  const inTeam = seats.filter((s) => !s.leftAt);
  const behind = inTeam.filter((s) => s.required && s.contributedCents < cycle.minimumCents).length;
  return {
    id: cycle.id,
    number: cycle.number,
    status: memberCount >= rules.minMembersForCycle ? 'running' : 'paused',
    startedAt: iso(cycle.startedAt),
    cycleMembers: cycle.memberCount,
    currency: CURRENCY,
    targetCents: centsToNumber(cycle.targetCents),
    minimumCents: centsToNumber(cycle.minimumCents),
    totalCents: centsToNumber(cycle.totalCents),
    progressPercent: percentOf(cycle.totalCents, cycle.targetCents),
    behindCount: behind,
    members: seats.map((s) => ({
      ...toPerson(s.user),
      required: s.required,
      contributedCents: centsToNumber(s.contributedCents),
      percent: percentOf(s.contributedCents, cycle.targetCents),
      needPercent: s.required && !s.leftAt ? needPercent(s.contributedCents, cycle.minimumCents, cycle.targetCents) : 0,
      joinedAt: iso(s.joinedAt),
      leftAt: s.leftAt && iso(s.leftAt),
      remindedAt: s.remindedAt && iso(s.remindedAt),
    })),
  };
}

adminTeamsRouter.get('/:id', read, async (req, res) => {
  res.json(await teamAdmin(idOf(req.params.id)));
});

/** Shob cycle (cholte thaka shoho), notun age */
adminTeamsRouter.get('/:id/cycles', read, async (req, res) => {
  const teamId = idOf(req.params.id);
  const q = parse(tableQuery, req.query);
  const [total, rows] = await Promise.all([
    prisma.teamCycle.count({ where: { teamId } }),
    prisma.teamCycle.findMany({
      where: { teamId }, orderBy: { number: 'desc' }, skip: offsetOf(q.cursor), take: q.limit,
      include: { reward: { select: { id: true, status: true, amountCents: true, ratePercent: true } } },
    }),
  ]);
  res.json(
    page(
      rows.map((c) => ({
        id: c.id, number: c.number, status: c.status, cycleMembers: c.memberCount, currency: CURRENCY,
        targetCents: centsToNumber(c.targetCents), minimumCents: centsToNumber(c.minimumCents), totalCents: centsToNumber(c.totalCents),
        progressPercent: percentOf(c.totalCents, c.targetCents), startedAt: iso(c.startedAt), completedAt: c.completedAt && iso(c.completedAt),
        reward: c.reward ? { id: c.reward.id, status: c.reward.status, amountCents: centsToNumber(c.reward.amountCents), ratePercent: c.reward.ratePercent } : null,
      })),
      q,
      total,
    ),
  );
});

/** Team-er itihash, notun age. Actor investor, admin ba system hote pare. */
adminTeamsRouter.get('/:id/events', read, async (req, res) => {
  const teamId = idOf(req.params.id);
  const q = parse(tableQuery, req.query);
  const [total, rows] = await Promise.all([
    prisma.teamEvent.count({ where: { teamId } }),
    prisma.teamEvent.findMany({ where: { teamId }, orderBy: [{ at: 'desc' }, { id: 'desc' }], skip: offsetOf(q.cursor), take: q.limit }),
  ]);
  const meta = (e: (typeof rows)[number]) => (e.meta ?? {}) as { role?: string; fields?: string[]; from?: string };
  const ids = [...new Set(rows.flatMap((e) => [e.userId, e.actorId, meta(e).from].filter((x): x is string => !!x)))];
  const [users, staff] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: ids } }, ...person }),
    prisma.staffUser.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
  ]);
  const investor = (id: string | null | undefined) => {
    const u = id ? users.find((x) => x.id === id) : null;
    return u ? toPerson(u) : null;
  };
  const actor = (id: string | null) => {
    const admin = staff.find((s) => s.id === id);
    if (admin) return { kind: 'admin', id: admin.id, name: admin.name };
    const u = investor(id);
    return u ? { kind: 'investor', id: u.id, name: u.username } : { kind: 'system', id: 'system', name: 'System' };
  };
  res.json(
    page(
      rows.map((e) => ({ id: e.id, type: e.type, at: iso(e.at), investor: investor(e.userId), actor: actor(e.actorId), role: meta(e).role ?? null, fields: meta(e).fields ?? [], previousLeader: investor(meta(e).from) })),
      q,
      total,
    ),
  );
});

/* ---------------------------------- edit ---------------------------------- */

const audited = (team: Pick<InvestorTeam, 'id' | 'name'>, action: string, reason: string) => ({ action: `investor_team.${action}`, entity: 'InvestorTeam', entityId: team.id, label: team.name, reason });

const usernameOf = async (tx: Tx, id: string) => (await tx.user.findUniqueOrThrow({ where: { id }, select: { username: true } })).username;

async function memberIn(tx: Tx, teamId: string, userId: string): Promise<TeamMember> {
  const m = await tx.teamMember.findUnique({ where: { userId } });
  if (!m || m.teamId !== teamId) throw notFoundError('That investor is not in this team.');
  return m;
}

const patchBody = z.object({
  name: nameField.optional(),
  slug: slugField.optional(),
  description: descriptionField.optional(),
  memberVisibility: z.enum(['public', 'members', 'private']).optional(),
  hideOnBoard: z.boolean().optional(),
  reason: reasonField,
});

adminTeamsRouter.patch('/:id', edit, async (req, res) => {
  const id = idOf(req.params.id);
  const { reason, ...patch } = parse(patchBody, req.body);
  try {
    await prisma.$transaction(async (tx) => {
      const team = await lockTeam(tx, { id });
      const changes = diff({ name: team.name, slug: team.slug, description: team.description, memberVisibility: team.memberVisibility, hideOnBoard: team.hideOnBoard }, patch);
      if (!changes.length) throw validationError({}, 'Nothing has changed yet.');
      await tx.investorTeam.update({ where: { id }, data: patch });
      await event(tx, id, 'updated', null, req.staff!.id, { fields: changes.map((c) => c.field) });
      await record(tx, req, { ...audited(team, 'edit', reason), changes });
    }, TX);
  } catch (e) {
    if (isUnique(e)) throw slugTaken();
    throw e;
  }
  await refreshTeam(id);
  res.json(await teamAdmin(id));
});

adminTeamsRouter.post('/:id/remove-logo', edit, async (req, res) => {
  const id = idOf(req.params.id);
  const reason = reasonOf(req);
  const old = await prisma.$transaction(async (tx) => {
    const team = await lockTeam(tx, { id });
    if (!team.logoKey) return null;
    await tx.investorTeam.update({ where: { id }, data: { logoKey: null, logoType: null } });
    await event(tx, id, 'updated', null, req.staff!.id, { fields: ['logo'] });
    await record(tx, req, audited(team, 'remove_logo', reason));
    return team.logoKey;
  }, TX);
  if (old) await deleteFile(old).catch(() => undefined);
  await refreshTeam(id);
  res.json(await teamAdmin(id));
});

/** Shobaike ber kore team bondho; ar khola jay na. Tai authenticator code. */
adminTeamsRouter.post('/:id/close', edit, stepUp, async (req, res) => {
  const id = idOf(req.params.id);
  const reason = reasonOf(req);
  const left = await prisma.$transaction(async (tx) => {
    const team = await lockTeam(tx, { id });
    const members = await tx.teamMember.findMany({ where: { teamId: id }, select: { userId: true } });
    await closeTeam(tx, team, req.staff!.id);
    await record(tx, req, { ...audited(team, 'close', reason), changes: [{ field: 'status', before: 'active', after: 'closed' }, { field: 'memberCount', before: members.length, after: 0 }] });
    return members.map((m) => m.userId);
  }, TX);
  publish(left.map(audience.investor), 'teams');
  res.json(await teamAdmin(id));
});

/* --------------------------------- members --------------------------------- */

adminTeamsRouter.post('/:id/members/:userId/role', edit, async (req, res) => {
  const id = idOf(req.params.id);
  const { role, reason } = parse(z.object({ role: z.enum(['moderator', 'member']), reason: reasonField }), req.body);
  await prisma.$transaction(async (tx) => {
    const team = await lockTeam(tx, { id });
    const m = await memberIn(tx, id, idOf(req.params.userId));
    if (m.role === 'leader') throw new ApiError(409, 'is_leader', 'This member leads the team. Choose a new leader first.');
    if (m.role === role) return;
    if (role === 'moderator') {
      const limit = moderatorLimit(team.memberCount, (await getTeamRules(tx)).moderatorTiers);
      const now = await tx.teamMember.count({ where: { teamId: id, role: 'moderator' } });
      if (now >= limit) throw new ApiError(409, 'moderator_limit', `A team of ${team.memberCount} can have ${limit} moderator${limit > 1 ? 's' : ''}.`);
    }
    await tx.teamMember.update({ where: { userId: m.userId }, data: { role, promotedAt: role === 'moderator' ? new Date() : null } });
    await event(tx, id, 'role_changed', m.userId, req.staff!.id, { role });
    await tell(tx, m.userId, 'team_role_changed', `You are now a ${role} of ${team.name}`, role === 'moderator' ? 'You can invite members and answer join requests.' : 'Our team changed your role.', team.slug);
    await record(tx, req, { ...audited(team, 'member_role', reason), changes: [{ field: `@${await usernameOf(tx, m.userId)}`, before: m.role, after: role }] });
  }, TX);
  await refreshTeam(id);
  res.json(await teamAdmin(id));
});

adminTeamsRouter.post('/:id/members/:userId/make-leader', edit, async (req, res) => {
  const id = idOf(req.params.id);
  const reason = reasonOf(req);
  await prisma.$transaction(async (tx) => {
    const team = await lockTeam(tx, { id });
    const m = await memberIn(tx, id, idOf(req.params.userId));
    if (m.role === 'leader') return;
    const u = await tx.user.findUniqueOrThrow({ where: { id: m.userId }, select: { accountStatus: true, status: true } });
    if (u.accountStatus !== 'active' || u.status !== 'ACTIVE') throw new ApiError(409, 'member_not_active', 'This member\'s account is on hold or closed, so they cannot lead.');
    const from = await tx.teamMember.findFirstOrThrow({ where: { teamId: id, role: 'leader' } });
    await setLeader(tx, team, from.userId, m.userId, req.staff!.id);
    await record(tx, req, { ...audited(team, 'leader', reason), changes: [{ field: 'leader', before: `@${await usernameOf(tx, from.userId)}`, after: `@${await usernameOf(tx, m.userId)}` }] });
  }, TX);
  await refreshTeam(id);
  res.json(await teamAdmin(id));
});

/** Leader-keo ber kora jay: leadership age nije theke onnojoner kache jay */
adminTeamsRouter.post('/:id/members/:userId/remove', edit, async (req, res) => {
  const id = idOf(req.params.id);
  const userId = idOf(req.params.userId);
  const reason = reasonOf(req);
  await prisma.$transaction(async (tx) => {
    const team = await lockTeam(tx, { id });
    const m = await memberIn(tx, id, userId);
    if (m.role === 'leader' && !(await passLeadership(tx, team, userId))) {
      throw new ApiError(409, 'no_one_to_lead', 'Nobody else in this team can lead it. Close the team instead.');
    }
    await dropMember(tx, team, userId);
    await event(tx, id, 'removed', userId, req.staff!.id);
    await notify(tx, { userId, type: 'team_removed', title: `You were removed from ${team.name}`, body: 'You can join another team now.' });
    await trimModerators(tx, team);
    await record(tx, req, { ...audited(team, 'remove_member', reason), changes: [{ field: `@${await usernameOf(tx, userId)}`, before: m.role, after: null }] });
  }, TX);
  await refreshTeam(id, [userId]);
  res.json(await teamAdmin(id));
});

/* ------------------------------ join, invite ------------------------------ */

/** Investor nije accept korbe; admin kauke shorashori team-e dhokay na */
adminTeamsRouter.post('/:id/invites', edit, async (req, res) => {
  const id = idOf(req.params.id);
  const { username, reason } = parse(z.object({ username: who('Enter the investor\'s username.'), reason: reasonField }), req.body);
  const to = await prisma.$transaction(async (tx) => {
    const team = await lockTeam(tx, { id });
    const u = await inviteIn(tx, team, req.staff!.id, username);
    await record(tx, req, { ...audited(team, 'invite', reason), changes: [{ field: 'invite', before: null, after: `@${u.username}` }] });
    return u.id;
  }, TX);
  await refreshTeam(id, [to]);
  res.status(201).json(await teamAdmin(id));
});

/** approve / reject: investor-er request-e; cancel: team-er invite ferot neya */
for (const answer of ['approve', 'reject', 'cancel'] as const) {
  adminTeamsRouter.post(`/:id/requests/:requestId/${answer}`, edit, async (req, res) => {
    const id = idOf(req.params.id);
    const reason = reasonOf(req);
    const userId = await prisma.$transaction(async (tx) => {
      const team = await lockTeam(tx, { id });
      const r = await tx.teamJoinRequest.findUnique({ where: { id: idOf(req.params.requestId) } });
      if (!r || r.teamId !== id || (r.kind === 'invite') !== (answer === 'cancel')) throw notFoundError('We could not find that request.');
      await decideIn(tx, team, r, req.staff!.id, answer);
      await record(tx, req, { ...audited(team, `${r.kind}_${answer}`, reason), changes: [{ field: `@${await usernameOf(tx, r.userId)}`, before: r.kind, after: answer }] });
      return r.userId;
    }, TX);
    await refreshTeam(id, [userId]);
    res.json(await teamAdmin(id));
  });
}
