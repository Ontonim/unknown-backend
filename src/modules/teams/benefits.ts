/**
 * Team-er shubidha (TEAM_FEATURE_PLAN.md, dhap 3: §10).
 *
 *  "Active member" = KYC approved, account chalu, ar gato activeDays-e kompokkhe activeMinCents invest (cancel bad).
 *  5+ active: notun round schedule hole shathe shathe `team_early_access`, ar public-er 4 ghonta age invest.
 *  10+ active: withdraw-er profit ongsher fee maaf (network fee na).
 *
 * Shongkha team row-e thake (`activeMembers`, `benefitLevel`): member bodol-e shei transaction-e,
 * ar job-e (30 diner janala shore, tai activeRecheckMinutes por por abar). Ei file cycles.ts import kore na.
 */
import type { InvestorTeam, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { logger } from '../../lib/logger';
import { clockNow } from '../../lib/clock';
import { getTeamRules, type TeamRules } from '../../lib/settings';
import { notificationRow, notifyMany, teamsMuted } from '../notifications/service';
import { isRoundProduct } from '../invest/round';
import { benefitLevel, benefitsFor, inEarlyWindow } from './rules';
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

function benefitNotice(team: InvestorTeam, from: number, to: number, active: number, r: TeamRules) {
  const people = `Your team has ${active} active member${active === 1 ? '' : 's'}.`;
  if (to > from) {
    return to === 2
      ? { type: 'team_benefit_unlocked' as const, title: `${team.name}: withdrawal fees waived`, body: `${people} Fees on withdrawn profit are waived${from === 0 ? `, and you can invest ${r.earlyAccessHours} hours early` : ''}.` }
      : { type: 'team_benefit_unlocked' as const, title: `${team.name}: early access unlocked`, body: `${people} You can invest in new rounds ${r.earlyAccessHours} hours before everyone else.` };
  }
  return to === 1
    ? { type: 'team_benefit_lost' as const, title: `${team.name}: fee waiver paused`, body: `${people} Withdrawal fees come back until you have ${r.feeWaiverMin} again.` }
    : { type: 'team_benefit_lost' as const, title: `${team.name}: team benefits paused`, body: `${people} Early access comes back at ${r.earlyAccessMin}.` };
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
  if (level === team.benefitLevel) return active !== team.activeMembers;
  const n = benefitNotice(team, team.benefitLevel, level, active, r);
  const members = await tx.teamMember.findMany({ where: { teamId }, select: { userId: true } });
  await notifyMany(tx, members.map((m) => ({ userId: m.userId, ...n, link: { kind: 'team' as const, id: team.slug } })));
  await tx.teamEvent.create({ data: { teamId, type: level > team.benefitLevel ? 'benefit_unlocked' : 'benefit_lost', meta: { level, activeMembers: active } } });
  return true;
}

/* -------------------------------- use them -------------------------------- */

const teamOf = (db: Db, userId: string) =>
  db.teamMember.findUnique({ where: { userId }, select: { team: { select: { status: true, activeMembers: true } } } });

/** Invest: public khola-r age, early access team-er member hole ar janala khola thakle */
export async function earlyAccessFor(db: Db, userId: string, startsAt: Date, now: Date): Promise<boolean> {
  const m = await teamOf(db, userId);
  if (!m || m.team.status !== 'active') return false;
  const r = await getTeamRules(); // cache theke: tx diye porle cache bypass, tx-e +1 query
  return benefitsFor(m.team.activeMembers, r).earlyAccess && inEarlyWindow(startsAt, now, r.earlyAccessHours);
}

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
    earlyAccessMin: r.earlyAccessMin,
    earlyAccessHours: r.earlyAccessHours,
    feeWaiverMin: r.feeWaiverMin,
    checkedAt: team.activeCheckedAt?.toISOString() ?? null,
  };
}

/** GET /api/teams/benefits: product page-er "Team early access" ar withdraw-er "Team benefit" */
export async function myBenefits(userId: string) {
  const m = await prisma.teamMember.findUnique({ where: { userId }, include: { team: true } });
  const r = await getTeamRules();
  const rule = { activeMinCents: r.activeMinCents, activeDays: r.activeDays };
  if (!m || m.team.status !== 'active') {
    return { inTeam: false, activeMembers: 0, earlyAccess: false, feeWaiver: false, earlyAccessMin: r.earlyAccessMin, earlyAccessHours: r.earlyAccessHours, feeWaiverMin: r.feeWaiverMin, ...rule, checkedAt: null };
  }
  return { inTeam: true, ...(await benefitsOf(m.team, r)), ...rule };
}

/* ----------------------------------- job ----------------------------------- */

const lockTeamRow = (tx: Tx, teamId: string) => tx.$queryRaw`SELECT "id" FROM "investor_teams" WHERE "id" = ${teamId} FOR UPDATE`;
const SWEEP = 200;
const BATCH = 500;

/**
 * Scheduler-er protibar: `touched` team (ei tick-e invest gona hoyeche) ar jader shesh gona purono.
 * Tarpor early access notification. Ferot dey jader shongkha bodleche.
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
  await sendEarlyAccess(r).catch((err) => logger.error({ err }, 'team early access notice failed'));
  return changed;
}

/** Schedule kora round (ekhono public na): early access team-er protyeke ekbar (`dedupeKey`) */
export async function sendEarlyAccess(r: TeamRules): Promise<number> {
  const now = await clockNow();
  const campaigns = await prisma.campaign.findMany({
    where: { status: 'scheduled', startsAt: { gt: now }, endsAt: { gt: now }, product: { publishedAt: { lte: new Date() } } },
    include: { product: { select: { slug: true, name: true, fundingModel: true } } },
  });
  const rounds = campaigns.filter((c) => isRoundProduct(c.product));
  if (!rounds.length) return 0;
  const all = await prisma.teamMember.findMany({ where: { team: { status: 'active', activeMembers: { gte: r.earlyAccessMin } } }, select: { userId: true } });
  const muted = await teamsMuted(prisma, all.map((m) => m.userId));
  const members = all.filter((m) => !muted.has(m.userId));
  if (!members.length) return 0;
  let sent = 0;
  for (const c of rounds) {
    const open = inEarlyWindow(c.startsAt, now, r.earlyAccessHours);
    const message = {
      type: 'team_early_access' as const,
      title: `Early access: ${c.product.name.slice(0, 40)}`,
      body: open ? 'Your team can invest now, before it opens to everyone.' : `Your team can invest ${r.earlyAccessHours} hours before it opens to everyone.`,
      link: { kind: 'product' as const, id: c.product.slug },
    };
    const dedupeKey = `team_early_access:${c.id}`;
    for (let i = 0; i < members.length; i += BATCH) {
      const data = members.slice(i, i + BATCH).map((m) => ({ ...notificationRow({ ...message, userId: m.userId }), dedupeKey }));
      sent += (await prisma.notification.createMany({ data, skipDuplicates: true })).count;
    }
  }
  return sent;
}
