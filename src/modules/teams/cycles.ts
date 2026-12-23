/**
 * Investor team target cycle (TEAM_FEATURE_PLAN.md, dhap 2: §6, §7, §8.1, §11).
 *
 *  - Invest-er shomoy team-er chhap ar gona obodan (`stampFor`), cancel shomoy par hole job cycle-e jog kore (`countInvestment`).
 *  - Team-e kompokkhe minMembersForCycle jon hole prothom cycle; ekta puron holei porer-ta.
 *  - Puron: mot >= target ar team-e thaka protita shuru-r member minimum puron. Reward (dhap 4) ekhono nai.
 *
 * Lock-er order: investment row -> team row. Member bodol (service.ts) team row lock kore, ar ei file-er
 * member hook gulo shei transaction-ei chole. Ei file service.ts import kore na (ulto dike import ache).
 */
import { Prisma, type InvestorTeam, type ListedInvestment, type TeamCycle } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { logger } from '../../lib/logger';
import { clockNow } from '../../lib/clock';
import { audience, publish } from '../../lib/live';
import { getTeamRules, type TeamRules } from '../../lib/settings';
import { notifyMany, type NewNotification, type NotificationType } from '../notifications/service';
import { cycleState, cycleTerms, needPercent, percentOf, rewardRate, teamCredit, topChanges } from './rules';
import { refreshBenefits, runBenefitTick } from './benefits';
import { createCycleReward } from './rewards';
import { runCommissionTick } from './commission';

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;
const TX = { maxWait: 10_000, timeout: 20_000 };

const dollars = (cents: bigint) => `$${(Number(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Team page-er link soho notification (notifyMany-te ekshathe pathano hoy) */
const teamNote = (userId: string, type: NotificationType, title: string, body: string, slug: string): NewNotification =>
  ({ userId, type, title, body, link: { kind: 'team', id: slug } });

const record = (tx: Tx, teamId: string, type: string, userId: string | null, meta?: Prisma.InputJsonValue) =>
  tx.teamEvent.create({ data: { teamId, type, userId, actorId: null, ...(meta ? { meta } : {}) } });

/** Team row lock (closed team-o): member ba cycle onno keu ek shathe bodlate pare na */
const lockTeamRow = (tx: Tx, teamId: string) => tx.$queryRaw`SELECT "id" FROM "investor_teams" WHERE "id" = ${teamId} FOR UPDATE`;

export const openCycleOf = (db: Db, teamId: string) => db.teamCycle.findFirst({ where: { teamId, status: 'open' } });

/* ------------------------------- invest hook ------------------------------- */

/**
 * openInvestment-e (invest ar auto-renew): investor team-e thakle team-er id ar gona obodan.
 * Team-e na thakle kichu na. Gona hobe pore, cancel shomoy par hole.
 * `teamRules` transaction-er age (cache theke) pora thakle dao: tahole tx-e ar query na.
 */
export async function stampFor(
  tx: Tx,
  userId: string,
  amountCents: bigint,
  lockMs: number,
  teamRules?: TeamRules,
): Promise<{ teamId?: string; teamCreditCents?: bigint }> {
  const member = await tx.teamMember.findUnique({ where: { userId }, select: { teamId: true } });
  if (!member) return {};
  const rules = teamRules ?? (await getTeamRules(tx));
  return { teamId: member.teamId, teamCreditCents: teamCredit(amountCents, lockMs, rules.weightFullHours) };
}

/** Investment screen-er "ei invest team-e $X obodan rakhbe" */
export async function creditPreview(userId: string, amountCents: bigint, lockHours: number) {
  const [member, rules] = await Promise.all([prisma.teamMember.findUnique({ where: { userId }, select: { teamId: true } }), getTeamRules()]);
  const creditCents = teamCredit(amountCents, lockHours * 3_600_000, rules.weightFullHours);
  return {
    inTeam: !!member,
    creditCents,
    weightPercent: Math.min(100, Math.floor((lockHours / rules.weightFullHours) * 10_000) / 100),
    fullWeightHours: rules.weightFullHours,
  };
}

/**
 * Cancel (investor ba admin) investment claim korar POR, ek-i transaction-e. Cholte thaka cycle-e gona
 * hoye thakle oi obodan bad. Shesh howa cycle-e hat dey na.
 */
export async function uncountInvestment(tx: Tx, inv: ListedInvestment) {
  if (!inv.teamId || !inv.teamCycleId || !inv.teamCountedAt) return;
  await lockTeamRow(tx, inv.teamId);
  const cycle = await tx.teamCycle.findUnique({ where: { id: inv.teamCycleId } });
  if (!cycle || cycle.status !== 'open') return;
  const seat = await tx.teamCycleMember.findUnique({ where: { cycleId_userId: { cycleId: cycle.id, userId: inv.userId } } });
  if (!seat || seat.leftAt) return; // chhere geche: tar obodan agei bad
  const back = (inv.teamCreditCents ?? 0n) < seat.contributedCents ? inv.teamCreditCents ?? 0n : seat.contributedCents;
  if (back <= 0n) return;
  await tx.teamCycleMember.update({ where: { cycleId_userId: { cycleId: cycle.id, userId: inv.userId } }, data: { contributedCents: { decrement: back } } });
  await tx.teamCycle.update({ where: { id: cycle.id }, data: { totalCents: { decrement: back < cycle.totalCents ? back : cycle.totalCents } } });
}

/* ------------------------------- member hook ------------------------------- */

/** Lock kora team-e, member jog howar por (service.ts addMember) */
export async function memberJoined(tx: Tx, team: InvestorTeam, userId: string) {
  const cycle = await openCycleOf(tx, team.id);
  if (cycle) {
    // Majhe join: ei cycle-e minimum lage na, obodan ar bhag dutoi pabe (§6.3)
    await tx.teamCycleMember.upsert({
      where: { cycleId_userId: { cycleId: cycle.id, userId } },
      create: { cycleId: cycle.id, userId, required: false },
      update: { required: false, contributedCents: 0n, leftAt: null, joinedAt: new Date(), remindedAt: null },
    });
  } else {
    await startCycleIfReady(tx, team.id);
  }
  await settleCycle(tx, team.id);
  await refreshBenefits(tx, team.id); // dhap 3: active member
}

/** Lock kora team-e, member ber howar por (leave, remove, admin remove). Obodan ar minimum dutoi bad. */
export async function memberLeft(tx: Tx, team: InvestorTeam, userId: string) {
  await refreshBenefits(tx, team.id); // dhap 3: active member
  const cycle = await openCycleOf(tx, team.id);
  if (!cycle) return;
  const seat = await tx.teamCycleMember.findUnique({ where: { cycleId_userId: { cycleId: cycle.id, userId } } });
  if (seat && !seat.leftAt) {
    await tx.teamCycleMember.update({ where: { cycleId_userId: { cycleId: cycle.id, userId } }, data: { leftAt: new Date() } });
    const back = seat.contributedCents < cycle.totalCents ? seat.contributedCents : cycle.totalCents;
    if (back > 0n) await tx.teamCycle.update({ where: { id: cycle.id }, data: { totalCents: { decrement: back } } });
  }
  // Pichhiye thaka keu gele cycle puron hote pare (§8.1)
  await settleCycle(tx, team.id);
}

/** Team bondho: cholte thaka cycle-o bondho */
export const closeCycles = (tx: Tx, teamId: string) => tx.teamCycle.updateMany({ where: { teamId, status: 'open' }, data: { status: 'closed', completedAt: null } });

/* ---------------------------------- cycle ---------------------------------- */

/** Cholte thaka cycle na thakle ar team-e jothesto member thakle notun cycle; ekhon team-e jara ache shobai cycle member */
async function startCycleIfReady(tx: Tx, teamId: string, rules?: TeamRules): Promise<TeamCycle | null> {
  if (await openCycleOf(tx, teamId)) return null;
  const r = rules ?? (await getTeamRules(tx));
  const members = await tx.teamMember.findMany({ where: { teamId }, select: { userId: true } });
  if (members.length < r.minMembersForCycle) return null;
  const last = await tx.teamCycle.findFirst({ where: { teamId }, orderBy: { number: 'desc' }, select: { number: true } });
  const number = (last?.number ?? 0) + 1;
  const cycle = await tx.teamCycle.create({
    data: { teamId, number, memberCount: members.length, ...cycleTerms(members.length, r), rewardRate: rewardRate(members.length, r.rewardTiers) },
  });
  await tx.teamCycleMember.createMany({ data: members.map((m) => ({ cycleId: cycle.id, userId: m.userId, required: true })) });
  await record(tx, teamId, 'cycle_started', null, { number, members: members.length });
  return cycle;
}

/**
 * Lock kora team-e: cycle puron holo kina, ar ekbar-er alert (80%, "target puron kintu X jon pichhiye").
 * Puron hole porer cycle shathe shathe shuru.
 */
export async function settleCycle(tx: Tx, teamId: string): Promise<{ completed: number | null }> {
  const team = await tx.investorTeam.findUniqueOrThrow({ where: { id: teamId } });
  if (team.status !== 'active') return { completed: null };
  const cycle = await openCycleOf(tx, teamId);
  if (!cycle) return { completed: null };
  const rules = await getTeamRules(tx);
  const seats = await tx.teamCycleMember.findMany({ where: { cycleId: cycle.id } });
  const state = cycleState(cycle, seats, team.memberCount, rules.minMembersForCycle);
  const members = await tx.teamMember.findMany({ where: { teamId }, select: { userId: true, role: true } });
  const progress = percentOf(cycle.totalCents, cycle.targetCents);

  if (state.complete) {
    const now = new Date();
    const claimed = await tx.teamCycle.updateMany({ where: { id: cycle.id, status: 'open' }, data: { status: 'completed', completedAt: now } });
    if (claimed.count !== 1) return { completed: null };
    await tx.investorTeam.update({ where: { id: teamId }, data: { cyclesCompleted: { increment: 1 } } });
    await record(tx, teamId, 'cycle_completed', null, { number: cycle.number, members: seats.filter((s) => !s.leftAt).length });
    // Dhap 4 (§8.4): ei transaction-ei reward ar protyeker bhag, admin-er approve-er opekkhay
    const { shares } = await createCycleReward(tx, team, cycle, seats, rules);
    await notifyMany(tx, members.map((m) => {
      const share = shares.get(m.userId);
      const body = share && share > 0n
        ? `Cycle ${cycle.number} is complete. Your share is ${dollars(share)}, waiting for approval.`
        : `Cycle ${cycle.number} is complete. The next cycle has started.`;
      return teamNote(m.userId, 'team_cycle_completed', `${team.name} reached its target`, body, team.slug);
    }));
    await startCycleIfReady(tx, teamId, rules);
    return { completed: cycle.number };
  }

  if (state.reached && state.behind.length && !cycle.behindAlertAt) {
    // Target puron, kintu kew minimum-e nai: leader, moderator ar pichhiye thaka member
    await tx.teamCycle.update({ where: { id: cycle.id }, data: { behindAlertAt: new Date() } });
    const n = state.behind.length;
    const behind = new Map(state.behind.map((s) => [s.userId, s]));
    const notes: NewNotification[] = [];
    for (const m of members) {
      const seat = behind.get(m.userId);
      if (seat) {
        const need = needPercent(seat.contributedCents, cycle.minimumCents, cycle.targetCents);
        notes.push(teamNote(m.userId, 'team_behind_alert', `${team.name} is waiting for you`, `The team reached its target. You need ${need}% more of the target to finish the cycle.`, team.slug));
      } else if (m.role !== 'member') {
        notes.push(teamNote(m.userId, 'team_behind_alert', `Target reached, ${n} ${n === 1 ? 'member is' : 'members are'} behind`, `Cycle ${cycle.number} finishes when everyone reaches their minimum.`, team.slug));
      }
    }
    await notifyMany(tx, notes);
  } else if (!state.reached && !cycle.progressAlertAt && progress >= rules.progressAlertPercent) {
    await tx.teamCycle.update({ where: { id: cycle.id }, data: { progressAlertAt: new Date() } });
    await notifyMany(tx, members.map((m) => teamNote(m.userId, 'team_progress', `${team.name} is at ${Math.floor(progress)}%`, `Cycle ${cycle.number} is close to its target.`, team.slug)));
  }
  return { completed: null };
}

/* ----------------------------------- job ----------------------------------- */

type Claimed = { id: string; userId: string; teamCreditCents: bigint | null };

/** Kichu investment ekshathe ek cycle-e: user proti jog kore seat, cycle total ekbar, tarpor settle. Query ~6 + settle. */
async function addToCycle(tx: Tx, teamId: string, cycle: TeamCycle, rows: Claimed[]) {
  const byUser = new Map<string, bigint>();
  for (const r of rows) byUser.set(r.userId, (byUser.get(r.userId) ?? 0n) + (r.teamCreditCents ?? 0n));
  const users = [...byUser.keys()];
  const cents = users.map((u) => String(byUser.get(u)));
  await tx.teamCycleMember.createMany({ data: users.map((userId) => ({ cycleId: cycle.id, userId, required: false })), skipDuplicates: true });
  await tx.$executeRaw`UPDATE team_cycle_members m SET "contributedCents" = m."contributedCents" + d.cents
    FROM unnest(${users}::text[], ${cents}::text[]::bigint[]) AS d("userId", cents)
    WHERE m."cycleId" = ${cycle.id} AND m."userId" = d."userId"`;
  const total = [...byUser.values()].reduce((a, b) => a + b, 0n);
  await tx.teamCycle.update({ where: { id: cycle.id }, data: { totalCents: { increment: total } } });
  await tx.listedInvestment.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { teamCycleId: cycle.id } });
  await settleCycle(tx, teamId);
}

/**
 * Ek team-er shob due investment ek transaction-e: age investment row claim (teamCountedAt, RETURNING), tarpor team lock.
 * Target-e na pouchale shob ekshathe (O(1) query, ager investment proti ~10). Target-er kachhe ekta ekta, karon
 * ager moto cycle puron howar por-er investment porer cycle-e jabe; eta kom-i hoy.
 * Ferot dey koyta claim holo.
 */
async function countTeam(teamId: string, ids: string[], now: Date): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const claimed = await tx.listedInvestment.updateManyAndReturn({
      where: { id: { in: ids }, teamId, teamCountedAt: null, status: { not: 'cancelled' }, cancellableUntil: { lt: now } },
      data: { teamCountedAt: now },
      select: { id: true, userId: true, teamCreditCents: true },
    });
    if (!claimed.length) return 0;
    await lockTeamRow(tx, teamId);
    const team = await tx.investorTeam.findUniqueOrThrow({ where: { id: teamId }, select: { status: true } });
    if (team.status !== 'active') return claimed.length; // team bondho: gona hoy na (§6.3)
    const stillIn = new Set(
      (await tx.teamMember.findMany({ where: { teamId, userId: { in: [...new Set(claimed.map((c) => c.userId))] } }, select: { userId: true } })).map((m) => m.userId),
    );
    // Investor team chhereche: gona hoy na (§6.3). Purono theke notun krome (ids due query-r krome).
    const order = new Map(ids.map((id, i) => [id, i]));
    const left = claimed.filter((c) => stillIn.has(c.userId)).sort((a, b) => order.get(a.id)! - order.get(b.id)!);
    while (left.length) {
      const cycle = await openCycleOf(tx, teamId);
      if (!cycle) break; // ekhono cycle shuru hoy ni (minMembersForCycle-er kom)
      // Target-er niche thaka prothom k ta ekshathe; je ta target chhoy, sheta eka (tarpor settle, dorkar hole notun cycle)
      let k = 0;
      for (let total = cycle.totalCents; k < left.length && total + (left[k]!.teamCreditCents ?? 0n) < cycle.targetCents; k++) total += left[k]!.teamCreditCents ?? 0n;
      await addToCycle(tx, teamId, cycle, left.splice(0, Math.max(k, 1)));
    }
    return claimed.length;
  }, TX);
}

const BATCH = 500;

export type TeamTick = { counted: number; teams: number; boardChanged: boolean; commissions: { paid: number; held: number; told: number } };

/** Scheduler-er protibar: cancel shomoy par howa team investment gona, tarpor leaderboard-er top 10 */
export async function runTeamTick(): Promise<TeamTick> {
  const now = await clockNow();
  const due = await prisma.listedInvestment.findMany({
    where: { teamId: { not: null }, teamCountedAt: null, status: { not: 'cancelled' }, cancellableUntil: { lt: now } },
    orderBy: [{ cancellableUntil: 'asc' }, { id: 'asc' }],
    take: BATCH,
    select: { id: true, teamId: true },
  });
  // Team dhore bhag (O(K)): team proti ek transaction
  const byTeam = new Map<string, string[]>();
  for (const d of due) {
    const list = byTeam.get(d.teamId!);
    if (list) list.push(d.id);
    else byTeam.set(d.teamId!, [d.id]);
  }
  const touched = new Set<string>();
  let counted = 0;
  for (const [teamId, ids] of byTeam) {
    try {
      const n = await countTeam(teamId, ids, now);
      counted += n;
      if (n) touched.add(teamId);
    } catch (err) {
      logger.error({ err, teamId, investments: ids.length }, 'team count failed');
    }
  }
  // Dhap 3: notun invest kauke active korte pare; purono gona-o abar
  for (const teamId of await runBenefitTick(byTeam.keys())) touched.add(teamId);
  if (touched.size) {
    const members = await prisma.teamMember.findMany({ where: { teamId: { in: [...touched] } }, select: { userId: true } });
    publish(members.map((m) => audience.investor(m.userId)), 'teams');
  }
  const boardChanged = await checkTopTen();
  if (touched.size || boardChanged) publish([audience.market], 'team_board');
  // Team commission (0025): payout-e bosha "due" wallet-e, ar dine ekbar jog-er notification
  const commissions = await runCommissionTick(now).catch((err) => {
    logger.error({ err }, 'team commission tick failed');
    return { paid: 0, held: 0, told: 0 };
  });
  return { counted, teams: touched.size, boardChanged, commissions };
}

/* -------------------------------- leaderboard -------------------------------- */

export type BoardRow = {
  id: string;
  name: string;
  slug: string;
  logoKey: string | null;
  hideOnBoard: boolean;
  memberCount: number;
  cyclesCompleted: number;
  totalCents: bigint | null;
  targetCents: bigint | null;
  rank: bigint;
};

/**
 * Live rank (§11): mot puron kora cycle, shoman hole cholte thaka cycle-er %, tarpor je age khulechhe.
 * `teamId` dile shudhu oi team-er row (tar rank).
 */
export function boardRows(db: Db, opts: { limit: number; offset?: number } | { teamId: string } | { all: true }): Promise<BoardRow[]> {
  const ranked = Prisma.sql`
    SELECT t."id", t."name", t."slug", t."logoKey", t."hideOnBoard", t."memberCount", t."cyclesCompleted",
           c."totalCents", c."targetCents",
           ROW_NUMBER() OVER (
             ORDER BY t."cyclesCompleted" DESC,
                      COALESCE(c."totalCents"::numeric / NULLIF(c."targetCents", 0), 0) DESC,
                      t."createdAt" ASC, t."id" ASC
           ) AS "rank"
    FROM "investor_teams" t
    LEFT JOIN "team_cycles" c ON c."teamId" = t."id" AND c."status" = 'open'
    WHERE t."status" = 'active'`;
  if ('teamId' in opts) return db.$queryRaw<BoardRow[]>`SELECT * FROM (${ranked}) b WHERE b."id" = ${opts.teamId}`;
  if ('all' in opts) return db.$queryRaw<BoardRow[]>`SELECT * FROM (${ranked}) b ORDER BY b."rank"`;
  return db.$queryRaw<BoardRow[]>`SELECT * FROM (${ranked}) b ORDER BY b."rank" LIMIT ${opts.limit} OFFSET ${opts.offset ?? 0}`;
}

export type Board = { at: number; rows: BoardRow[]; byId: Map<string, BoardRow> };
/** Leaderboard koto purono hote pare. Team tick (protibar) taja kore, tai beshirbhag shomoy aro kom. */
const BOARD_TTL_MS = 15_000;
let board: Board | null = null;
let loadingBoard: Promise<Board> | null = null;

/**
 * Puro leaderboard memory-te (ek query, ek shathe onek request ashleo ekbar). Request-e top list `slice`,
 * nijer team-er rank `Map` lookup O(1); ager moto protita request-e duibar window query na.
 */
export function rankedBoard(fresh = false): Promise<Board> {
  if (!fresh && board && Date.now() - board.at < BOARD_TTL_MS) return Promise.resolve(board);
  if (loadingBoard) return loadingBoard;
  const load: Promise<Board> = boardRows(prisma, { all: true })
    .then((rows) => {
      const loaded = { at: Date.now(), rows, byId: new Map(rows.map((r) => [r.id, r])) };
      if (loadingBoard === load) board = loaded; // majhkhane forgetBoard hole purono data rakhe na
      return loaded;
    })
    .finally(() => {
      if (loadingBoard === load) loadingBoard = null;
    });
  loadingBoard = load;
  return load;
}

/** Team-er naam ba "hide" bodlale: porer request database theke notun kore pore */
export function forgetBoard(): void {
  board = null;
  loadingBoard = null;
}

export const boardProgress = (r: Pick<BoardRow, 'totalCents' | 'targetCents'>) => (r.targetCents ? percentOf(r.totalCents ?? 0n, r.targetCents) : null);

const TOP = 10;
const TOP_KEY = 'team_board_top';

/** Top 10-e dhukle ba ber hole team-er shobai jane. Prothombar shudhu mone rakhe. */
async function checkTopTen(): Promise<boolean> {
  const now = (await rankedBoard(true)).rows.slice(0, TOP).map((r) => r.id);
  const row = await prisma.appSetting.findUnique({ where: { key: TOP_KEY } });
  const before = row ? (JSON.parse(row.value) as string[]) : null;
  const value = JSON.stringify(now);
  if (before && JSON.stringify(before) === value) return false;
  await prisma.$transaction(async (tx) => {
    await tx.appSetting.upsert({ where: { key: TOP_KEY }, create: { key: TOP_KEY, value }, update: { value } });
    if (!before) return;
    const { entered, left } = topChanges(before, now);
    const teams = await tx.investorTeam.findMany({ where: { id: { in: [...entered, ...left] }, status: 'active' }, include: { members: { select: { userId: true } } } });
    const inTop = new Set(entered);
    await notifyMany(tx, teams.flatMap((t) => t.members.map((m) => inTop.has(t.id)
      ? teamNote(m.userId, 'team_rank_changed', `${t.name} is in the top ${TOP}`, 'Keep going to stay on the leaderboard.', t.slug)
      : teamNote(m.userId, 'team_rank_changed', `${t.name} left the top ${TOP}`, 'Finish the next cycle to climb back.', t.slug))));
  }, TX);
  return true;
}
