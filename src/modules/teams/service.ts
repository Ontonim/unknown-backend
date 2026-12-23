/**
 * Investor team (TEAM_FEATURE_PLAN.md, dhap 1): khola, join, invite, role, leave, leader bodol.
 * Protita member bodol team row lock kore, ek transaction-e. Ek jon ek team: team_members.userId primary key.
 */
import { Prisma, type InvestorTeam, type TeamJoinKind, type TeamRole, type TeamVisibility } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { clockNow } from '../../lib/clock';
import { audience, publish } from '../../lib/live';
import { ApiError, forbidden, notFoundError, validationError } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { apiPublicUrl } from '../vestora/config';
import { normalizeMobile } from '../auth/schema';
import { notify, type NotificationType } from '../notifications/service';
import { canManage, canRemove, moderatorLimit, moderatorsToDemote, pickSuccessor, visibleMembers } from './rules';
import { getTeamRules } from '../../lib/settings';
import { closeCycles, forgetBoard, memberJoined, memberLeft, rankedBoard } from './cycles';
import { benefitsOf } from './benefits';
import { teamFeatures } from './recruit';
import { noteReferrer, tellReferrals } from './commission';

export type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;
export const TX = { maxWait: 10_000, timeout: 20_000 };

/* --------------------------------- helpers --------------------------------- */

export const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
const alreadyInTeam = () => new ApiError(409, 'already_in_team', 'Leave your current team first.');
export const slugTaken = () => new ApiError(409, 'slug_taken', 'That team username is taken.', { fields: { slug: 'That team username is taken.' } });
export const gone = () => new ApiError(409, 'request_gone', 'That request has ended. It may have expired or been answered.');
export const noTeam = () => notFoundError('We could not find that team.');

export async function event(tx: Tx, teamId: string, type: string, userId: string | null, actorId: string | null, meta?: Prisma.InputJsonValue) {
  await tx.teamEvent.create({ data: { teamId, type, userId, actorId, ...(meta ? { meta } : {}) } });
}

export const tell = (tx: Tx, userId: string, type: NotificationType, title: string, body: string, slug: string) =>
  notify(tx, { userId, type, title, body, link: { kind: 'team', id: slug } });

/** Team row lock; tar por ei team-er member ba role onno keu bodlate pare na */
export async function lockTeam(tx: Tx, where: { slug: string } | { id: string }): Promise<InvestorTeam> {
  const found = await tx.investorTeam.findUnique({ where: 'id' in where ? { id: where.id } : { slug: where.slug }, select: { id: true } });
  if (!found) throw noTeam();
  await tx.$queryRaw`SELECT "id" FROM "investor_teams" WHERE "id" = ${found.id} FOR UPDATE`;
  const team = await tx.investorTeam.findUnique({ where: { id: found.id } });
  if (!team || team.status === 'closed') throw noTeam();
  return team;
}

/**
 * Ek investor-er team-e dhoka ek-ek kore: duto team-e ek shathe accept korle deadlock hoy na.
 * Order shobsomoy: age team lock, tarpor eta.
 */
const lockInvestor = (tx: Tx, userId: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`team-investor:${userId}`}))`;

export async function roleIn(db: Db, teamId: string, userId: string): Promise<TeamRole | null> {
  const m = await db.teamMember.findUnique({ where: { userId } });
  return m && m.teamId === teamId ? m.role : null;
}

export async function mustManage(tx: Tx, teamId: string, userId: string) {
  const role = await roleIn(tx, teamId, userId);
  if (!canManage(role)) throw forbidden('Only the team leader or a moderator can do this.');
  return role!;
}
async function mustLead(tx: Tx, teamId: string, userId: string) {
  if ((await roleIn(tx, teamId, userId)) !== 'leader') throw forbidden('Only the team leader can do this.');
}

/** Team khola ba join: account chalu ar identity check approve */
async function mustBeReady(tx: Tx, userId: string) {
  const u = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { role: true, status: true, accountStatus: true, kycStatus: true } });
  if (u.role !== 'USER' || u.status !== 'ACTIVE' || u.accountStatus !== 'active') throw forbidden('This account cannot use teams right now.');
  if (u.kycStatus !== 'approved') throw new ApiError(403, 'kyc_required', 'Verify your identity first, then you can use teams.');
}

/** Team-er kaj: account frozen hole na */
export async function assertNotFrozen(userId: string) {
  const u = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { accountStatus: true } });
  if (u.accountStatus !== 'active') throw new ApiError(403, 'account_frozen', 'Your account is on hold. Contact us.');
}

/** Meyad shesh pending-gulo; unique index khali hoy, abar pathano jay */
const expireOld = (tx: Tx, where: Prisma.TeamJoinRequestWhereInput) =>
  tx.teamJoinRequest.updateMany({ where: { ...where, status: 'pending', expiresAt: { lte: new Date() } }, data: { status: 'expired' } });

export const live = () => ({ status: 'pending' as const, expiresAt: { gt: new Date() } });

/** Commit-er por: team-er shobar screen abar pore */
export async function refreshTeam(teamId: string, extra: string[] = []) {
  const members = await prisma.teamMember.findMany({ where: { teamId }, select: { userId: true } });
  publish([...members.map((m) => m.userId), ...extra].map(audience.investor), 'teams');
}

/** Lock kora team-e jog kore; baki shob invite/request batil */
async function addMember(tx: Tx, team: InvestorTeam, userId: string, actorId: string, recruiterId: string | null) {
  await mustBeReady(tx, userId);
  try {
    await tx.teamMember.create({ data: { userId, teamId: team.id, joinedAt: await clockNow() } }); // investment.createdAt-er ek-i ghori (commission)
  } catch (e) {
    if (isUnique(e)) throw new ApiError(409, 'already_in_team', 'This investor is already in a team.');
    throw e;
  }
  await tx.investorTeam.update({ where: { id: team.id }, data: { memberCount: { increment: 1 } } });
  await cancelOpen(tx, userId);
  await event(tx, team.id, 'joined', userId, actorId);
  await memberJoined(tx, team, userId); // cycle: majhe join, ba 5 jon hole prothom cycle
  await noteReferrer(tx, team.id, userId, recruiterId); // commission: age keu na anle, invite/approve kora leader-moderator
  await tellReferrals(tx, team, userId); // je anlo team bodlale tar ana manush-ra shudhu jane
}

const cancelOpen = (tx: Tx, userId: string) =>
  tx.teamJoinRequest.updateMany({ where: { userId, status: 'pending' }, data: { status: 'cancelled', decidedAt: new Date() } });

/** Team chhoto howar por beshi moderator sadharon member hoy */
export async function trimModerators(tx: Tx, team: InvestorTeam) {
  const members = await tx.teamMember.findMany({ where: { teamId: team.id } });
  const leader = members.find((m) => m.role === 'leader');
  for (const m of moderatorsToDemote(members, (await getTeamRules(tx)).moderatorTiers)) {
    await tx.teamMember.update({ where: { userId: m.userId }, data: { role: 'member', promotedAt: null } });
    await event(tx, team.id, 'role_changed', m.userId, null, { role: 'member', why: 'team_smaller' });
    const body = 'The team is smaller now, so it can have fewer moderators.';
    await tell(tx, m.userId, 'team_role_changed', `You are now a member of ${team.name}`, body, team.slug);
    if (leader) await tell(tx, leader.userId, 'team_role_changed', 'A moderator is now a member', body, team.slug);
  }
}

export async function dropMember(tx: Tx, team: InvestorTeam, userId: string) {
  await tx.teamMember.delete({ where: { userId } });
  await tx.investorTeam.update({ where: { id: team.id }, data: { memberCount: { decrement: 1 } } });
  await memberLeft(tx, team, userId); // cycle theke obodan ar minimum bad
}

export async function closeTeam(tx: Tx, team: InvestorTeam, actorId: string | null) {
  const members = await tx.teamMember.findMany({ where: { teamId: team.id } });
  await tx.teamMember.deleteMany({ where: { teamId: team.id } });
  await tx.teamJoinRequest.updateMany({ where: { teamId: team.id, status: 'pending' }, data: { status: 'cancelled', decidedAt: new Date() } });
  await tx.investorTeam.update({ where: { id: team.id }, data: { status: 'closed', closedAt: new Date(), memberCount: 0 } });
  await closeCycles(tx, team.id);
  await event(tx, team.id, 'closed', null, actorId);
  for (const m of members) {
    if (m.userId === actorId) continue;
    await notify(tx, { userId: m.userId, type: 'team_closed', title: `${team.name} has closed`, body: 'You can join or start another team.' });
  }
}

/** Purono leader member hoy, notun jon leader. Ek team-e ek leader index-er jonno ei order-ei. */
export async function setLeader(tx: Tx, team: InvestorTeam, fromId: string, toId: string, actorId: string | null) {
  await tx.teamMember.update({ where: { userId: fromId }, data: { role: 'member', promotedAt: null } });
  await tx.teamMember.update({ where: { userId: toId }, data: { role: 'leader', promotedAt: null } });
  await event(tx, team.id, 'leader_changed', toId, actorId, { from: fromId });
  const to = await tx.user.findUniqueOrThrow({ where: { id: toId }, select: { username: true } });
  const members = await tx.teamMember.findMany({ where: { teamId: team.id, userId: { not: actorId ?? '' } }, select: { userId: true } });
  for (const m of members) {
    const you = m.userId === toId;
    await tell(tx, m.userId, 'team_leader_changed', you ? `You now lead ${team.name}` : `${team.name} has a new leader`, you ? 'You can invite members and manage the team.' : `@${to.username} leads the team now.`, team.slug);
  }
}

/** Nije theke leader bodol. `false`: neyar moto keu nai */
export async function passLeadership(tx: Tx, team: InvestorTeam, leaderId: string): Promise<boolean> {
  const others = await tx.teamMember.findMany({ where: { teamId: team.id, userId: { not: leaderId }, user: { accountStatus: 'active', status: 'ACTIVE' } } });
  const next = pickSuccessor(others);
  if (!next) return false;
  await setLeader(tx, team, leaderId, next.userId, null);
  return true;
}

/* ---------------------------------- dto ---------------------------------- */

export const logoUrl = (t: Pick<InvestorTeam, 'id' | 'logoKey'>) =>
  t.logoKey ? `${apiPublicUrl}/api/team-logos/${t.id}?v=${encodeURIComponent(t.logoKey.split('/').pop()!.slice(0, 8))}` : null;

/** Onek team-er leader-er username ek query-te: teamId -> username */
async function leadersOf(db: Db, teamIds: string[]) {
  const rows = teamIds.length
    ? await db.teamMember.findMany({ where: { teamId: { in: teamIds }, role: 'leader' }, select: { teamId: true, user: { select: { username: true } } } })
    : [];
  return new Map(rows.map((r) => [r.teamId, r.user.username]));
}

const cardOf = (t: InvestorTeam, leaders: Map<string, string>) => ({
  slug: t.slug, name: t.name, description: t.description, logoUrl: logoUrl(t), memberCount: t.memberCount, leader: leaders.get(t.id) ?? null,
});

async function teamCard(db: Db, t: InvestorTeam) {
  return cardOf(t, await leadersOf(db, [t.id]));
}

const joinDto = (r: { id: string; kind: TeamJoinKind; expiresAt: Date; createdAt: Date; team: InvestorTeam }, leaders: Map<string, string>) => ({
  id: r.id, kind: r.kind, createdAt: iso(r.createdAt), expiresAt: iso(r.expiresAt), team: cardOf(r.team, leaders),
});

/** Team page: je dekhche tar role onujayi */
export async function teamView(slug: string, userId: string) {
  const team = await prisma.investorTeam.findUnique({ where: { slug } });
  if (!team || team.status === 'closed') throw noTeam();
  const [rows, mine, pending, board] = await Promise.all([
    prisma.teamMember.findMany({ where: { teamId: team.id }, include: { user: { select: { username: true } } }, orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }] }),
    prisma.teamMember.findUnique({ where: { userId }, select: { teamId: true } }),
    prisma.teamJoinRequest.findMany({ where: { teamId: team.id, userId, ...live() } }),
    rankedBoard().then((b) => b.byId.get(team.id)),
  ]);
  const role = rows.find((m) => m.userId === userId)?.role ?? null;
  const shown = visibleMembers(rows, { userId, role }, team.memberVisibility);
  const open = (kind: TeamJoinKind) => {
    const r = pending.find((p) => p.kind === kind);
    return r ? { id: r.id, expiresAt: iso(r.expiresAt) } : null;
  };
  return {
    ...(await teamCard(prisma, team)),
    memberVisibility: team.memberVisibility,
    hideOnBoard: team.hideOnBoard,
    cyclesCompleted: team.cyclesCompleted,
    rank: board ? Number(board.rank) : null,
    benefits: await benefitsOf(team), // public page-o "shubidha" dekhay
    features: teamFeatures(await getTeamRules()), // bondho thakle app oi tab dekhay na
    createdAt: iso(team.createdAt),
    moderatorLimit: moderatorLimit(team.memberCount, (await getTeamRules()).moderatorTiers),
    myRole: role,
    inAnotherTeam: !!mine && mine.teamId !== team.id,
    invite: open('invite'),
    request: open('request'),
    members: shown?.map((m) => ({
      username: m.user.username, role: m.role, joinedAt: iso(m.joinedAt), you: m.userId === userId,
      canRemove: m.userId !== userId && canRemove(role, m.role),
    })) ?? null,
  };
}

/** Amar team ar amar kache khola invite/request */
export async function myTeams(userId: string) {
  const [member, rows] = await Promise.all([
    prisma.teamMember.findUnique({ where: { userId }, include: { team: true } }),
    prisma.teamJoinRequest.findMany({ where: { userId, ...live(), team: { status: 'active' } }, include: { team: true }, orderBy: { createdAt: 'desc' }, take: 100 }),
  ]);
  // Shob team-er leader ekbare (ager moto invite proti ekta query na)
  const leaders = await leadersOf(prisma, [...new Set([...rows.map((r) => r.teamId), ...(member ? [member.teamId] : [])])]);
  const open = rows.map((r) => joinDto(r, leaders));
  return {
    team: member ? { ...cardOf(member.team, leaders), myRole: member.role } : null,
    invites: open.filter((r) => r.kind === 'invite'),
    requests: open.filter((r) => r.kind === 'request'),
  };
}

/** Leader/moderator: join korte chay ke, ar kake invite kora ache */
export async function teamQueue(slug: string, userId: string) {
  const team = await prisma.investorTeam.findUnique({ where: { slug } });
  if (!team || team.status === 'closed') throw noTeam();
  if (!canManage(await roleIn(prisma, team.id, userId))) throw forbidden('Only the team leader or a moderator can see this.');
  const rows = await prisma.teamJoinRequest.findMany({ where: { teamId: team.id, ...live() }, include: { user: { select: { username: true } } }, orderBy: { createdAt: 'desc' }, take: 200 });
  const dto = (kind: TeamJoinKind) => rows.filter((r) => r.kind === kind).map((r) => ({ id: r.id, username: r.user.username, createdAt: iso(r.createdAt), expiresAt: iso(r.expiresAt) }));
  return { requests: dto('request'), invites: dto('invite') };
}

/* --------------------------------- team --------------------------------- */

export const slugFree = async (slug: string) => !(await prisma.investorTeam.findUnique({ where: { slug }, select: { id: true } }));

export async function createTeam(userId: string, input: { name: string; slug: string; description: string }) {
  try {
    await prisma.$transaction(async (tx) => {
      await lockInvestor(tx, userId);
      await mustBeReady(tx, userId);
      if (await tx.teamMember.findUnique({ where: { userId } })) throw alreadyInTeam();
      const team = await tx.investorTeam.create({ data: input });
      await tx.teamMember.create({ data: { userId, teamId: team.id, role: 'leader', joinedAt: await clockNow() } });
      await cancelOpen(tx, userId);
      await event(tx, team.id, 'created', userId, userId);
      await tellReferrals(tx, team, userId); // notun team khulle-o tar ana manush-ra jane
    }, TX);
  } catch (e) {
    if (!isUnique(e)) throw e;
    throw (await slugFree(input.slug)) ? alreadyInTeam() : slugTaken();
  }
  return teamView(input.slug, userId);
}

export type TeamPatch = { name?: string; slug?: string; description?: string; memberVisibility?: TeamVisibility; hideOnBoard?: boolean };

export async function updateTeam(slug: string, userId: string, patch: TeamPatch) {
  try {
    const team = await prisma.$transaction(async (tx) => {
      const team = await lockTeam(tx, { slug });
      await mustLead(tx, team.id, userId);
      await event(tx, team.id, 'updated', null, userId, { fields: Object.keys(patch) });
      return tx.investorTeam.update({ where: { id: team.id }, data: patch });
    }, TX);
    forgetBoard();
    await refreshTeam(team.id);
    return await teamView(team.slug, userId);
  } catch (e) {
    if (isUnique(e)) throw slugTaken();
    throw e;
  }
}

/** Notun logo boshay; purono file-er key ferot dey (muche felar jonno) */
export async function setLogo(slug: string, userId: string, save: (teamId: string) => Promise<{ key: string; type: string }>) {
  const r = await prisma.$transaction(async (tx) => {
    const team = await lockTeam(tx, { slug });
    await mustLead(tx, team.id, userId);
    const file = await save(team.id);
    await tx.investorTeam.update({ where: { id: team.id }, data: { logoKey: file.key, logoType: file.type } });
    await event(tx, team.id, 'updated', null, userId, { fields: ['logo'] });
    return { id: team.id, old: team.logoKey };
  }, TX);
  await refreshTeam(r.id);
  return { old: r.old, view: await teamView(slug, userId) };
}

export async function closeMyTeam(slug: string, userId: string) {
  const ids = await prisma.$transaction(async (tx) => {
    const team = await lockTeam(tx, { slug });
    await mustLead(tx, team.id, userId);
    const ids = (await tx.teamMember.findMany({ where: { teamId: team.id }, select: { userId: true } })).map((m) => m.userId);
    await closeTeam(tx, team, userId);
    return ids;
  }, TX);
  publish(ids.map(audience.investor), 'teams');
}

/* ------------------------------ join / invite ----------------------------- */

/** Hubohu mille tobei. Mobile diye shudhu search-e (rate limit ache); invite-e shudhu username. */
async function findByName(db: Db, who: string, byMobile = false) {
  const mobile = byMobile ? normalizeMobile(who) : null;
  const username = who.trim().replace(/^@/, '').toLowerCase();
  return db.user.findFirst({
    where: { role: 'USER', status: 'ACTIVE', accountStatus: 'active', ...(mobile ? { OR: [{ mobile }, { username }] } : { username }) },
    select: { id: true, username: true, teamMember: { select: { teamId: true } } },
  });
}

export async function searchInvestor(slug: string, userId: string, who: string) {
  const team = await prisma.investorTeam.findUnique({ where: { slug } });
  if (!team || team.status === 'closed') throw noTeam();
  if (!canManage(await roleIn(prisma, team.id, userId))) throw forbidden('Only the team leader or a moderator can invite.');
  const u = await findByName(prisma, who, true);
  if (!u) return { found: null };
  const invited = await prisma.teamJoinRequest.count({ where: { teamId: team.id, userId: u.id, kind: 'invite', ...live() } });
  const status = u.teamMember ? (u.teamMember.teamId === team.id ? 'in_this_team' : 'in_another_team') : invited ? 'invited' : 'free';
  return { found: { username: u.username, status } };
}

/** Lock kora team-er naame invite. Leader/moderator ar admin dujonei ei niyome. */
export async function inviteIn(tx: Tx, team: InvestorTeam, actorId: string, username: string) {
  const u = await findByName(tx, username);
  if (!u) throw validationError({ username: 'We could not find that investor.' });
  if (u.teamMember) throw new ApiError(409, 'investor_in_team', 'This investor is already in a team.');
  await expireOld(tx, { teamId: team.id, userId: u.id });
  // She nijei age request pathiyeche: invite mane approve
  const asked = await tx.teamJoinRequest.findFirst({ where: { teamId: team.id, userId: u.id, kind: 'request', ...live() } });
  if (asked) throw new ApiError(409, 'already_requested', 'This investor has already asked to join. Approve their request.');
  const open = await tx.teamJoinRequest.findFirst({ where: { teamId: team.id, userId: u.id, kind: 'invite', ...live() } });
  if (open) throw new ApiError(409, 'already_invited', 'This investor already has your invite.');
  const hours = (await getTeamRules(tx)).inviteExpiryHours;
  await tx.teamJoinRequest.create({ data: { teamId: team.id, userId: u.id, kind: 'invite', createdById: actorId, expiresAt: new Date(Date.now() + hours * 3_600_000) } });
  await tell(tx, u.id, 'team_invite', `${team.name} invited you`, `Open the team to accept or decline. The invite lasts ${hours} hours.`, team.slug);
  return u;
}

export async function invite(slug: string, userId: string, username: string) {
  const r = await prisma.$transaction(async (tx) => {
    const team = await lockTeam(tx, { slug });
    await mustManage(tx, team.id, userId);
    const u = await inviteIn(tx, team, userId, username);
    return { teamId: team.id, to: u.id };
  }, TX);
  await refreshTeam(r.teamId, [r.to]);
  return teamQueue(slug, userId);
}

/** Investor nije join korte chay. Team age invite kore thakle shathe shathe join. */
export async function requestToJoin(slug: string, userId: string) {
  const teamId = await prisma.$transaction(async (tx) => {
    const team = await lockTeam(tx, { slug });
    await lockInvestor(tx, userId);
    await mustBeReady(tx, userId);
    if (await tx.teamMember.findUnique({ where: { userId } })) throw alreadyInTeam();
    await expireOld(tx, { teamId: team.id, userId });
    const open = await tx.teamJoinRequest.findMany({ where: { teamId: team.id, userId, ...live() } });
    const invited = open.find((r) => r.kind === 'invite');
    if (invited) {
      await tx.teamJoinRequest.update({ where: { id: invited.id }, data: { status: 'approved', decidedById: userId, decidedAt: new Date() } });
      await addMember(tx, team, userId, userId, invited.createdById);
      return team.id;
    }
    if (open.length) throw new ApiError(409, 'already_requested', 'You have already asked to join this team.');
    const hours = (await getTeamRules(tx)).requestExpiryHours;
    await tx.teamJoinRequest.create({ data: { teamId: team.id, userId, kind: 'request', createdById: userId, expiresAt: new Date(Date.now() + hours * 3_600_000) } });
    const me = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { username: true } });
    const managers = await tx.teamMember.findMany({ where: { teamId: team.id, role: { in: ['leader', 'moderator'] } }, select: { userId: true } });
    for (const m of managers) await tell(tx, m.userId, 'team_join_request', `@${me.username} wants to join`, `They asked to join ${team.name}. Answer within ${hours} hours.`, team.slug);
    return team.id;
  }, TX);
  await refreshTeam(teamId, [userId]);
  return teamView(slug, userId);
}

export type JoinAnswer = 'approve' | 'reject' | 'accept' | 'decline' | 'cancel';

/** Lock kora team-er ekta khola request/invite-er uttor. Ke uttor dite pare ta je dake she dekhe. */
export async function decideIn(tx: Tx, team: InvestorTeam, req: { id: string; userId: string }, actorId: string, answer: JoinAnswer) {
  const joins = answer === 'approve' || answer === 'accept';
  if (joins) await lockInvestor(tx, req.userId);
  const status = joins ? 'approved' : answer === 'cancel' ? 'cancelled' : 'rejected';
  const claimed = await tx.teamJoinRequest.updateMany({ where: { id: req.id, ...live() }, data: { status, decidedById: actorId, decidedAt: new Date() } });
  if (claimed.count !== 1) throw gone();
  if (joins) {
    if (answer === 'accept' && (await tx.teamMember.findUnique({ where: { userId: req.userId } }))) throw alreadyInTeam();
    // Invite: je pathiyeche; request: je approve korlo
    const sentBy = answer === 'accept' ? (await tx.teamJoinRequest.findUnique({ where: { id: req.id }, select: { createdById: true } }))?.createdById ?? null : actorId;
    await addMember(tx, team, req.userId, actorId, sentBy);
  }
  if (answer === 'approve') await tell(tx, req.userId, 'team_request_approved', `You joined ${team.name}`, 'Your request to join was approved.', team.slug);
  if (answer === 'reject') await tell(tx, req.userId, 'team_request_rejected', `${team.name} declined your request`, 'You can ask another team, or try again later.', team.slug);
}

/**
 * approve / reject : leader ba moderator, investor-er request-e
 * accept / decline : investor, team-er invite-e
 * cancel           : je pathiyeche (request: investor; invite: leader/moderator)
 */
export async function answerJoin(id: string, userId: string, answer: JoinAnswer) {
  const peek = await prisma.teamJoinRequest.findUnique({ where: { id }, select: { teamId: true } });
  if (!peek) throw notFoundError('We could not find that request.');
  const r = await prisma.$transaction(async (tx) => {
    const team = await lockTeam(tx, { id: peek.teamId });
    const req = await tx.teamJoinRequest.findUniqueOrThrow({ where: { id } });
    const byTeam = answer === 'approve' || answer === 'reject' || (answer === 'cancel' && req.kind === 'invite');
    const kind: TeamJoinKind | null = answer === 'cancel' ? null : byTeam ? 'request' : 'invite';
    if (byTeam) await mustManage(tx, team.id, userId);
    else if (req.userId !== userId) throw notFoundError('We could not find that request.');
    if (kind && req.kind !== kind) throw gone();

    await decideIn(tx, team, req, userId, answer);
    return { teamId: team.id, slug: team.slug, userId: req.userId };
  }, TX);
  await refreshTeam(r.teamId, [r.userId]);
  return { slug: r.slug };
}

/* ------------------------------ member, role ------------------------------ */

export async function memberByName(tx: Tx, teamId: string, username: string) {
  const m = await tx.teamMember.findFirst({ where: { teamId, user: { username: username.toLowerCase() } } });
  if (!m) throw notFoundError('That investor is not in this team.');
  return m;
}

export async function removeMember(slug: string, userId: string, username: string) {
  const r = await prisma.$transaction(async (tx) => {
    const team = await lockTeam(tx, { slug });
    const role = await mustManage(tx, team.id, userId);
    const target = await memberByName(tx, team.id, username);
    if (target.userId === userId) throw forbidden('Use Leave team to remove yourself.');
    if (!canRemove(role, target.role)) throw forbidden('You can remove members only.');
    await dropMember(tx, team, target.userId);
    await event(tx, team.id, 'removed', target.userId, userId);
    await notify(tx, { userId: target.userId, type: 'team_removed', title: `You were removed from ${team.name}`, body: 'You can join another team now.' });
    await trimModerators(tx, team);
    return { teamId: team.id, gone: target.userId };
  }, TX);
  await refreshTeam(r.teamId, [r.gone]);
  return teamView(slug, userId);
}

export async function setModerator(slug: string, userId: string, username: string, on: boolean) {
  const teamId = await prisma.$transaction(async (tx) => {
    const team = await lockTeam(tx, { slug });
    await mustLead(tx, team.id, userId);
    const target = await memberByName(tx, team.id, username);
    if (target.role === 'leader') throw forbidden('The leader cannot be a moderator.');
    const role: TeamRole = on ? 'moderator' : 'member';
    if (target.role === role) return team.id;
    if (on) {
      const limit = moderatorLimit(team.memberCount, (await getTeamRules(tx)).moderatorTiers);
      const now = await tx.teamMember.count({ where: { teamId: team.id, role: 'moderator' } });
      if (now >= limit) throw new ApiError(409, 'moderator_limit', `A team of ${team.memberCount} can have ${limit} moderator${limit > 1 ? 's' : ''}.`);
    }
    await tx.teamMember.update({ where: { userId: target.userId }, data: { role, promotedAt: on ? new Date() : null } });
    await event(tx, team.id, 'role_changed', target.userId, userId, { role });
    await tell(tx, target.userId, 'team_role_changed', on ? `You are now a moderator of ${team.name}` : `You are now a member of ${team.name}`, on ? 'You can invite members and answer join requests.' : 'The leader changed your role.', team.slug);
    return team.id;
  }, TX);
  await refreshTeam(teamId);
  return teamView(slug, userId);
}

export async function transferLeadership(slug: string, userId: string, username: string) {
  const teamId = await prisma.$transaction(async (tx) => {
    const team = await lockTeam(tx, { slug });
    await mustLead(tx, team.id, userId);
    const target = await memberByName(tx, team.id, username);
    if (target.userId === userId) throw forbidden('You already lead this team.');
    const u = await tx.user.findUniqueOrThrow({ where: { id: target.userId }, select: { accountStatus: true } });
    if (u.accountStatus !== 'active') throw new ApiError(409, 'member_not_active', 'This member cannot lead the team right now.');
    await setLeader(tx, team, userId, target.userId, userId);
    return team.id;
  }, TX);
  await refreshTeam(teamId);
  return teamView(slug, userId);
}

/** Team chhara. Leader gele leadership nije theke onnojoner kache; keu na thakle team bondho. */
async function leaveIn(tx: Tx, userId: string): Promise<string | null> {
  const peek = await tx.teamMember.findUnique({ where: { userId }, select: { teamId: true } });
  if (!peek) return null;
  const team = await lockTeam(tx, { id: peek.teamId });
  // Lock-er age onno keu leadership dite pare, tai lock-er por abar dekha
  const mine = await tx.teamMember.findUnique({ where: { userId } });
  if (!mine || mine.teamId !== team.id) return null;
  if (mine.role === 'leader' && !(await passLeadership(tx, team, userId))) {
    // Neyar moto keu nai: eka, ba baki shobar account bondho/frozen
    await closeTeam(tx, team, userId);
    return team.id;
  }
  await dropMember(tx, team, userId);
  await event(tx, team.id, 'left', userId, userId);
  await trimModerators(tx, team);
  return team.id;
}

export async function leaveTeam(userId: string) {
  const teamId = await prisma.$transaction((tx) => leaveIn(tx, userId), TX);
  if (!teamId) throw new ApiError(409, 'not_in_team', 'You are not in a team.');
  await refreshTeam(teamId, [userId]);
}

/* ------------------------------ account hook ------------------------------ */

/**
 * Admin account freeze ba close korle (staff/investors.ts, kyc/admin.ts), SEI transaction-e.
 *  freeze: leader hole leadership nije theke onnojoner; nije member thake.
 *  close : team theke ber hoye jay.
 */
export async function onAccountStopped(tx: Tx, userId: string, what: 'frozen' | 'closed') {
  if (what === 'closed') {
    await leaveIn(tx, userId);
    await lockInvestor(tx, userId);
    await cancelOpen(tx, userId);
    return;
  }
  const peek = await tx.teamMember.findUnique({ where: { userId }, select: { teamId: true, role: true } });
  if (peek?.role !== 'leader') return;
  const team = await lockTeam(tx, { id: peek.teamId });
  if ((await roleIn(tx, team.id, userId)) === 'leader') await passLeadership(tx, team, userId);
}
