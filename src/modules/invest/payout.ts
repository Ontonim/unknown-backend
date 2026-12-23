/**
 * Payout engine (docs/backend-docs/07-portfolio.md, admin docs 07 ar 09).
 *
 * Protibar (`runPayoutTick`):
 *  1. Shesh howa campaign "closed", shei muhurter pool = raised.
 *  2. Timer shesh investment: data puro na hole `calculating`; puro hole payout (ek transaction).
 *     `active/calculating -> paid_out` claim ekbar-i jete dey, tai dui server ba dui bar chalaleo double payout hoy na.
 *     Server bondho thakle chalu howar por baki shob ekshathe pay hoy.
 *  3. Shob investment pay howa closed campaign "completed" (company-r track record).
 */
import { markInvestor } from '../../lib/live';
import type { ListedInvestment } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { logger } from '../../lib/logger';
import { clockNow } from '../../lib/clock';
import { audit } from '../../lib/audit';
import { centsToNumber } from '../../lib/cents';
import { grossCentsOf, payoutOf, type Plan } from '../../lib/payout';
import { estimateReturns, valueAt, type Series } from '../../lib/unitValue';
import { effectiveStatus, spaceLeftCents } from '../browse/campaign';
import { invalidateCatalog } from '../browse/catalog';
import { seriesInclude, seriesOf } from '../browse/series';
import { usd } from '../investor-wallet/chain';
import { adjustWallet, newReference, type Tx } from '../investor-wallet/core';
import { notifyMany, type NewNotification } from '../notifications/service';
import { notifyCompany } from '../notifications/company';
import { RUNNING } from './dto';
import { AVAILABLE, poolAccount, post, postMany, RESERVE, REVENUE } from './ledger';
import { assessWindow, type Window } from './readiness';
import { accountNet, coverShortfall, isRoundInvestment, roundAccount, roundEntries, roundFigures } from './round';
import { bucketOf, closeIfEnded, lockCampaign, openInvestment, timesOf } from './service';
import { recordCommissions, recordCommissionsMany } from '../teams/commission';
import { getTeamRules, type TeamRules } from '../../lib/settings';

const BATCH = 200;

/* ---------------------------------- data ----------------------------------- */

export async function loadProduct(productId: string, now: Date) {
  const product = await prisma.listedProduct.findUniqueOrThrow({ where: { id: productId }, include: seriesInclude });
  return { product, series: seriesOf(product, now.getTime()) };
}
export type LoadedProduct = Awaited<ReturnType<typeof loadProduct>>;

export function windowOf({ product, series }: LoadedProduct & { series: Series }, i: ListedInvestment, until = i.maturesAt): Window {
  return assessWindow({
    series,
    rows: product.salesRows,
    formulas: product.formulas,
    manual: new Set([...product.manual.map((m) => m.period.getTime()), ...product.overrides.map((o) => o.t.getTime())]),
    createdAt: i.createdAt.getTime(),
    maturesAt: until.getTime(),
  });
}

export type Figures = {
  startUnitValue: number;
  endUnitValue: number;
  grossCents: bigint;
  profitCents: bigint;
  transactionFeeCents: bigint;
  payoutCents: bigint;
  lowRiskFloorApplied: boolean;
};

/** Payout rule ek jaygay (lib/payout.ts); fee-r rate invest-er shomoyer */
export function figuresOf(i: ListedInvestment, startUnitValue: number, endUnitValue: number): Figures {
  const input = { amountCents: i.amountCents, startUnitValue, endUnitValue };
  const grossCents = grossCentsOf(i.amountCents, startUnitValue, endUnitValue);
  const result = payoutOf({ ...input, plan: i.plan as Plan, feePercent: i.feePercent });
  return {
    startUnitValue,
    endUnitValue,
    grossCents,
    ...result,
    lowRiskFloorApplied: i.plan === 'low_risk' && grossCents < i.amountCents,
  };
}

/* --------------------------------- notify ---------------------------------- */

const resultLine = (f: Figures) =>
  f.profitCents > 0n
    ? f.transactionFeeCents > 0n
      ? `Profit ${usd(f.profitCents)}, fee ${usd(f.transactionFeeCents)}.`
      : `Profit ${usd(f.profitCents)}. No fee.`
    : f.profitCents < 0n
      ? `Loss ${usd(-f.profitCents)}. No fee.`
      : 'No profit or loss. No fee.';

/** Pay howa investment-er ledger entry (round ba normal). Ekta ekta ar batch, dui jaygay ek-i */
function payoutEntries(investment: ListedInvestment, f: Figures, round: boolean) {
  const pool = poolAccount(investment.productId);
  if (round) return roundEntries(investment, f, pool, AVAILABLE);
  const loss = f.profitCents < 0n ? -f.profitCents : 0n;
  return [
    { type: 'payout_amount' as const, from: pool, to: AVAILABLE, amountCents: investment.amountCents - loss },
    { type: 'payout_profit' as const, from: RESERVE, to: AVAILABLE, amountCents: f.profitCents > 0n ? f.profitCents : 0n },
    { type: 'payout_loss' as const, from: pool, to: RESERVE, amountCents: loss },
    { type: 'transaction_fee' as const, from: AVAILABLE, to: REVENUE, amountCents: f.transactionFeeCents },
    ...(f.lowRiskFloorApplied
      ? [
          {
            type: 'low_risk_protection' as const,
            from: pool,
            to: AVAILABLE,
            amountCents: 0n,
            memoCents: investment.amountCents - f.grossCents,
            note: 'Low risk floor: the loss the reserve fund did not receive',
          },
        ]
      : []),
  ];
}

/** Investor-ke payout-er khobor (renew, round, normal). Ekta ekta ar batch, dui jaygay ek-i */
function paidNotes(investment: ListedInvestment, f: Figures, name: string, round: boolean, renewed: ListedInvestment | null): NewNotification[] {
  const { userId, amountCents } = investment;
  const link = { kind: 'investment' as const, id: renewed?.id ?? investment.id };
  if (renewed) {
    return [{
      userId,
      type: 'renewed',
      title: `${name.slice(0, 51)} renewed`,
      body: `${usd(f.payoutCents)} is working again for ${investment.lockDays === 1 ? '24 hours' : `${investment.lockDays} days`}.`,
      link,
    }];
  }
  if (round) {
    // Funding round (0016): koto pelo, lav na loss; high risk-e karon soho
    const high = investment.plan === 'high_risk';
    const why = high && investment.resultReason ? ` Why: ${investment.resultReason}` : '';
    return [{
      userId,
      type: 'payout',
      title: high ? `Slot ended: ${usd(f.payoutCents)} paid` : `${name.slice(0, 35)} paid out ${usd(f.payoutCents)}`,
      body: `${resultLine(f)}${why}`,
      link,
    }];
  }
  const low = investment.plan === 'low_risk';
  const notes: NewNotification[] = [{
    userId,
    type: low ? 'unlocked' : 'payout',
    title: low ? `${usd(amountCents)} unlocked` : `${name.slice(0, 35)} paid out ${usd(f.payoutCents)}`,
    body: resultLine(f),
    link,
  }];
  if (investment.autoRenew) {
    notes.push({
      userId,
      type: 'renew_skipped',
      title: 'Auto-renew did not happen',
      body: `${name.slice(0, 60)} is paused, closed or full, so your money is back in your wallet.`,
      link,
    });
  }
  return notes;
}

/* --------------------------------- settle ---------------------------------- */

/** Wallet-er "withdraw na kora profit": barte-komte pare, 0-r niche na (doc 02) */
export async function moveUnwithdrawnProfit(tx: Tx, userId: string, delta: bigint) {
  await tx.$executeRaw`UPDATE investor_wallets
    SET "unwithdrawnProfitCents" = GREATEST(0, "unwithdrawnProfitCents" + ${delta}::bigint), "updatedAt" = (now() AT TIME ZONE 'utc')
    WHERE "userId" = ${userId}`;
}

/**
 * Ek investment pay koro, `tx`-er bhitore. `null` = onno kew agei pay ba cancel koreche.
 * `periods` lock hoy: erpor shudhu correction diye bodlano jay.
 */
export async function settleInvestment(
  tx: Tx,
  id: string,
  input: {
    loaded: LoadedProduct;
    figures: Figures;
    periods: Window['periods'];
    now: Date;
    actorId?: string;
    /** Caller cache theke age porle tx-e query kom */
    teamRules?: TeamRules;
    /** false: caller batch-er sheshe campaign proti ekbar completeCampaign dake (payout tick) */
    completeCampaign?: boolean;
  },
): Promise<ListedInvestment | null> {
  const { loaded, figures: f, periods, now } = input;
  const actorId = input.actorId ?? null;

  // Round: claim-er age (investment tokhono running) ghatti thakle reserve theke
  const before = await tx.listedInvestment.findUnique({ where: { id } });
  const round = before !== null && isRoundInvestment(before);
  if (round && (before.status === 'active' || before.status === 'calculating')) {
    const campaign = await lockCampaign(tx, before.campaignId);
    const covered = await coverShortfall(tx, before, f, campaign, before.plan, now);
    if (covered > 0n) {
      // Company-r hisab-e dena (admin-ke dite hobe)
      await notifyCompany(tx, loaded.product.companyId, {
        type: 'debt_created',
        title: `${loaded.product.name}: the reserve fund paid ${usd(covered)}`,
        body: 'The money paid back was not enough, so the reserve fund paid investors. You owe this to the admin.',
        productId: loaded.product.id,
      });
    }
  }

  const claimed = await tx.listedInvestment.updateMany({
    where: { id, status: { in: [...RUNNING] } },
    data: {
      status: 'paid_out',
      startUnitValue: f.startUnitValue,
      endUnitValue: f.endUnitValue,
      profitCents: f.profitCents,
      transactionFeeCents: f.transactionFeeCents,
      payoutCents: f.payoutCents,
      paidOutAt: now,
    },
  });
  if (claimed.count !== 1) return null;
  // Claim-er por porle auto-renew-er shesh obostha
  const found = await tx.listedInvestment.findUniqueOrThrow({ where: { id } });
  // Round investment kokhono renew hoy na
  const investment = round ? { ...found, autoRenew: false } : found;
  const { userId, productId, campaignId, amountCents } = investment;

  // Lock order: shob campaign age (id onujayi), tarpor wallet
  const latest = await tx.campaign.findFirstOrThrow({ where: { productId }, orderBy: { round: 'desc' }, select: { id: true } });
  const lockIds = investment.autoRenew ? [...new Set([campaignId, latest.id])].sort() : [campaignId];
  for (const campaign of lockIds) await lockCampaign(tx, campaign);

  const old = await tx.campaign.findUniqueOrThrow({ where: { id: campaignId } });
  await closeIfEnded(tx, old, now);
  await tx.campaign.update({
    where: { id: campaignId },
    data: { poolCents: { decrement: amountCents < old.poolCents ? amountCents : old.poolCents } },
  });

  const moved = await adjustWallet(tx, userId, { availableCents: f.payoutCents, [bucketOf(investment.plan)]: -amountCents });
  if (!moved) throw new Error(`investment ${id}: invested balance is smaller than the investment`);
  await moveUnwithdrawnProfit(tx, userId, f.payoutCents - amountCents);
  // Team commission (TEAM_LEADER_COMMISSION_PLAN.md): reserve theke; ekhane shudhu "due", job wallet-e dey
  await recordCommissions(tx, { id, userId, profitCents: f.profitCents, teamId: investment.teamId, investedAt: investment.createdAt }, input.teamRules);

  // History: "payout" (amount + profit) ar "transaction_fee", jog = payout (doc 07)
  const base = { userId, status: 'completed' as const, investmentId: id, reference: newReference('INV'), createdAt: now, completedAt: now };
  await tx.walletTransaction.create({ data: { ...base, type: 'payout', amountCents: amountCents + f.profitCents } });
  if (f.transactionFeeCents > 0n) {
    await tx.walletTransaction.create({ data: { ...base, type: 'transaction_fee', amountCents: -f.transactionFeeCents } });
  }

  // Platform ledger (admin docs 09)
  await post(tx, { userId, investmentId: id, productId, at: now, actorId }, payoutEntries(investment, f, round));

  if (periods.length) {
    await tx.salesRow.updateMany({
      where: { productId, lockedAt: null, period: { gte: new Date(periods[0]!.start), lt: new Date(periods.at(-1)!.end) } },
      data: { lockedAt: now },
    });
  }
  await tx.listedInvestmentEvent.create({ data: { investmentId: id, type: 'paid_out', at: now, actorId } });

  const renewed = investment.autoRenew ? await renew(tx, investment, f.payoutCents, latest.id, loaded, now) : null;
  await notifyMany(tx, paidNotes(investment, f, loaded.product.name, round, renewed));

  if (input.completeCampaign !== false) await completeCampaign(tx, campaignId, loaded, now);
  return tx.listedInvestment.findUniqueOrThrow({ where: { id } });
}

/** Auto-renew: sesh round "live" ar puro payout-er jayga thakle notun investment, na hole `null` */
async function renew(
  tx: Tx,
  old: ListedInvestment,
  amountCents: bigint,
  campaignId: string,
  { series }: LoadedProduct,
  now: Date,
) {
  const campaign = await tx.campaign.findUniqueOrThrow({ where: { id: campaignId } });
  const times = timesOf(campaign);
  if (!series || amountCents <= 0n) return null;
  if (effectiveStatus(times, now.getTime()) !== 'live' || centsToNumber(amountCents) > spaceLeftCents(times)) return null;

  const next = await openInvestment(tx, {
    userId: old.userId,
    productId: old.productId,
    campaignId,
    plan: old.plan as Plan,
    lockDays: old.lockDays,
    amountCents,
    autoRenew: true,
    acceptedRiskAt: old.acceptedRiskAt,
    startUnitValue: valueAt(series, now.getTime()),
    now,
    renewedFromId: old.id,
  });
  await tx.listedInvestment.update({ where: { id: old.id }, data: { renewedToId: next.id } });
  await tx.listedInvestmentEvent.create({ data: { investmentId: old.id, type: 'renewed', at: now } });
  return next;
}

/* -------------------------------- campaign --------------------------------- */

const round2 = (v: number) => Math.round(v * 100) / 100;

/** Shesh howa campaign-er shob investment pay hole "completed" + track record (admin docs 03, 04) */
export async function completeCampaign(tx: Tx, campaignId: string, { product, series }: LoadedProduct, now: Date) {
  const campaign = await lockCampaign(tx, campaignId);
  if (campaign.status === 'completed') return false;
  if (campaign.status !== 'closed' && campaign.endsAt > now) return false;
  const running = await tx.listedInvestment.findFirst({ where: { campaignId, status: { in: [...RUNNING] } }, select: { id: true } });
  if (running) return false;
  const paid = await tx.listedInvestment.aggregate({
    where: { campaignId, status: 'paid_out' },
    _sum: { amountCents: true, payoutCents: true },
  });
  const amount = paid._sum.amountCents ?? 0n;
  if (amount === 0n) return false;

  // Khular somoy "expected" ki chhilo: sudhu tokhonkar data diye
  const openedAt = campaign.startsAt.getTime();
  const before = series ? { ...series, periods: series.periods.filter((p) => p.end <= openedAt) } : null;
  const plan: Plan = product.plans.includes('high_risk') ? 'high_risk' : 'low_risk';
  const estimate = estimateReturns({
    series: before,
    plan,
    lockDays: plan === 'high_risk' ? 1 : 7,
    amountCents: 100_000n,
    forecast:
      product.forecastMinPercent === null || product.forecastMaxPercent === null
        ? null
        : { minPercent: product.forecastMinPercent, maxPercent: product.forecastMaxPercent },
    now: openedAt,
  });

  await tx.campaign.update({
    where: { id: campaignId },
    data: {
      status: 'completed',
      closedAt: campaign.closedAt ?? (campaign.endsAt <= now ? campaign.endsAt : now),
      raisedAtCloseCents: campaign.raisedAtCloseCents ?? amount,
      actualPercent: round2((Number((paid._sum.payoutCents ?? 0n) - amount) / Number(amount)) * 100),
      estimatedPercentAtOpen:
        campaign.estimatedPercentAtOpen ??
        (product.fundingModel === 'round'
          ? product.fixedReturnPercent
          : estimate
            ? round2(Number(estimate.expectedCents - 100_000n) / 1000)
            : null),
    },
  });
  await audit(tx, { action: 'campaign.completed', entity: 'Campaign', entityId: campaignId });
  return true;
}

/* ---------------------------------- tick ----------------------------------- */

export type PayoutTickResult = { paid: number; renewed: number; calculating: number; failed: number; completed: number };

/** Data ashar opekkha: "calculating" ar timeline-e ekbar */
async function markCalculating(i: ListedInvestment) {
  if (i.status !== 'active') return;
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.listedInvestment.updateMany({ where: { id: i.id, status: 'active' }, data: { status: 'calculating' } });
    if (claimed.count !== 1) return;
    await tx.listedInvestmentEvent.create({ data: { investmentId: i.id, type: 'calculating', at: i.maturesAt } });
  });
}

export const payoutTransaction = { maxWait: 10_000, timeout: 20_000 };

export type PayOutcome = 'paid' | 'renewed' | 'calculating' | 'skipped';

type TickOptions = Pick<Parameters<typeof settleInvestment>[2], 'teamRules' | 'completeCampaign'>;

export type Ready = { i: ListedInvestment; figures: Figures; periods: Window['periods'] };

/** Pay-er joggo kina: round hole lock kora %, na hole data puro thakle unit value. `null` = data-r opekkha */
export function readyOf(i: ListedInvestment, loaded: LoadedProduct): Ready | null {
  // Funding round: sales data lage na, lock kora % diye
  if (isRoundInvestment(i)) return { i, figures: roundFigures(i), periods: [] };
  const { series } = loaded;
  const window = series ? windowOf({ ...loaded, series }, i) : null;
  if (!window || window.missing.length || window.flagged.length) return null;
  return { i, figures: figuresOf(i, window.startUnitValue, window.endUnitValue), periods: window.periods };
}

/** Normal niyom: data puro thakle pay, na hole calculating */
export async function payIfReady(i: ListedInvestment, loaded: LoadedProduct, now: Date, tick: TickOptions = {}): Promise<PayOutcome> {
  const ready = readyOf(i, loaded);
  if (!ready) {
    await markCalculating(i);
    return 'calculating';
  }
  const paid = await prisma.$transaction(
    (tx) => settleInvestment(tx, i.id, { loaded, figures: ready.figures, periods: ready.periods, now, ...tick }),
    payoutTransaction,
  );
  if (!paid) return 'skipped';
  return paid.renewedToId ? 'renewed' : 'paid';
}

/** Onek investment ekshathe "calculating" (ek transaction, 2 query) */
async function markCalculatingMany(list: ListedInvestment[]) {
  const ids = list.filter((i) => i.status === 'active').map((i) => i.id);
  if (!ids.length) return;
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.listedInvestment.updateManyAndReturn({ where: { id: { in: ids }, status: 'active' }, data: { status: 'calculating' }, select: { id: true, maturesAt: true } });
    if (claimed.length) await tx.listedInvestmentEvent.createMany({ data: claimed.map((c) => ({ investmentId: c.id, type: 'calculating' as const, at: c.maturesAt })), skipDuplicates: true });
  });
}

/* ------------------------------ batch settle ------------------------------- */

/** Batch-e mele na emon kichu (wallet-e kom, majhe auto-renew chalu): rollback, ei campaign ager moto ekta ekta */
class Unbatchable extends Error {}

/** Ek transaction-e ek campaign-er koyta investment (campaign lock eto tuku shomoy) */
const SETTLE_BATCH = 50;

const centsList = (xs: bigint[]) => xs.map(String);

/**
 * Ek campaign-er ready investment EK transaction-e, campaign lock ekbar (S4 H1). Niyom settleInvestment-er hubohu:
 *  - round-er ghatti (coverShortfall) ar "withdraw na kora profit"-er 0-te atkano memory-te, due-r kromei hisab
 *  - pool, wallet, history, ledger, event, notification, commission: bulk query
 * Investment proti ~25 RTT theke batch proti ~20 RTT. Non-round auto-renew ekhane ase na (renew ekta ekta).
 * Ferot dey pay howa investment (taja row).
 */
async function settleBatch(tx: Tx, campaignId: string, items: Ready[], loaded: LoadedProduct, now: Date, teamRules: TeamRules): Promise<ListedInvestment[]> {
  const campaign = await lockCampaign(tx, campaignId);
  const round = items.some((x) => isRoundInvestment(x.i));
  // Claim-er AGE (shob tokhono running), coverShortfall-er moto
  const runningAtStart = round
    ? (await tx.listedInvestment.aggregate({ where: { campaignId, status: { in: [...RUNNING] } }, _sum: { amountCents: true } }))._sum.amountCents ?? 0n
    : 0n;
  const roundNetAtStart = round ? await accountNet(tx, roundAccount(campaignId)) : 0n;

  const ids = items.map((x) => x.i.id);
  const fig = items.map((x) => x.figures);
  const claimedRows = await tx.$queryRaw<{ id: string }[]>`
    UPDATE listed_investments i
    SET status = 'paid_out', "startUnitValue" = d.s, "endUnitValue" = d.e, "profitCents" = d.p,
        "transactionFeeCents" = d.f, "payoutCents" = d.o, "paidOutAt" = ${now.toISOString()}::timestamp
    FROM unnest(
      ${ids}::text[], ${fig.map((f) => f.startUnitValue)}::float8[], ${fig.map((f) => f.endUnitValue)}::float8[],
      ${centsList(fig.map((f) => f.profitCents))}::text[]::bigint[], ${centsList(fig.map((f) => f.transactionFeeCents))}::text[]::bigint[],
      ${centsList(fig.map((f) => f.payoutCents))}::text[]::bigint[]
    ) AS d(id, s, e, p, f, o)
    WHERE i.id = d.id AND i."campaignId" = ${campaignId} AND i.status IN ('active', 'calculating')
    RETURNING i.id`;
  if (!claimedRows.length) return [];
  const claimed = new Set(claimedRows.map((r) => r.id));
  // Claim-er por porle auto-renew-er shesh obostha
  const fresh = new Map((await tx.listedInvestment.findMany({ where: { id: { in: [...claimed] } } })).map((r) => [r.id, r]));
  const done = items.filter((x) => claimed.has(x.i.id)).map((x) => ({ f: x.figures, periods: x.periods, inv: fresh.get(x.i.id)! }));
  if (done.some((d) => !isRoundInvestment(d.inv) && d.inv.autoRenew)) throw new Unbatchable('auto-renew turned on');

  // Round-er ghatti: protita investment-er age round-e koto ache, ager moto ekta ekta (memory-te)
  let running = runningAtStart;
  let roundNet = roundNetAtStart;
  let shortfall = 0n;
  const entries: Parameters<typeof postMany>[1] = [];
  for (const { inv, f } of done) {
    if (isRoundInvestment(inv)) {
      const need = inv.plan === 'low_risk'
        ? f.payoutCents - (running + roundNet)
        : f.profitCents > 0n ? f.profitCents - (roundNet > 0n ? roundNet : 0n) : 0n;
      if (need > 0n) {
        shortfall += need;
        roundNet += need;
        entries.push({
          about: { investmentId: inv.id, productId: inv.productId, at: now },
          entries: [{ type: 'round_shortfall', from: RESERVE, to: roundAccount(campaignId), amountCents: need, note: 'The company had not paid enough back; the reserve fund paid it.' }],
        });
      }
      // Ei payout round theke lav ney, loss round-e dey (roundEntries)
      roundNet += (f.profitCents < 0n ? -f.profitCents : 0n) - (f.profitCents > 0n ? f.profitCents : 0n);
    }
    running -= inv.amountCents;
    entries.push({ about: { userId: inv.userId, investmentId: inv.id, productId: inv.productId, at: now, actorId: null }, entries: payoutEntries(inv, f, isRoundInvestment(inv)) });
  }

  // Campaign: shesh hole close (pool-er ager man raised), pool ekbar komano (ekta ekta komanor shoman), ghatti jog
  await closeIfEnded(tx, campaign, now);
  const total = done.reduce((n, d) => n + d.inv.amountCents, 0n);
  await tx.campaign.update({
    where: { id: campaignId },
    data: { poolCents: { decrement: total < campaign.poolCents ? total : campaign.poolCents }, ...(shortfall > 0n ? { reserveCents: { increment: shortfall } } : {}) },
  });

  // Wallet: user proti jog, lock userId-er krome; kono user-er invested balance kom hole puro batch rollback
  const byUser = new Map<string, { pay: bigint; low: bigint; high: bigint; deltas: bigint[] }>();
  for (const { inv, f } of done) {
    const w = byUser.get(inv.userId) ?? { pay: 0n, low: 0n, high: 0n, deltas: [] };
    w.pay += f.payoutCents;
    if (bucketOf(inv.plan) === 'lockedLowRiskCents') w.low += inv.amountCents;
    else w.high += inv.amountCents;
    w.deltas.push(f.payoutCents - inv.amountCents);
    byUser.set(inv.userId, w);
  }
  const users = [...byUser.keys()].sort();
  const sums = users.map((u) => byUser.get(u)!);
  for (const u of users) markInvestor(u);
  await tx.$queryRaw`SELECT "userId" FROM investor_wallets WHERE "userId" = ANY(${users}::text[]) ORDER BY "userId" FOR UPDATE`;
  const moved = await tx.$queryRaw<{ userId: string; unwithdrawnProfitCents: bigint }[]>`
    UPDATE investor_wallets w
    SET "availableCents" = w."availableCents" + d.pay, "lockedLowRiskCents" = w."lockedLowRiskCents" - d.low,
        "inHighRiskCents" = w."inHighRiskCents" - d.high, "updatedAt" = (now() AT TIME ZONE 'utc')
    FROM unnest(${users}::text[], ${centsList(sums.map((s) => s.pay))}::text[]::bigint[], ${centsList(sums.map((s) => s.low))}::text[]::bigint[], ${centsList(sums.map((s) => s.high))}::text[]::bigint[]) AS d("userId", pay, low, high)
    WHERE w."userId" = d."userId" AND w."lockedLowRiskCents" >= d.low AND w."inHighRiskCents" >= d.high
    RETURNING w."userId", w."unwithdrawnProfitCents"`;
  if (moved.length !== users.length) throw new Unbatchable('invested balance is smaller than the investment');
  // "Withdraw na kora profit": protita payout-e GREATEST(0, x + delta), due-r krome (moveUnwithdrawnProfit-er moto)
  const profit = moved.map((m) => byUser.get(m.userId)!.deltas.reduce((x, d) => (x + d > 0n ? x + d : 0n), m.unwithdrawnProfitCents));
  await tx.$executeRaw`UPDATE investor_wallets w SET "unwithdrawnProfitCents" = d.v
    FROM unnest(${moved.map((m) => m.userId)}::text[], ${centsList(profit)}::text[]::bigint[]) AS d("userId", v)
    WHERE w."userId" = d."userId"`;

  // Team commission (shudhu "due"), history, ledger, sales lock, event, notification: protita ek query
  await recordCommissionsMany(tx, done.map(({ inv, f }) => ({ id: inv.id, userId: inv.userId, profitCents: f.profitCents, teamId: inv.teamId, investedAt: inv.createdAt })), teamRules);
  await tx.walletTransaction.createMany({
    data: done.flatMap(({ inv, f }) => {
      const base = { userId: inv.userId, status: 'completed' as const, investmentId: inv.id, reference: newReference('INV'), createdAt: now, completedAt: now };
      return [
        { ...base, type: 'payout' as const, amountCents: inv.amountCents + f.profitCents },
        ...(f.transactionFeeCents > 0n ? [{ ...base, type: 'transaction_fee' as const, amountCents: -f.transactionFeeCents }] : []),
      ];
    }),
  });
  await postMany(tx, entries);
  const ranges = new Map<string, { gte: Date; lt: Date }>();
  for (const { periods } of done) {
    if (periods.length) ranges.set(`${periods[0]!.start}:${periods.at(-1)!.end}`, { gte: new Date(periods[0]!.start), lt: new Date(periods.at(-1)!.end) });
  }
  if (ranges.size) {
    await tx.salesRow.updateMany({ where: { productId: campaign.productId, lockedAt: null, OR: [...ranges.values()].map((period) => ({ period })) }, data: { lockedAt: now } });
  }
  await tx.listedInvestmentEvent.createMany({ data: done.map(({ inv }) => ({ investmentId: inv.id, type: 'paid_out' as const, at: now, actorId: null })) });
  await notifyMany(tx, done.flatMap(({ inv, f }) => paidNotes(inv, f, loaded.product.name, isRoundInvestment(inv), null)));
  if (shortfall > 0n) {
    // Company-r hisab-e dena (admin-ke dite hobe): batch-e ekta khobor, mot taka
    await notifyCompany(tx, loaded.product.companyId, {
      type: 'debt_created',
      title: `${loaded.product.name}: the reserve fund paid ${usd(shortfall)}`,
      body: 'The money paid back was not enough, so the reserve fund paid investors. You owe this to the admin.',
      productId: loaded.product.id,
    });
  }
  return done.map((d) => d.inv);
}

export async function runPayoutTick(): Promise<PayoutTickResult> {
  const now = await clockNow();
  const result: PayoutTickResult = { paid: 0, renewed: 0, calculating: 0, failed: 0, completed: 0 };

  // 1) Shesh howa campaign
  const ended = await prisma.campaign.findMany({
    where: { raisedAtCloseCents: null, status: { not: 'completed' }, OR: [{ status: 'closed' }, { endsAt: { lte: now } }] },
    select: { id: true, productId: true },
    take: BATCH,
  });
  for (const { id } of ended) {
    await prisma.$transaction(async (tx) => closeIfEnded(tx, await lockCampaign(tx, id), now));
  }

  // 2) Timer shesh investment, purono age. Cursor diye egoy, tai atke thaka gulo porer gulo-ke atkay na
  const products = new Map<string, LoadedProduct>();
  const productOf = async (id: string) => {
    let loaded = products.get(id);
    if (!loaded) products.set(id, (loaded = await loadProduct(id, now)));
    return loaded;
  };
  // Team rule ekbar (cache), ar campaign complete batch-er sheshe ekbar: investment proti tx-e 4-5 query kom
  const tick: TickOptions = { teamRules: await getTeamRules(), completeCampaign: false };
  const paidCampaigns = new Map<string, string>(); // campaignId -> productId
  let after: { maturesAt: Date; id: string } | null = null;
  for (;;) {
    const due: ListedInvestment[] = await prisma.listedInvestment.findMany({
      where: {
        status: { in: [...RUNNING] },
        maturesAt: { lte: now },
        ...(after ? { OR: [{ maturesAt: { gt: after.maturesAt } }, { maturesAt: after.maturesAt, id: { gt: after.id } }] } : {}),
      },
      orderBy: [{ maturesAt: 'asc' }, { id: 'asc' }],
      take: BATCH,
    });
    // Bhag: data-r opekkha (ekshathe calculating), campaign dhore batch, ar auto-renew (ekta ekta). O(N).
    const waiting: ListedInvestment[] = [];
    const groups = new Map<string, Ready[]>();
    const oneByOne: ListedInvestment[] = [];
    for (const i of due) {
      try {
        const ready = readyOf(i, await productOf(i.productId));
        if (!ready) waiting.push(i);
        else if (!isRoundInvestment(i) && i.autoRenew) oneByOne.push(i);
        else {
          const list = groups.get(i.campaignId);
          if (list) list.push(ready);
          else groups.set(i.campaignId, [ready]);
        }
      } catch (err) {
        result.failed++;
        logger.error({ err, investmentId: i.id }, 'investment payout failed');
        await markCalculating(i).catch((e: unknown) => logger.error({ err: e, investmentId: i.id }, 'mark calculating failed'));
      }
    }
    if (waiting.length) {
      await markCalculatingMany(waiting);
      result.calculating += waiting.length;
      for (const i of waiting) markInvestor(i.userId);
    }
    for (const [campaignId, list] of groups) {
      const loaded = await productOf(list[0]!.i.productId);
      for (let k = 0; k < list.length; k += SETTLE_BATCH) {
        const chunk = list.slice(k, k + SETTLE_BATCH);
        try {
          const paid = await prisma.$transaction((tx) => settleBatch(tx, campaignId, chunk, loaded, now, tick.teamRules!), payoutTransaction);
          result.paid += paid.length;
          if (paid.length) paidCampaigns.set(campaignId, loaded.product.id);
        } catch (err) {
          // Rollback hoyeche: ei chunk ager moto ekta ekta (protita-r nijer error, nijer calculating)
          logger.warn({ err: err instanceof Error ? err.message : 'failed', campaignId, investments: chunk.length }, 'batch payout fell back to one by one');
          oneByOne.push(...chunk.map((x) => x.i));
        }
      }
    }
    for (const i of oneByOne) {
      try {
        const outcome = await payIfReady(i, await productOf(i.productId), now, tick);
        if (outcome === 'paid' || outcome === 'renewed') paidCampaigns.set(i.campaignId, i.productId);
        if (outcome !== 'skipped') markInvestor(i.userId);
        if (outcome === 'calculating') result.calculating++;
        else if (outcome !== 'skipped') {
          result.paid++;
          if (outcome === 'renewed') result.renewed++;
        }
      } catch (err) {
        result.failed++;
        logger.error({ err, investmentId: i.id }, 'investment payout failed');
        await markCalculating(i).catch((e: unknown) => logger.error({ err: e, investmentId: i.id }, 'mark calculating failed'));
      }
    }
    if (due.length < BATCH) break;
    after = due.at(-1)!;
  }

  // 2b) Ei tick-e pay howa campaign: shesh hole "completed", campaign proti ekbar (ager moto investment proti na)
  for (const [campaignId, productId] of paidCampaigns) {
    const loaded = await productOf(productId);
    if (await prisma.$transaction((tx) => completeCampaign(tx, campaignId, loaded, now), payoutTransaction)) result.completed++;
  }

  // 3) Cancel-er por faka hoye jaoa closed campaign-o complete
  const finished = await prisma.campaign.findMany({
    where: {
      status: 'closed',
      investments: { some: { status: 'paid_out' }, none: { status: { in: [...RUNNING] } } },
    },
    select: { id: true, productId: true },
    take: BATCH,
  });
  for (const c of finished) {
    const loaded = await productOf(c.productId);
    if (await prisma.$transaction((tx) => completeCampaign(tx, c.id, loaded, now), payoutTransaction)) result.completed++;
  }

  if (result.paid || ended.length || result.completed) {
    // Pool ar status bodleche: shudhu chhoya product gulo abar load
    invalidateCatalog([...new Set([...ended.map((c) => c.productId), ...products.keys(), ...finished.map((c) => c.productId)])]);
  }
  if (result.paid || result.failed || result.completed) logger.info(result, 'payout tick');
  return result;
}
