/**
 * Milestone bonus (TEAM_FEATURE_PLAN.md, dhap 5: §9). Default-e BONDHO.
 *  Team-e 10 / 25 / 50 active member hole leader-er bonus, protita team-e ekbar. Reward queue-e jay;
 *  admin approve korle wallet-e (rewards.ts).
 * Ager ekkalin "member ana-r reward" 0025-e bad: tar jaygay shara jiboner commission (commission.ts).
 *
 * Ei file cycles.ts, benefits.ts ba rewards.ts import kore na (ora eke dake).
 */
import type { InvestorTeam, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { CURRENCY } from '../../lib/cents';
import { getTeamRules, type TeamRules } from '../../lib/settings';
import { notify } from '../notifications/service';
import { forbidden, notFoundError } from '../vestora/core/errors';

type Tx = Prisma.TransactionClient;
const dollars = (cents: bigint) => `$${(Number(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * benefits.ts-er refreshBenefits theke (team lock kora). `activePeak` = team-er shobcheye beshi active member,
 * shob shomoy bare (switch bondho thakleo). Chalu thakle peak porjonto je milestone-er taka ekhono hoy ni, sheta hoy:
 * switch ba onko pore boshaleo agei paar kora milestone pay. Protita milestone team-e ekbar-i (reject holeo abar na).
 */
export async function checkMilestones(tx: Tx, team: InvestorTeam, active: number, r: TeamRules) {
  const peak = Math.max(team.activePeak, active);
  if (peak > team.activePeak) await tx.investorTeam.update({ where: { id: team.id }, data: { activePeak: peak } });
  if (!r.milestonesEnabled) return;
  const due = Object.entries(r.milestones)
    .map(([at, cents]) => [Number(at), cents] as const)
    .filter(([at, cents]) => cents > 0 && at <= peak);
  if (!due.length) return;
  const paid = new Set(
    (await tx.teamReward.findMany({ where: { teamId: team.id, kind: 'milestone' }, select: { milestone: true } })).map((x) => x.milestone),
  );
  const reached = due.filter(([at]) => !paid.has(at)).sort((a, b) => a[0] - b[0]);
  if (!reached.length) return;
  const leader = await tx.teamMember.findFirst({ where: { teamId: team.id, role: 'leader' }, select: { userId: true } });
  if (!leader) return;
  for (const [at, cents] of reached) {
    const amount = BigInt(cents);
    const reward = await tx.teamReward.create({
      data: {
        teamId: team.id, kind: 'milestone', milestone: at, amountCents: amount,
        shares: { create: [{ userId: leader.userId, amountCents: amount, sharePercent: 100, contributedCents: 0n }] },
      },
    });
    await tx.teamEvent.create({ data: { teamId: team.id, type: 'milestone_reward', userId: leader.userId, meta: { rewardId: reward.id, milestone: at, amountCents: amount.toString() } } });
    await notify(tx, {
      userId: leader.userId, type: 'team_recruit_reward', title: `${team.name} has ${at} active members`,
      body: `Your ${dollars(amount)} milestone bonus is waiting for approval.`, link: { kind: 'team', id: team.slug },
    });
  }
}

/* ---------------------------------- screen ---------------------------------- */

/**
 * GET /api/teams/:slug/milestones: leader ar moderator. Bondho thakle shudhu `{ enabled: false }` (app tab lukay).
 * Taka-r onko shudhu leader dekhe (bonus ta tar).
 */
export async function milestonesView(slug: string, userId: string) {
  const team = await prisma.investorTeam.findUnique({ where: { slug } });
  if (!team || team.status !== 'active') throw notFoundError('We could not find that team.');
  const me = await prisma.teamMember.findUnique({ where: { userId } });
  if (!me || me.teamId !== team.id) throw forbidden('Only members of this team can see this.');
  if (me.role === 'member') throw forbidden('Only the leader and moderators can see milestones.');
  const r = await getTeamRules();
  if (!r.milestonesEnabled) return { enabled: false as const };
  const got = await prisma.teamReward.findMany({ where: { teamId: team.id, kind: 'milestone' }, select: { milestone: true, status: true } });
  const leader = me.role === 'leader';
  return {
    enabled: true as const,
    currency: CURRENCY,
    activeMembers: team.activeMembers,
    milestones: Object.entries(r.milestones)
      .filter(([, cents]) => cents > 0)
      .map(([at, cents]) => ({
        activeMembers: Number(at),
        amountCents: leader ? cents : null,
        reward: got.find((g) => g.milestone === Number(at))?.status ?? null,
        reached: team.activePeak >= Number(at),
      }))
      .sort((a, b) => a.activeMembers - b.activeMembers),
  };
}

/** Team page-e: app kon tab dekhabe */
export const teamFeatures = (r: TeamRules) => ({ referrals: r.commissionEnabled, milestones: r.milestonesEnabled });
