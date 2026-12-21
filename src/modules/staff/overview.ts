/**
 * Admin-er live Overview: ekta API-te shob shongkha. Duto dhoron:
 *   "ekhon" (filter-e bodlay na): reserve, wallet, chalu investment, company-r hisab, shotorkota
 *   "ei shomoye" (?range=): invest, deposit, withdraw, payout, aay, khoroch, chart-er bucket
 * Shob taka cent-e; "today" Bangladesh-er midnight theke. Live: kono change hole staff-ke SSE
 * shongket jay (lib/live), dashboard abar pore; cache 15 second fixed (overview() dekho).
 */
import { Router } from 'express';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { clockNow } from '../../lib/clock';
import { cacheGetOrSet } from '../../lib/cache';
import { centsToNumber, CURRENCY } from '../../lib/cents';
import { liveVersion } from '../../lib/live';
import { getRules } from '../../lib/settings';
import { effectiveStatus } from '../browse/campaign';
import { timesOf } from '../invest/service';
import { RESERVE, REVENUE } from '../invest/ledger';
import { parse } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { permit } from './core';
import { companyLedgers, roundExposureCents } from './rounds';
import { accountNets, cachedCompaniesBehind, lastLedgerCheck } from './treasury';
import { dashboard } from './settings';
import { adapterFor, chainOn, unitsToCents } from '../chain';
import { walletFlow } from './walletFlow';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** Bangladesh UTC+6, DST nai */
const BD = 6 * HOUR;

export const RANGES = ['today', '4h', '12h', '24h', '3d', '7d', '15d', '1m', '2m', '3m', '4m', '5m', '6m', 'all'] as const;
export type Range = (typeof RANGES)[number];

const RANGE_MS: Record<Exclude<Range, 'today' | 'all'>, number> = {
  '4h': 4 * HOUR, '12h': 12 * HOUR, '24h': DAY, '3d': 3 * DAY, '7d': 7 * DAY, '15d': 15 * DAY,
  '1m': 30 * DAY, '2m': 60 * DAY, '3m': 90 * DAY, '4m': 120 * DAY, '5m': 150 * DAY, '6m': 180 * DAY,
};

/** Chart-er bucket: shomoy-ta 36-ta-r beshi bhage na jay emon shobcheye chhoto "shundor" step */
const STEPS = [5 * MIN, 10 * MIN, 15 * MIN, 30 * MIN, HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 3 * DAY, 7 * DAY, 14 * DAY, 30 * DAY];
export const MAX_BUCKETS = 36;

export function bucketStep(spanMs: number): number {
  return STEPS.find((s) => spanMs / s <= MAX_BUCKETS) ?? STEPS[STEPS.length - 1]!;
}

/** Bangladesh-er aj-er midnight (UTC-te) */
export const bdMidnight = (now: number) => Math.floor((now + BD) / DAY) * DAY - BD;

/**
 * Filter-er shomoy: [from, to) ar tulona-r jonno ager shoman shomoy. "today": aj-er midnight
 * theke ekhon, tulona kal-er ek-i shomoy porjonto. "all": prothom data theke.
 */
export function windowOf(range: Range, now: number, firstAt: number | null) {
  let from: number;
  if (range === 'today') from = bdMidnight(now);
  else if (range === 'all') from = Math.min(firstAt ?? now - DAY, now - HOUR);
  else from = now - RANGE_MS[range];
  const span = Math.max(now - from, MIN);
  const step = bucketStep(span);
  // Bucket-gulo Bangladesh-er ghori dhore (din bhag hoy midnight-e)
  const origin = step >= DAY ? bdMidnight(from) : Math.floor(from / step) * step;
  return { from, to: now, span, step, origin, previous: range === 'all' ? null : { from: from - span, to: from } };
}

/* ---------------------------------- flows ---------------------------------- */

const at = (d: number) => new Date(d).toISOString();

/** Ek shomoyer taka-r prohoh: invest, deposit (shesh), withdraw (pathano), payout */
const flowsSql = (from: number, to: number) => Prisma.sql`
  SELECT "createdAt" AS t, 'invested' AS k, "amountCents" AS c FROM listed_investments
    WHERE status <> 'cancelled' AND "createdAt" >= ${at(from)}::timestamptz AND "createdAt" < ${at(to)}::timestamptz
  UNION ALL SELECT COALESCE("completedAt", "createdAt"), 'deposits', "amountCents" FROM wallet_transactions
    WHERE type = 'deposit' AND status = 'completed' AND COALESCE("completedAt", "createdAt") >= ${at(from)}::timestamptz AND COALESCE("completedAt", "createdAt") < ${at(to)}::timestamptz
  UNION ALL SELECT COALESCE("decidedAt", "requestedAt"), 'withdrawals', "amountCents" FROM crypto_withdrawals
    WHERE state IN ('sent', 'completed') AND COALESCE("decidedAt", "requestedAt") >= ${at(from)}::timestamptz AND COALESCE("decidedAt", "requestedAt") < ${at(to)}::timestamptz
  UNION ALL SELECT "paidOutAt", 'payouts', COALESCE("payoutCents", 0) FROM listed_investments
    WHERE status = 'paid_out' AND "paidOutAt" >= ${at(from)}::timestamptz AND "paidOutAt" < ${at(to)}::timestamptz`;

type FlowKey = 'invested' | 'deposits' | 'withdrawals' | 'payouts';
const FLOW_KEYS: FlowKey[] = ['invested', 'deposits', 'withdrawals', 'payouts'];
type Flow = { cents: number; count: number };

async function flowTotals(from: number, to: number): Promise<Record<FlowKey, Flow>> {
  const rows = await prisma.$queryRaw<{ k: FlowKey; cents: bigint; n: number }[]>`
    SELECT k, SUM(c)::bigint AS cents, COUNT(*)::int AS n FROM (${flowsSql(from, to)}) x GROUP BY k`;
  return Object.fromEntries(
    FLOW_KEYS.map((k) => {
      const r = rows.find((x) => x.k === k);
      return [k, { cents: centsToNumber(r?.cents ?? 0n), count: r?.n ?? 0 }];
    }),
  ) as Record<FlowKey, Flow>;
}

async function flowSeries(w: ReturnType<typeof windowOf>) {
  const rows = await prisma.$queryRaw<{ b: Date; k: FlowKey; cents: bigint }[]>`
    SELECT date_bin(${`${w.step / 1000} seconds`}::interval, t, ${at(w.origin)}::timestamptz) AS b, k, SUM(c)::bigint AS cents
    FROM (${flowsSql(w.from, w.to)}) x GROUP BY 1, 2`;
  const points: ({ at: string } & Record<FlowKey, number>)[] = [];
  for (let t = w.origin; t < w.to; t += w.step) points.push({ at: at(t), invested: 0, deposits: 0, withdrawals: 0, payouts: 0 });
  for (const r of rows) {
    const i = Math.round((r.b.getTime() - w.origin) / w.step);
    if (points[i]) points[i][r.k] += centsToNumber(r.cents);
  }
  return points;
}

/* ------------------------------- the payload ------------------------------- */

const FEE_TYPES = ['transaction_fee', 'withdrawal_fee'];
const COST_TYPES = ['low_risk_protection', 'not_recovered', 'settlement', 'round_shortfall', 'expense'];
const WAITING_WITHDRAWALS = ['awaiting_review', 'on_hold', 'approved'] as const;

async function windowFigures(from: number, to: number) {
  const range = { gte: new Date(from), lt: new Date(to) };
  const [
    flows, investors, newInvestors, firstTime, byPlan, slots, cancelled, results, top, revenue, costs, reversed,
    depositsFailed, firstDepositors, byCoin, withdrawalsEnded, approval, expenseRows,
  ] = await Promise.all([
    flowTotals(from, to),
    prisma.$queryRaw<{ n: number }[]>`SELECT COUNT(DISTINCT "userId")::int AS n FROM listed_investments
      WHERE status <> 'cancelled' AND "createdAt" >= ${at(from)}::timestamptz AND "createdAt" < ${at(to)}::timestamptz`,
    prisma.user.count({ where: { role: 'USER', createdAt: range } }),
    prisma.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM (SELECT "userId" FROM listed_investments WHERE status <> 'cancelled' GROUP BY "userId"
      HAVING MIN("createdAt") >= ${at(from)}::timestamptz AND MIN("createdAt") < ${at(to)}::timestamptz) x`,
    prisma.listedInvestment.groupBy({ by: ['plan'], where: { createdAt: range, status: { not: 'cancelled' } }, _sum: { amountCents: true }, _count: { _all: true } }),
    prisma.listedInvestment.groupBy({ by: ['slotHours'], where: { createdAt: range, status: { not: 'cancelled' }, plan: 'high_risk', slotHours: { not: null } }, _sum: { amountCents: true }, _count: { _all: true } }),
    prisma.listedInvestment.count({ where: { cancelledAt: range } }),
    prisma.$queryRaw<{ profit: bigint; loss: bigint }[]>`SELECT COALESCE(SUM(GREATEST("profitCents", 0)), 0)::bigint AS profit, COALESCE(SUM(LEAST("profitCents", 0)), 0)::bigint AS loss
      FROM listed_investments WHERE status = 'paid_out' AND "paidOutAt" >= ${at(from)}::timestamptz AND "paidOutAt" < ${at(to)}::timestamptz`,
    prisma.$queryRaw<{ id: string; username: string; cents: bigint; n: number }[]>`SELECT u.id, u.username, SUM(i."amountCents")::bigint AS cents, COUNT(*)::int AS n
      FROM listed_investments i JOIN users u ON u.id = i."userId"
      WHERE i.status <> 'cancelled' AND i."createdAt" >= ${at(from)}::timestamptz AND i."createdAt" < ${at(to)}::timestamptz
      GROUP BY u.id, u.username ORDER BY cents DESC LIMIT 10`,
    prisma.platformLedgerEntry.aggregate({ where: { at: range, toAccount: REVENUE, type: { in: FEE_TYPES } }, _sum: { amountCents: true } }),
    prisma.platformLedgerEntry.groupBy({ by: ['type', 'fromAccount'], where: { at: range, type: { in: COST_TYPES } }, _sum: { amountCents: true, memoCents: true } }),
    // Ulto kora khoroch bad
    prisma.platformLedgerEntry.aggregate({ where: { at: range, type: 'reversal', toAccount: { in: [REVENUE, RESERVE, 'outside'] }, fromAccount: 'expenses' }, _sum: { amountCents: true } }),
    prisma.walletTransaction.count({ where: { type: 'deposit', status: { in: ['failed', 'reversed'] }, createdAt: range } }),
    prisma.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM (SELECT "userId" FROM wallet_transactions WHERE type = 'deposit' AND status = 'completed'
      GROUP BY "userId" HAVING MIN(COALESCE("completedAt", "createdAt")) >= ${at(from)}::timestamptz AND MIN(COALESCE("completedAt", "createdAt")) < ${at(to)}::timestamptz) x`,
    prisma.walletTransaction.groupBy({ by: ['asset', 'network'], where: { type: 'deposit', status: 'completed', createdAt: range }, _sum: { amountCents: true }, _count: { _all: true } }),
    prisma.cryptoWithdrawal.groupBy({ by: ['state'], where: { decidedAt: range, state: { in: ['rejected', 'failed'] } }, _count: { _all: true } }),
    prisma.$queryRaw<{ ms: number | null }[]>`SELECT AVG(EXTRACT(EPOCH FROM ("decidedAt" - COALESCE("confirmedAt", "requestedAt"))) * 1000)::float AS ms
      FROM crypto_withdrawals WHERE state IN ('approved', 'sent', 'completed') AND "decidedAt" >= ${at(from)}::timestamptz AND "decidedAt" < ${at(to)}::timestamptz`,
    // Ulto kora hoyni emon khoroch, bhag dhore
    prisma.$queryRaw<{ category: string; cents: bigint; n: number }[]>`SELECT COALESCE(e.meta->>'category', 'other') AS category, SUM(e."amountCents")::bigint AS cents, COUNT(*)::int AS n
      FROM platform_ledger e WHERE e.type = 'expense' AND e.at >= ${at(from)}::timestamptz AND e.at < ${at(to)}::timestamptz
        AND NOT EXISTS (SELECT 1 FROM platform_ledger r WHERE r."reversesId" = e.id)
      GROUP BY 1 ORDER BY 2 DESC`,
  ]);
  const cost = (type: string, pick: 'amountCents' | 'memoCents', from?: string) =>
    centsToNumber(costs.filter((c) => c.type === type && (!from || c.fromAccount === from)).reduce((n, c) => n + (c._sum[pick] ?? 0n), 0n));
  const expenses = Math.max(0, cost('expense', 'amountCents') - centsToNumber(reversed._sum.amountCents ?? 0n));
  const costParts = {
    lowRiskProtectionCents: cost('low_risk_protection', 'memoCents'),
    notRecoveredCents: cost('not_recovered', 'memoCents'),
    underpaidSettlementsCents: cost('settlement', 'amountCents', RESERVE),
    reserveCoveredCompaniesCents: cost('round_shortfall', 'amountCents'),
    expensesCents: expenses,
  };
  const costTotal = Object.values(costParts).reduce((n, c) => n + c, 0);
  const revenueCents = centsToNumber(revenue._sum.amountCents ?? 0n);
  const plan = (p: string) => byPlan.find((x) => x.plan === p);
  return {
    invested: flows.invested,
    deposits: flows.deposits,
    withdrawals: { cents: -flows.withdrawals.cents < 0 ? flows.withdrawals.cents : Math.abs(flows.withdrawals.cents), count: flows.withdrawals.count },
    payouts: flows.payouts,
    netFlowCents: flows.deposits.cents - Math.abs(flows.withdrawals.cents),
    investors: investors[0]?.n ?? 0,
    newInvestors,
    firstTimeInvestors: firstTime[0]?.n ?? 0,
    averageInvestmentCents: flows.invested.count ? Math.round(flows.invested.cents / flows.invested.count) : 0,
    byPlan: (['low_risk', 'high_risk'] as const).map((p) => ({ plan: p, cents: centsToNumber(plan(p)?._sum.amountCents ?? 0n), count: plan(p)?._count._all ?? 0 })),
    slots: slots
      .map((s) => ({ slotHours: s.slotHours!, cents: centsToNumber(s._sum.amountCents ?? 0n), count: s._count._all }))
      .sort((a, b) => a.slotHours - b.slotHours),
    cancelled,
    investorProfitCents: centsToNumber(results[0]?.profit ?? 0n),
    investorLossCents: -centsToNumber(results[0]?.loss ?? 0n),
    topInvestors: top.map((t) => ({ investorId: t.id, username: t.username, cents: centsToNumber(t.cents), count: t.n })),
    revenueCents,
    costs: { ...costParts, totalCents: costTotal },
    profitCents: revenueCents - costTotal,
    expensesByCategory: expenseRows.map((e) => ({ category: e.category, cents: centsToNumber(e.cents), count: e.n })),
    depositsFailed,
    firstTimeDepositors: firstDepositors[0]?.n ?? 0,
    depositsByCoin: byCoin
      .map((c) => ({ asset: c.asset ?? 'other', network: c.network ?? '', cents: centsToNumber(c._sum.amountCents ?? 0n), count: c._count._all }))
      .sort((a, b) => b.cents - a.cents),
    withdrawalsRejected: withdrawalsEnded.find((x) => x.state === 'rejected')?._count._all ?? 0,
    withdrawalsFailed: withdrawalsEnded.find((x) => x.state === 'failed')?._count._all ?? 0,
    averageApprovalMs: approval[0]?.ms === null || approval[0]?.ms === undefined ? null : Math.round(approval[0].ms),
  };
}

/** Shamne koto dite hobe: chalu investment, ferot-er din (maturesAt) dhore. Ashol + lav (ba loss) */
async function obligations(now: number) {
  const rows = await prisma.$queryRaw<{ w: string; principal: bigint; profit: bigint; n: number }[]>`
    SELECT w, SUM("amountCents")::bigint AS principal,
      SUM(CASE WHEN COALESCE("returnPercent", 0) <= -100 THEN -"amountCents"
               ELSE TRUNC("amountCents" * ROUND(COALESCE("returnPercent", 0)::numeric * 100) / 10000) END)::bigint AS profit,
      COUNT(*)::int AS n
    FROM (SELECT *, CASE WHEN "maturesAt" < ${at(now + DAY)}::timestamptz THEN '24h'
                         WHEN "maturesAt" < ${at(now + 7 * DAY)}::timestamptz THEN '7d'
                         WHEN "maturesAt" < ${at(now + 30 * DAY)}::timestamptz THEN '30d' ELSE 'later' END AS w
          FROM listed_investments WHERE status IN ('active', 'calculating')) x
    GROUP BY w`;
  // Prottek janala tar ager-gulo shoho (7d = 24h + 7d)
  const order = ['24h', '7d', '30d'] as const;
  let p = 0n;
  let g = 0n;
  let n = 0;
  return order.map((key) => {
    const r = rows.find((x) => x.w === key);
    p += r?.principal ?? 0n;
    g += r?.profit ?? 0n;
    n += r?.n ?? 0;
    return { within: key, investments: n, principalCents: centsToNumber(p), profitCents: centsToNumber(g), totalCents: centsToNumber(p + g) };
  });
}

async function feed() {
  const [investments, paid, cash, withdrawals, manual, users] = await Promise.all([
    prisma.listedInvestment.findMany({ orderBy: { createdAt: 'desc' }, take: 15, select: { id: true, createdAt: true, amountCents: true, plan: true, slotHours: true, status: true, user: { select: { username: true } }, product: { select: { name: true } } } }),
    prisma.listedInvestment.findMany({ where: { status: 'paid_out' }, orderBy: { paidOutAt: 'desc' }, take: 10, select: { id: true, paidOutAt: true, payoutCents: true, profitCents: true, user: { select: { username: true } }, product: { select: { name: true } } } }),
    prisma.walletTransaction.findMany({ where: { type: 'deposit' }, orderBy: { createdAt: 'desc' }, take: 10, select: { id: true, createdAt: true, completedAt: true, status: true, amountCents: true, asset: true, user: { select: { username: true } } } }),
    prisma.cryptoWithdrawal.findMany({ where: { state: { notIn: ['awaiting_code', 'expired'] } }, orderBy: { requestedAt: 'desc' }, take: 10, select: { id: true, requestedAt: true, decidedAt: true, state: true, amountCents: true, user: { select: { username: true } } } }),
    prisma.platformLedgerEntry.findMany({ where: { type: { in: ['round_release', 'round_repayment', 'reserve_top_up', 'reserve_withdrawal', 'expense', 'round_shortfall'] } }, orderBy: { at: 'desc' }, take: 10 }),
    prisma.user.findMany({ where: { role: 'USER' }, orderBy: { createdAt: 'desc' }, take: 5, select: { id: true, createdAt: true, username: true } }),
  ]);
  const money = (c: bigint) => centsToNumber(c < 0n ? -c : c);
  const items = [
    ...investments.map((i) => ({
      id: `inv-${i.id}`, at: iso(i.createdAt), kind: i.status === 'cancelled' ? 'cancel' : 'invest', amountCents: money(i.amountCents),
      title: `${i.user.username} invested in ${i.product.name}`,
      detail: i.plan === 'high_risk' ? `High risk${i.slotHours ? `, ${i.slotHours}h slot` : ''}` : 'Low risk',
    })),
    ...paid.map((i) => ({
      id: `pay-${i.id}`, at: iso(i.paidOutAt!), kind: 'payout', amountCents: money(i.payoutCents ?? 0n),
      title: `${i.user.username} was paid from ${i.product.name}`,
      detail: (i.profitCents ?? 0n) >= 0n ? `Profit $${(centsToNumber(i.profitCents ?? 0n) / 100).toFixed(2)}` : `Loss $${(centsToNumber(-(i.profitCents ?? 0n)) / 100).toFixed(2)}`,
    })),
    ...cash.map((d) => ({
      id: `dep-${d.id}`, at: iso(d.completedAt ?? d.createdAt), kind: d.status === 'completed' ? 'deposit' : d.status === 'pending' ? 'deposit_pending' : 'deposit_failed',
      amountCents: money(d.amountCents), title: `${d.user.username} ${d.status === 'completed' ? 'deposited' : d.status === 'pending' ? 'is depositing' : 'deposit failed'}`, detail: d.asset ?? '',
    })),
    ...withdrawals.map((w) => ({
      id: `wd-${w.id}`, at: iso(w.decidedAt ?? w.requestedAt), kind: ['sent', 'completed'].includes(w.state) ? 'withdrawal' : ['rejected', 'failed'].includes(w.state) ? 'withdrawal_failed' : 'withdrawal_pending',
      amountCents: money(w.amountCents), title: `${w.user.username} withdrawal ${w.state.replace('_', ' ')}`, detail: '',
    })),
    ...manual.map((e) => ({
      id: `led-${e.id}`, at: iso(e.at), kind: e.type, amountCents: money(e.amountCents),
      title: ({ round_release: 'Admin paid a company', round_repayment: 'A company paid the admin', reserve_top_up: 'Own funds added', reserve_withdrawal: 'Own funds taken out', expense: 'Expense recorded', round_shortfall: 'Own funds covered a company' } as Record<string, string>)[e.type] ?? e.type,
      detail: e.note ?? e.reference ?? '',
    })),
    ...users.map((u) => ({ id: `usr-${u.id}`, at: iso(u.createdAt), kind: 'signup', amountCents: 0, title: `${u.username} signed up`, detail: '' })),
  ];
  return items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 25);
}

async function countdowns(now: number) {
  const nowDate = new Date(now);
  const [campaigns, slots] = await Promise.all([
    prisma.campaign.findMany({
      where: { status: { not: 'completed' }, product: { fundingModel: 'round', reviewStatus: 'approved' } },
      select: { productId: true, status: true, startsAt: true, endsAt: true, payoutAt: true, poolCents: true, targetCapCents: true, pausedAt: true, product: { select: { name: true, plans: true, company: { select: { name: true } } } } },
    }),
    prisma.listedInvestment.findMany({
      where: { status: 'active', plan: 'high_risk', maturesAt: { gt: nowDate } },
      orderBy: { maturesAt: 'asc' },
      take: 8,
      select: { id: true, maturesAt: true, amountCents: true, slotHours: true, user: { select: { username: true } }, product: { select: { name: true } } },
    }),
  ]);
  const withStatus = campaigns.map((c) => ({ c, status: effectiveStatus(timesOf(c as never), now) }));
  const card = ({ c, status }: (typeof withStatus)[number], when: Date | null) => ({
    productId: c.productId, name: c.product.name, companyName: c.product.company.name, plan: c.product.plans[0] ?? 'low_risk', status,
    at: when ? iso(when) : null, poolCents: centsToNumber(c.poolCents), targetCapCents: centsToNumber(c.targetCapCents),
  });
  return {
    closing: withStatus.filter((x) => ['live', 'paused', 'fully_funded'].includes(x.status)).sort((a, b) => a.c.endsAt.getTime() - b.c.endsAt.getTime()).slice(0, 8).map((x) => card(x, x.c.endsAt)),
    opening: withStatus.filter((x) => x.status === 'scheduled').sort((a, b) => a.c.startsAt.getTime() - b.c.startsAt.getTime()).slice(0, 8).map((x) => card(x, x.c.startsAt)),
    payouts: withStatus.filter((x) => x.c.payoutAt && x.c.payoutAt.getTime() > now).sort((a, b) => a.c.payoutAt!.getTime() - b.c.payoutAt!.getTime()).slice(0, 8).map((x) => card(x, x.c.payoutAt)),
    slots: slots.map((s) => ({ investmentId: s.id, name: s.product.name, username: s.user.username, slotHours: s.slotHours, amountCents: centsToNumber(s.amountCents), at: iso(s.maturesAt) })),
    rounds: {
      comingSoon: withStatus.filter((x) => x.status === 'scheduled').length,
      live: withStatus.filter((x) => ['live', 'paused', 'fully_funded'].includes(x.status)).length,
      inProgress: withStatus.filter((x) => x.status === 'closed').length,
    },
  };
}

/** Prothom kaj (investor-er account khola): "all" filter etar theke shuru */
async function firstActivity() {
  const first = await prisma.user.findFirst({ where: { role: 'USER' }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } });
  return first?.createdAt.getTime() ?? null;
}

/** Filter-er shongkha: filter bodlale shudhu ei bhag-ta abar gona hoy */
export async function periodOf(range: Range, now: number) {
  const w = windowOf(range, now, await firstActivity());
  const [current, previous, series] = await Promise.all([
    windowFigures(w.from, w.to),
    w.previous ? flowTotals(w.previous.from, w.previous.to) : null,
    flowSeries(w),
  ]);
  const flow = (k: FlowKey) => current[k];
  const change = (k: FlowKey) => {
    if (!previous) return null;
    const before = Math.abs(previous[k].cents);
    const nowCents = Math.abs(flow(k).cents);
    return before === 0 ? (nowCents === 0 ? 0 : null) : Math.round(((nowCents - before) / before) * 1000) / 10;
  };
  return {
    range,
    window: { from: iso(new Date(w.from)), to: iso(new Date(w.to)), stepMs: w.step },
    period: {
      ...current,
      changes: { invested: change('invested'), deposits: change('deposits'), withdrawals: change('withdrawals'), payouts: change('payouts') },
    },
    series,
  };
}

/** Filter-e bodlay na emon shob: reserve, wallet, company, countdown, shotorkota, feed */
export async function snapshot(now: number) {
  const [
    nets, rules, exposure, ledgers, behind, check, owed, times, base,
    investorTotal, kyc, frozen, active, repeat, companies, finished, pendingDeposits, oldDeposits, waitingWithdrawals, latest, treasury,
  ] = await Promise.all([
    accountNets(),
    getRules(),
    roundExposureCents(),
    companyLedgers(),
    cachedCompaniesBehind(new Date(now)),
    lastLedgerCheck(),
    obligations(now),
    countdowns(now),
    dashboard(),
    prisma.user.count({ where: { role: 'USER', status: 'ACTIVE', accountStatus: { not: 'closed' } } }),
    prisma.user.groupBy({ by: ['kycStatus'], where: { role: 'USER' }, _count: { _all: true } }),
    prisma.user.count({ where: { role: 'USER', accountStatus: 'frozen' } }),
    prisma.$queryRaw<{ n: number }[]>`SELECT COUNT(DISTINCT "userId")::int AS n FROM listed_investments WHERE status IN ('active', 'calculating')`,
    prisma.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM (SELECT "userId" FROM listed_investments WHERE status <> 'cancelled' GROUP BY "userId" HAVING COUNT(*) >= 2) x`,
    prisma.listedCompany.groupBy({ by: ['status'], _count: { _all: true } }),
    prisma.campaign.count({ where: { status: 'completed', product: { fundingModel: 'round' } } }),
    prisma.walletTransaction.aggregate({ where: { type: 'deposit', status: 'pending' }, _sum: { amountCents: true }, _count: { _all: true } }),
    prisma.walletTransaction.count({ where: { type: 'deposit', status: 'pending', createdAt: { lt: new Date(now - HOUR) } } }),
    prisma.cryptoWithdrawal.groupBy({ by: ['state'], where: { state: { in: [...WAITING_WITHDRAWALS] } }, _sum: { amountCents: true }, _count: { _all: true } }),
    feed(),
    chainOn() ? prisma.treasuryWallet.findMany({ select: { network: true, usdtUnits: true } }) : Promise.resolve([]),
  ]);
  const net = (a: string) => nets.get(a) ?? 0n;
  const sumPrefix = (p: string) => [...nets].filter(([a]) => a.startsWith(p)).reduce((n, [, c]) => n + c, 0n);
  const reserve = net(RESERVE);
  const waiting = (s: (typeof WAITING_WITHDRAWALS)[number]) => waitingWithdrawals.find((x) => x.state === s);
  const shortSoon = ledgers
    .flatMap((c) => c.rounds.map((r) => ({ ...r, companyId: c.companyId, companyName: c.name })))
    .filter((r) => r.shortCents > 0 && r.payoutAt && Date.parse(r.payoutAt) > now && Date.parse(r.payoutAt) - now < 7 * DAY)
    .map((r) => ({ productId: r.productId, name: r.name, companyId: r.companyId, companyName: r.companyName, payoutAt: r.payoutAt, shortCents: r.shortCents }));
  const reserveState = reserve < exposure ? 'short' : reserve < BigInt(rules.reserveAlertBelowCents) ? 'low' : 'ok';
  // Wallet-e ashole koto (TRON + BEP-20), ar tar theke investor-der taka bad dile ja thake: ashol reserve.
  // Company-r sathe cash-e lenden (round release/ferot) chain-e jay na, tai ei tulona-y nei.
  const read = treasury.filter((w) => w.usdtUnits !== null);
  const walletsCents = read.length ? read.reduce((n, w) => n + unitsToCents(adapterFor(w.network), BigInt(w.usdtUnits!)), 0n) : null;
  const owedToInvestors = net('investor_available') + net('investor_pending') + sumPrefix('product_pool:') + sumPrefix('round:');
  const freeReserve = walletsCents === null ? null : walletsCents - owedToInvestors;
  // Boi-te reserve beshi, wallet-e kom: $1-er beshi farak hole shotorko
  const reserveBacked = freeReserve === null ? null : freeReserve + 100n >= reserve;

  return {
    totals: {
      investors: investorTotal,
      activeInvestors: active[0]?.n ?? 0,
      repeatInvestors: repeat[0]?.n ?? 0,
      frozenInvestors: frozen,
      kyc: Object.fromEntries(['not_started', 'pending', 'approved', 'rejected'].map((k) => [k, kyc.find((x) => x.kycStatus === k)?._count._all ?? 0])),
      companies: companies.reduce((n, c) => n + c._count._all, 0),
      activeCompanies: companies.find((c) => c.status === 'active')?._count._all ?? 0,
      suspendedCompanies: companies.find((c) => c.status === 'suspended')?._count._all ?? 0,
      rounds: { ...times.rounds, finished },
    },
    money: {
      reserveFundCents: centsToNumber(reserve),
      reserveAlertBelowCents: rules.reserveAlertBelowCents,
      roundExposureCents: centsToNumber(exposure),
      reserveState,
      walletsCents: walletsCents === null ? null : centsToNumber(walletsCents),
      owedToInvestorsCents: centsToNumber(owedToInvestors),
      freeReserveCents: freeReserve === null ? null : centsToNumber(freeReserve),
      reserveBacked,
      investorWalletsCents: centsToNumber(net('investor_available') + net('investor_pending')),
      investorAvailableCents: centsToNumber(net('investor_available')),
      investorPendingCents: centsToNumber(net('investor_pending')),
      runningInvestmentsCents: centsToNumber(sumPrefix('product_pool:') + sumPrefix('round:')),
      platformRevenueCents: centsToNumber(net(REVENUE)),
      expensesAllTimeCents: centsToNumber(net('expenses')),
      companiesOweCents: ledgers.reduce((n, c) => n + (c.balanceCents < 0 ? -c.balanceCents : 0), 0),
      adminOwesCompaniesCents: ledgers.reduce((n, c) => n + (c.balanceCents > 0 ? c.balanceCents : 0), 0),
      debtToReserveCents: ledgers.reduce((n, c) => n + c.debtCents, 0),
      ledger: check ? { balanced: check.balanced, differenceCents: check.differenceCents, checkedAt: check.checkedAt } : null,
    },
    cashIn: {
      pendingCents: centsToNumber(pendingDeposits._sum.amountCents ?? 0n),
      pendingCount: pendingDeposits._count._all,
      stuckOver1h: oldDeposits,
    },
    cashOut: {
      waitingReview: { count: waiting('awaiting_review')?._count._all ?? 0, cents: centsToNumber(-(waiting('awaiting_review')?._sum.amountCents ?? 0n) < 0n ? waiting('awaiting_review')?._sum.amountCents ?? 0n : 0n) },
      onHold: { count: waiting('on_hold')?._count._all ?? 0, cents: centsToNumber(waiting('on_hold')?._sum.amountCents ?? 0n) },
      approvedToSend: { count: waiting('approved')?._count._all ?? 0, cents: centsToNumber(waiting('approved')?._sum.amountCents ?? 0n) },
    },
    obligations: { windows: owed, reserveFundCents: centsToNumber(reserve), shortSoon },
    companies: ledgers.map((c) => ({
      companyId: c.companyId, name: c.name, raisedCents: c.raisedCents, paidCents: c.paidCents, receivedCents: c.receivedCents,
      debtCents: c.debtCents, balanceCents: c.balanceCents,
      liveRounds: c.rounds.filter((r) => r.status === 'live' || r.status === 'fully_funded' || r.status === 'paused').length,
      rounds: c.rounds.length,
    })),
    companiesBehind: behind,
    countdowns: { closing: times.closing, opening: times.opening, payouts: times.payouts, slots: times.slots },
    alerts: {
      waiting: base.waiting,
      attention: base.attention,
      reserveState,
      reserveBacked,
      ledgerBalanced: check ? check.balanced : null,
    },
    feed: latest,
  };
}

/** Overview-er cache: fixed TTL, key-te live version nai */
const OVERVIEW_TTL_SEC = 15;

/**
 * Duto bhag alada cache-e, 15 second fixed TTL. Key-te live-er event id rakha hoy na: busy shomoye protita investor
 * write-e id bodlay, tokhon cache kokhono kaje lagto na ar protibar puro hisab (onek query) pool bhore ditto.
 * Admin dashboard-e 15 second purono shongkha cholbe. Filter bodlale shudhu periodOf chole (snapshot cache theke).
 */
export async function overview(range: Range) {
  const now = (await clockNow()).getTime();
  const v = liveVersion();
  const [snap, per] = await Promise.all([
    cacheGetOrSet('admin:overview:now', OVERVIEW_TTL_SEC, () => snapshot(now)),
    cacheGetOrSet(`admin:overview:${range}`, OVERVIEW_TTL_SEC, () => periodOf(range, now)),
  ]);
  return { currency: CURRENCY, generatedAt: iso(new Date(now)), version: v, ...snap.data, ...per.data };
}

export const adminOverviewRouter = Router(); // /api/admin/overview
adminOverviewRouter.get('/', permit('dashboard.read'), async (req, res) => {
  const { range } = parse(z.object({ range: z.enum(RANGES).default('today') }), req.query);
  res.json(await overview(range));
});
/** Payout wallet (Reserve fund) ar deposit wallet: koto ache, ke dilo, ke nilo */
adminOverviewRouter.get('/wallets', permit('dashboard.read'), async (_req, res) => {
  const now = (await clockNow()).getTime();
  const { data } = await cacheGetOrSet(`admin:overview:wallets:${liveVersion()}`, 8, () => walletFlow(bdMidnight(now)));
  res.json({ currency: CURRENCY, generatedAt: iso(new Date(now)), ...data });
});
