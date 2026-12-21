/**
 * Team-er cycle screen, Remind ar leaderboard (TEAM_FEATURE_PLAN.md, dhap 2: §6.4, §11).
 * Investor kokhono onner dollar dekhe na: shob % e. Leader ar moderator protyeker %, member shudhu nijer.
 */
import type { InvestorTeam, TeamCycle, TeamCycleMember, TeamRole } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { getTeamRules } from '../../lib/settings';
import { ApiError, forbidden } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { boardProgress, openCycleOf, rankedBoard, type BoardRow } from './cycles';
import { benefitsOf } from './benefits';
import { rewardStateOf } from './rewards';
import { canManage, cycleState, needPercent, percentOf } from './rules';
import { event, lockTeam, logoUrl, memberByName, mustManage, myTeams, noTeam, refreshTeam, roleIn, tell, TX } from './service';

const HOUR_MS = 3_600_000;

async function activeTeam(slug: string): Promise<InvestorTeam> {
  const team = await prisma.investorTeam.findUnique({ where: { slug } });
  if (!team || team.status === 'closed') throw noTeam();
  return team;
}

async function mustBeMember(team: InvestorTeam, userId: string): Promise<TeamRole> {
  const role = await roleIn(prisma, team.id, userId);
  if (!role) throw forbidden('Only members of this team can see this.');
  return role;
}

type Seat = TeamCycleMember & { user: { username: string } };

const seatStatus = (s: TeamCycleMember, c: TeamCycle) => (!s.required ? 'not_required' : s.contributedCents >= c.minimumCents ? 'met' : 'behind');

/** Ekjon member-er %, minimum ar aro koto lagbe */
function seatDto(s: TeamCycleMember, c: TeamCycle) {
  return {
    percent: percentOf(s.contributedCents, c.targetCents),
    required: s.required,
    status: seatStatus(s, c),
    needPercent: s.required ? needPercent(s.contributedCents, c.minimumCents, c.targetCents) : 0,
  };
}

/** /me ar cycle screen-er upor-er ongsho */
async function cycleSummary(team: InvestorTeam, userId: string) {
  const [rules, cycle] = await Promise.all([getTeamRules(), openCycleOf(prisma, team.id)]);
  if (!cycle) {
    return {
      cycle: null,
      cyclesCompleted: team.cyclesCompleted,
      membersNeeded: Math.max(0, rules.minMembersForCycle - team.memberCount),
      minMembers: rules.minMembersForCycle,
      seats: null,
      rawCycle: null,
    };
  }
  const seats = await prisma.teamCycleMember.findMany({ where: { cycleId: cycle.id, leftAt: null }, include: { user: { select: { username: true } } } });
  const state = cycleState(cycle, seats, team.memberCount, rules.minMembersForCycle);
  const mine = seats.find((s) => s.userId === userId);
  return {
    cyclesCompleted: team.cyclesCompleted,
    membersNeeded: 0,
    minMembers: rules.minMembersForCycle,
    cycle: {
      number: cycle.number,
      status: state.running ? 'running' : 'paused', // paused: team-e minMembers-er kom
      startedAt: iso(cycle.startedAt),
      cycleMembers: cycle.memberCount,
      progressPercent: percentOf(cycle.totalCents, cycle.targetCents),
      minimumPercent: percentOf(cycle.minimumCents, cycle.targetCents),
      behindCount: state.behind.length,
      blocked: state.reached && state.behind.length > 0, // target puron, kintu kew minimum-e nai
      me: mine ? seatDto(mine, cycle) : null,
    },
    seats,
    rawCycle: cycle,
  };
}

/** GET /api/teams/:slug/cycle: shob member; leader ar moderator protyeker % ar Remind */
export async function cycleView(slug: string, userId: string) {
  const team = await activeTeam(slug);
  const role = await mustBeMember(team, userId);
  const { seats, rawCycle, ...summary } = await cycleSummary(team, userId);
  const [rules, rank] = await Promise.all([getTeamRules(), rankOf(team.id)]);
  const now = Date.now();
  const remindAgain = (s: Seat) => (s.remindedAt ? new Date(s.remindedAt.getTime() + rules.remindEveryHours * HOUR_MS) : null);
  const members =
    rawCycle && seats && canManage(role)
      ? (seats as Seat[])
          .map((s) => {
            const again = remindAgain(s);
            const dto = seatDto(s, rawCycle);
            return {
              username: s.user.username,
              you: s.userId === userId,
              ...dto,
              canRemind: s.userId !== userId && dto.status === 'behind' && (!again || again.getTime() <= now),
              remindAgainAt: again && again.getTime() > now ? iso(again) : null,
            };
          })
          .sort((a, b) => b.percent - a.percent || a.username.localeCompare(b.username))
      : null;
  return { ...summary, rank, myRole: role, members };
}

/** /me-r team card-e: cycle-er chhoto obostha */
export async function mySummary(team: InvestorTeam, userId: string) {
  const { seats: _s, rawCycle: _c, ...summary } = await cycleSummary(team, userId);
  return { ...summary, rank: await rankOf(team.id) };
}

/** GET /api/teams/me: team card-e cycle-er chhoto obostha */
export async function myTeamsWithCycle(userId: string) {
  const mine = await myTeams(userId);
  if (!mine.team) return { ...mine, team: null };
  const team = await prisma.investorTeam.findUniqueOrThrow({ where: { slug: mine.team.slug } });
  return { ...mine, team: { ...mine.team, hideOnBoard: team.hideOnBoard, benefits: await benefitsOf(team), ...(await mySummary(team, userId)) } };
}

/** GET /api/teams/:slug/cycles: shesh howa cycle, notun age. Member nijer % dekhe. */
export async function cycleHistory(slug: string, userId: string) {
  const team = await activeTeam(slug);
  await mustBeMember(team, userId);
  const cycles = await prisma.teamCycle.findMany({
    where: { teamId: team.id, status: 'completed' },
    include: { members: { where: { userId } } },
    orderBy: { number: 'desc' },
    take: 100,
  });
  const rewards = await rewardStateOf(cycles.map((c) => c.id));
  return {
    cyclesCompleted: team.cyclesCompleted,
    cycles: cycles.map((c) => ({
      reward: rewards.get(c.id) ?? null, // { status, ratePercent }: nijer dollar /rewards/mine-e
      number: c.number,
      cycleMembers: c.memberCount,
      startedAt: iso(c.startedAt),
      completedAt: c.completedAt && iso(c.completedAt),
      myPercent: c.members[0] && !c.members[0].leftAt ? percentOf(c.members[0].contributedCents, c.targetCents) : null,
    })),
  };
}

/** POST /api/teams/:slug/members/:username/remind: pichhiye thaka shuru-r member-ke, din-e ekbar */
export async function remind(slug: string, userId: string, username: string) {
  const teamId = await prisma.$transaction(async (tx) => {
    const team = await lockTeam(tx, { slug });
    await mustManage(tx, team.id, userId);
    const target = await memberByName(tx, team.id, username);
    if (target.userId === userId) throw forbidden('You cannot remind yourself.');
    const cycle = await openCycleOf(tx, team.id);
    if (!cycle) throw new ApiError(409, 'no_cycle', 'The team does not have a running cycle yet.');
    const seat = await tx.teamCycleMember.findUnique({ where: { cycleId_userId: { cycleId: cycle.id, userId: target.userId } } });
    if (!seat || seat.leftAt || !seat.required) throw new ApiError(409, 'no_minimum', 'This member joined during this cycle, so they have no minimum yet.');
    if (seat.contributedCents >= cycle.minimumCents) throw new ApiError(409, 'minimum_met', 'This member has already reached their minimum.');
    const rules = await getTeamRules(tx);
    const now = new Date();
    if (seat.remindedAt && now.getTime() - seat.remindedAt.getTime() < rules.remindEveryHours * HOUR_MS) {
      throw new ApiError(409, 'reminded_recently', 'You reminded this member recently. Try again tomorrow.');
    }
    await tx.teamCycleMember.update({ where: { cycleId_userId: { cycleId: cycle.id, userId: target.userId } }, data: { remindedAt: now } });
    const progress = Math.floor(percentOf(cycle.totalCents, cycle.targetCents));
    const need = needPercent(seat.contributedCents, cycle.minimumCents, cycle.targetCents);
    const holding = cycle.totalCents >= cycle.targetCents ? ' The team is waiting only for you.' : '';
    await tell(tx, target.userId, 'team_reminder', `${team.name} needs you`, `The team is at ${progress}%. You need ${need}% more of the target.${holding}`, team.slug);
    await event(tx, team.id, 'reminded', target.userId, userId);
    return team.id;
  }, TX);
  await refreshTeam(teamId);
  return cycleView(slug, userId);
}

/* -------------------------------- leaderboard -------------------------------- */

const rankOf = async (teamId: string) => {
  const row = (await rankedBoard()).byId.get(teamId);
  return row ? Number(row.rank) : null;
};

/** Leaderboard-e: "Hidden team" hole naam, address ar logo nai. Kono dollar nai. */
const boardDto = (r: BoardRow, mine: boolean) => {
  const hidden = r.hideOnBoard && !mine;
  return {
    rank: Number(r.rank),
    name: hidden ? 'Hidden team' : r.name,
    slug: hidden ? null : r.slug,
    logoUrl: hidden ? null : logoUrl(r),
    hidden: r.hideOnBoard,
    memberCount: r.memberCount,
    cyclesCompleted: r.cyclesCompleted,
    progressPercent: boardProgress(r),
    mine,
  };
};

/** GET /api/teams/leaderboard */
export async function leaderboard(userId: string, limit: number) {
  const [board, member] = await Promise.all([
    rankedBoard(),
    prisma.teamMember.findUnique({ where: { userId }, select: { teamId: true } }),
  ]);
  const rows = board.rows.slice(0, limit);
  const mine = member ? board.byId.get(member.teamId) : undefined;
  return {
    teams: rows.map((r) => boardDto(r, r.id === member?.teamId)),
    myTeam: mine ? boardDto(mine, true) : null,
  };
}
