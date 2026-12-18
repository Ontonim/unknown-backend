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
import { notify } from '../notifications/service';
import { notifyCompany } from '../notifications/company';
import { RUNNING } from './dto';
import { AVAILABLE, poolAccount, post, RESERVE, REVENUE } from './ledger';
import { assessWindow, type Window } from './readiness';
import { coverShortfall, isRoundInvestment, roundEntries, roundFigures } from './round';
import { bucketOf, closeIfEnded, lockCampaign, openInvestment, timesOf } from './service';
import { recordCommissions } from '../teams/commission';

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
  input: { loaded: LoadedProduct; figures: Figures; periods: Window['periods']; now: Date; actorId?: string },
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
  // Team commission (TEAM_COMMISSION_PLAN.md): je anlo ar leader, reserve theke; ekhane shudhu "due", job wallet-e dey
  await recordCommissions(tx, { id, userId, profitCents: f.profitCents });

  // History: "payout" (amount + profit) ar "transaction_fee", jog = payout (doc 07)
  const base = { userId, status: 'completed' as const, investmentId: id, reference: newReference('INV'), createdAt: now, completedAt: now };
  await tx.walletTransaction.create({ data: { ...base, type: 'payout', amountCents: amountCents + f.profitCents } });
  if (f.transactionFeeCents > 0n) {
    await tx.walletTransaction.create({ data: { ...base, type: 'transaction_fee', amountCents: -f.transactionFeeCents } });
  }

  // Platform ledger (admin docs 09)
  const pool = poolAccount(productId);
  const loss = f.profitCents < 0n ? -f.profitCents : 0n;
  await post(tx, { userId, investmentId: id, productId, at: now, actorId }, round ? roundEntries(investment, f, pool, AVAILABLE) : [
    { type: 'payout_amount', from: pool, to: AVAILABLE, amountCents: amountCents - loss },
    { type: 'payout_profit', from: RESERVE, to: AVAILABLE, amountCents: f.profitCents > 0n ? f.profitCents : 0n },
    { type: 'payout_loss', from: pool, to: RESERVE, amountCents: loss },
    { type: 'transaction_fee', from: AVAILABLE, to: REVENUE, amountCents: f.transactionFeeCents },
    ...(f.lowRiskFloorApplied
      ? [
          {
            type: 'low_risk_protection' as const,
            from: pool,
            to: AVAILABLE,
            amountCents: 0n,
            memoCents: amountCents - f.grossCents,
            note: 'Low risk floor: the loss the reserve fund did not receive',
          },
        ]
      : []),
  ]);

  if (periods.length) {
    await tx.salesRow.updateMany({
      where: { productId, lockedAt: null, period: { gte: new Date(periods[0]!.start), lt: new Date(periods.at(-1)!.end) } },
      data: { lockedAt: now },
    });
  }
  await tx.listedInvestmentEvent.create({ data: { investmentId: id, type: 'paid_out', at: now, actorId } });

  const renewed = investment.autoRenew ? await renew(tx, investment, f.payoutCents, latest.id, loaded, now) : null;
  const name = loaded.product.name;
  const link = { kind: 'investment' as const, id: renewed?.id ?? id };
  if (renewed) {
    await notify(tx, {
      userId,
      type: 'renewed',
      title: `${name.slice(0, 51)} renewed`,
      body: `${usd(f.payoutCents)} is working again for ${investment.lockDays === 1 ? '24 hours' : `${investment.lockDays} days`}.`,
      link,
    });
  } else if (round) {
    // Funding round (0016): koto pelo, lav na loss; high risk-e karon soho
    const high = investment.plan === 'high_risk';
    const why = high && investment.resultReason ? ` Why: ${investment.resultReason}` : '';
    await notify(tx, {
      userId,
      type: 'payout',
      title: high ? `Slot ended: ${usd(f.payoutCents)} paid` : `${name.slice(0, 35)} paid out ${usd(f.payoutCents)}`,
      body: `${resultLine(f)}${why}`,
      link,
    });
  } else {
    const low = investment.plan === 'low_risk';
    await notify(tx, {
      userId,
      type: low ? 'unlocked' : 'payout',
      title: low ? `${usd(amountCents)} unlocked` : `${name.slice(0, 35)} paid out ${usd(f.payoutCents)}`,
      body: resultLine(f),
      link,
    });
    if (investment.autoRenew) {
      await notify(tx, {
        userId,
        type: 'renew_skipped',
        title: 'Auto-renew did not happen',
        body: `${name.slice(0, 60)} is paused, closed or full, so your money is back in your wallet.`,
        link,
      });
    }
  }

  await completeCampaign(tx, campaignId, loaded, now);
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

/** Normal niyom: data puro thakle pay, na hole calculating */
export async function payIfReady(i: ListedInvestment, loaded: LoadedProduct, now: Date): Promise<PayOutcome> {
  // Funding round: sales data lage na, lock kora % diye
  if (isRoundInvestment(i)) {
    const paid = await prisma.$transaction((tx) => settleInvestment(tx, i.id, { loaded, figures: roundFigures(i), periods: [], now }), payoutTransaction);
    return paid ? 'paid' : 'skipped';
  }
  const { series } = loaded;
  const window = series ? windowOf({ ...loaded, series }, i) : null;
  if (!window || window.missing.length || window.flagged.length) {
    await markCalculating(i);
    return 'calculating';
  }
  const figures = figuresOf(i, window.startUnitValue, window.endUnitValue);
  const paid = await prisma.$transaction(
    (tx) => settleInvestment(tx, i.id, { loaded, figures, periods: window.periods, now }),
    payoutTransaction,
  );
  if (!paid) return 'skipped';
  return paid.renewedToId ? 'renewed' : 'paid';
}

export async function runPayoutTick(): Promise<PayoutTickResult> {
  const now = await clockNow();
  const result: PayoutTickResult = { paid: 0, renewed: 0, calculating: 0, failed: 0, completed: 0 };

  // 1) Shesh howa campaign
  const ended = await prisma.campaign.findMany({
    where: { raisedAtCloseCents: null, status: { not: 'completed' }, OR: [{ status: 'closed' }, { endsAt: { lte: now } }] },
    select: { id: true },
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
    for (const i of due) {
      try {
        const outcome = await payIfReady(i, await productOf(i.productId), now);
        if (outcome !== 'skipped') markInvestor(i.userId);
        if (outcome === 'calculating') result.calculating++;
        else if (outcome !== 'skipped') {
          result.paid++;
          if (outcome === 'renewed') result.renewed++;
        }
      } catch (err) {
        result.failed++;
        logger.error({ err, investmentId: i.id }, 'investment payout failed');
        await markCalculating(i).catch(() => undefined);
      }
    }
    if (due.length < BATCH) break;
    after = due.at(-1)!;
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

  if (result.paid || ended.length || result.completed) invalidateCatalog(); // pool ar status bodleche
  if (result.paid || result.failed || result.completed) logger.info(result, 'payout tick');
  return result;
}
