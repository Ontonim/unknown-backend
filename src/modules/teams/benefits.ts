/**
 * Team-er shubidha (TEAM_FEATURE_PLAN.md, dhap 3: §10).
 *
 *  "Active member" = KYC approved, account chalu, ar gato activeDays-e kompokkhe activeMinCents invest (cancel bad).
 *  10+ active: withdraw-er profit ongsher fee maaf (network fee na).
 *
 * Shongkha team row-e thake (`activeMembers`, `benefitLevel`): member bodol-e shei transaction-e,
 * ar job-e (30 diner janala shore, tai activeRecheckMinutes por por abar). Ei file cycles.ts import kore na.
 */
import type { InvestorTeam, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { logger } from '../../lib/logger';
import { getTeamRules, type TeamRules } from '../../lib/settings';
import { notifyMany } from '../notifications/service';
import { benefitLevel, benefitsFor } from './rules';
import { checkMilestones } from './recruit';

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;
const TX = { maxWait: 10_000, timeout: 20_000 };
const DAY_MS = 86_400_000;

/* ---------------------------------- count ---------------------------------- */

/** Team-er ekhon koto jon active */
export async function countActive(db: Db, teamId: string, now: Date, r: TeamRules): Promise<number> {
  const since = new Date(now.getTime() - r.activeDays * DAY_MS);
  const [row] = await db.$queryRaw<{ n: bigint }[]>`
    SELECT COUNT(*)::bigint AS "n"
    FROM "team_members" m
    JOIN "users" u ON u."id" = m."userId"
    WHERE m."teamId" = ${teamId}
      AND u."kycStatus" = 'approved' AND u."accountStatus" = 'active' AND u."status" = 'ACTIVE'
      AND (
        SELECT COALESCE(SUM(i."amountCents"), 0) FROM "listed_investments" i
        WHERE i."userId" = m."userId" AND i."status" <> 'cancelled' AND i."createdAt" >= ${since}
      ) >= ${BigInt(Math.round(r.activeMinCents))}`;
  return Number(row?.n ?? 0);
}

function benefitNotice(team: InvestorTeam, unlocked: boolean, active: number, r: TeamRules) {
  const people = `Your team has ${active} active member${active === 1 ? '' : 's'}.`;
  return unlocked
    ? { type: 'team_benefit_unlocked' as const, title: `${team.name}: withdrawal fees waived`, body: `${people} Fees on withdrawn profit are waived.` }
    : { type: 'team_benefit_lost' as const, title: `${team.name}: fee waiver paused`, body: `${people} Withdrawal fees come back until you have ${r.feeWaiverMin} again.` };
}

/**
 * Lock kora team-e (caller lock kore): active member abar gone, shubidha bodlale team-er shobai jane.
 * `true` = kichu bodleche (screen abar porar jonno).
 */
export async function refreshBenefits(tx: Tx, teamId: string): Promise<boolean> {
  const team = await tx.investorTeam.findUniqueOrThrow({ where: { id: teamId } });
  if (team.status !== 'active') return false;
  const r = await getTeamRules(tx);
  const now = new Date();
  const active = await countActive(tx, teamId, now, r);
  const level = benefitLevel(active, r);
  await tx.investorTeam.update({ where: { id: teamId }, data: { activeMembers: active, benefitLevel: level, activeCheckedAt: now } });
  await checkMilestones(tx, team, active, r); // dhap 5: prothombar 10 / 25 / 50 active
  // Purono level 1 (bad deya early access) = kichu na: 1 theke 0 hole khobor nai
  const unlocked = level === 2;
  if (unlocked === (team.benefitLevel === 2)) return active !== team.activeMembers;
  const n = benefitNotice(team, unlocked, active, r);
  const members = await tx.teamMember.findMany({ where: { teamId }, select: { userId: true } });
  await notifyMany(tx, members.map((m) => ({ userId: m.userId, ...n, link: { kind: 'team' as const, id: team.slug } })));
  await tx.teamEvent.create({ data: { teamId, type: unlocked ? 'benefit_unlocked' : 'benefit_lost', meta: { level, activeMembers: active } } });
  return true;
}

/* -------------------------------- use them -------------------------------- */

const teamOf = (db: Db, userId: string) =>
  db.teamMember.findUnique({ where: { userId }, select: { team: { select: { status: true, activeMembers: true } } } });

/** Withdraw: profit ongsher fee maaf kina */
export async function feeWaiverFor(db: Db, userId: string): Promise<boolean> {
  const m = await teamOf(db, userId);
  if (!m || m.team.status !== 'active') return false;
  return benefitsFor(m.team.activeMembers, await getTeamRules()).feeWaiver;
}

/** Team page ar /me-r progress bar. Team page-e kono taka-r shongkha nai, tai "active" howar $ niyom /benefits-e */
export async function benefitsOf(team: Pick<InvestorTeam, 'activeMembers' | 'activeCheckedAt'>, rules?: TeamRules) {
  const r = rules ?? (await getTeamRules());
  return {
    activeMembers: team.activeMembers,
    ...benefitsFor(team.activeMembers, r),
    feeWaiverMin: r.feeWaiverMin,
    checkedAt: team.activeCheckedAt?.toISOString() ?? null,
  };
}

/** GET /api/teams/benefits: withdraw-er "Team benefit" */
export async function myBenefits(userId: string) {
  const m = await prisma.teamMember.findUnique({ where: { userId }, include: { team: true } });
  const r = await getTeamRules();
  const rule = { activeMinCents: r.activeMinCents, activeDays: r.activeDays, weightFullHours: r.weightFullHours };
  if (!m || m.team.status !== 'active') {
    return { inTeam: false, activeMembers: 0, feeWaiver: false, feeWaiverMin: r.feeWaiverMin, ...rule, checkedAt: null };
  }
  return { inTeam: true, ...(await benefitsOf(m.team, r)), ...rule };
}

/* ----------------------------------- job ----------------------------------- */

const lockTeamRow = (tx: Tx, teamId: string) => tx.$queryRaw`SELECT "id" FROM "investor_teams" WHERE "id" = ${teamId} FOR UPDATE`;
const SWEEP = 200;

/**
 * Scheduler-er protibar: `touched` team (ei tick-e invest gona hoyeche) ar jader shesh gona purono.
 * Ferot dey jader shongkha bodleche.
 */
export async function runBenefitTick(touched: Iterable<string> = []): Promise<string[]> {
  const r = await getTeamRules();
  const stale = await prisma.investorTeam.findMany({
    where: { status: 'active', OR: [{ activeCheckedAt: null }, { activeCheckedAt: { lt: new Date(Date.now() - r.activeRecheckMinutes * 60_000) } }] },
    orderBy: { activeCheckedAt: { sort: 'asc', nulls: 'first' } },
    take: SWEEP,
    select: { id: true },
  });
  const changed: string[] = [];
  for (const id of new Set([...touched, ...stale.map((t) => t.id)])) {
    try {
      const did = await prisma.$transaction(async (tx) => {
        await lockTeamRow(tx, id);
        return refreshBenefits(tx, id);
      }, TX);
      if (did) changed.push(id);
    } catch (err) {
      logger.error({ err, teamId: id }, 'team benefit check failed');
    }
  }
  return changed;
}
