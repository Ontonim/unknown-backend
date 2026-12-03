/**
 * Invest, cancel, auto-renew (docs/backend-docs/06-invest.md).
 *
 * Taka-r niyom: wallet, investment, campaign pool, history ar ledger EK-I transaction-e.
 * Deadlock na hote lock-er order shob jaygay ek: investment row -> campaign row -> wallet row.
 */
import type { Campaign, ListedInvestment, Prisma } from '@prisma/client';
import { z } from 'zod';
import { AppError } from '../../middleware/errors';
import { centsToNumber } from '../../lib/cents';
import { type Plan } from '../../lib/payout';
import { feesAt, getEmergency, getRules } from '../../lib/settings';
import { acting, actingFor } from '../../lib/actAs';
import { DAY_MS, valueAt } from '../../lib/unitValue';
import { effectiveStatus, spaceLeftCents, type CampaignTimes } from '../browse/campaign';
import { usd } from '../investor-wallet/chain';
import { accountFrozen, adjustWallet, newReference, type Tx } from '../investor-wallet/core';
import { ApiError, notFoundError, validationError } from '../vestora/core/errors';
import { RUNNING, type ProductView } from './dto';
import { AVAILABLE, poolAccount, post } from './ledger';

export const LOCK_DAYS: Record<Plan, number[]> = { high_risk: [1], low_risk: [7, 15] };
/** Plan onujayi wallet-er kon ongshe taka thake */
export const bucketOf = (plan: string) => (plan === 'low_risk' ? 'lockedLowRiskCents' : 'inHighRiskCents');

export const kycRequired = () => new ApiError(403, 'kyc_required', 'Complete your identity check to invest.');
export const campaignClosed = () => new ApiError(409, 'campaign_closed', 'This product is not open for investment.');
const campaignPaused = () => new ApiError(409, 'campaign_paused', 'This product is paused. Your money is still in your wallet.');
const cancelWindowPassed = () => new ApiError(409, 'cancel_window_passed', 'This investment can no longer be cancelled.');
export const investmentNotFound = () => notFoundError('We could not find that investment.');
export const productNotFound = () => notFoundError('We could not find that product.');

/* ---------------------------------- input ---------------------------------- */

const LOCK = 'Choose how long to invest for.';
const AMOUNT = 'Enter an amount.';
export const planField = z.enum(['high_risk', 'low_risk'], { error: 'Choose High risk or Low risk.' });
export const lockDaysField = z.number({ error: LOCK }).int(LOCK);
export const amountField = z.number({ error: AMOUNT }).int(AMOUNT).positive(AMOUNT).max(1_000_000_000_000, 'That amount is too large.');

export function assertLockDays(plan: Plan, lockDays: number) {
  if (!LOCK_DAYS[plan].includes(lockDays)) {
    throw validationError({ lockDays: plan === 'high_risk' ? 'High risk runs for 24 hours.' : 'Choose 7 or 15 days.' });
  }
}

/* --------------------------------- campaign -------------------------------- */

export const timesOf = (c: Campaign): CampaignTimes => ({
  status: c.status,
  startsAt: c.startsAt.getTime(),
  endsAt: c.endsAt.getTime(),
  poolCents: centsToNumber(c.poolCents),
  targetCapCents: centsToNumber(c.targetCapCents),
});

/** Row lock kore taja obostha: ek shathe onek invest-eo pool over-fill hoy na */
export async function lockCampaign(tx: Tx, id: string): Promise<Campaign> {
  await tx.$queryRaw`SELECT id FROM campaigns WHERE id = ${id} FOR UPDATE`;
  return tx.campaign.findUniqueOrThrow({ where: { id } });
}

/** Campaign shesh hole shei muhurter pool-i "raised" (porer payout pool komay). Lock kora row-te call koro */
export async function closeIfEnded(tx: Tx, c: Campaign, now: Date) {
  if (c.status === 'completed' || c.raisedAtCloseCents !== null) return;
  if (c.status !== 'closed' && c.endsAt > now) return;
  await tx.campaign.update({
    where: { id: c.id },
    data: { status: 'closed', closedAt: c.closedAt ?? (c.endsAt <= now ? c.endsAt : now), raisedAtCloseCents: c.poolCents },
  });
}

/* ---------------------------------- shuru ---------------------------------- */

export type NewInvestment = {
  userId: string;
  productId: string;
  campaignId: string;
  plan: Plan;
  lockDays: number;
  amountCents: bigint;
  autoRenew: boolean;
  acceptedRiskAt: Date;
  startUnitValue: number;
  now: Date;
  renewedFromId?: string;
};

/**
 * Available theke taka niye product-er pool-e. Caller age campaign lock kore status ar jayga check korbe.
 * Notun invest (44) ar auto-renew duto-i ei function.
 */
export async function openInvestment(tx: Tx, n: NewInvestment): Promise<ListedInvestment> {
  // Ek-i UPDATE-e Available kome, plan-er ongsho bare; Available kom hole kichui bodlay na
  const moved = await adjustWallet(tx, n.userId, { availableCents: -n.amountCents, [bucketOf(n.plan)]: n.amountCents });
  if (!moved) throw new AppError(422, 'insufficient_funds', "You don't have enough Available in your wallet for this amount.");

  const earlier = await tx.listedInvestment.findFirst({
    where: { userId: n.userId, campaignId: n.campaignId, status: { not: 'cancelled' } },
    select: { id: true },
  });
  const { now, ...data } = n;
  const { transactionFeePercent } = await feesAt(now, tx);
  const { cancelWindowMinutes } = await getRules(tx);
  const investment = await tx.listedInvestment.create({
    data: {
      ...data,
      feePercent: transactionFeePercent,
      createdAt: now,
      maturesAt: new Date(now.getTime() + n.lockDays * DAY_MS),
      cancellableUntil: new Date(now.getTime() + cancelWindowMinutes * 60_000),
    },
  });
  await tx.listedInvestmentEvent.createMany({
    data: (['invested', 'started'] as const).map((type) => ({ investmentId: investment.id, type, at: now, actorId: acting()?.staffId })),
  });
  await tx.campaign.update({
    where: { id: n.campaignId },
    data: { poolCents: { increment: n.amountCents }, ...(earlier ? {} : { investorCount: { increment: 1 } }) },
  });
  await tx.walletTransaction.create({
    data: {
      userId: n.userId,
      type: 'invest',
      status: 'completed',
      amountCents: -n.amountCents,
      reference: newReference('INV'),
      investmentId: investment.id,
      createdAt: now,
      completedAt: now,
    },
  });
  await post(tx, { userId: n.userId, investmentId: investment.id, productId: n.productId, at: now }, [
    { type: 'invest', from: AVAILABLE, to: poolAccount(n.productId), amountCents: n.amountCents },
  ]);
  return investment;
}

export type InvestRequest = {
  productSlug: string;
  plan: Plan;
  lockDays: number;
  amountCents: number;
  autoRenew: boolean;
};

/** 44: shob check transaction-er bhitore. `view` transaction-er age load kora (pool connection atke na jay) */
export async function invest(tx: Tx, userId: string, input: InvestRequest, view: ProductView | undefined, now: Date) {
  const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { kycStatus: true, accountStatus: true } });
  if (user.kycStatus !== 'approved') throw kycRequired();
  if (user.accountStatus === 'frozen' && !actingFor(userId)) throw accountFrozen();
  const emergency = await getEmergency(tx);
  if (emergency.pauseInvestments) throw new ApiError(409, 'campaign_paused', emergency.platformNotice ?? 'Investing is paused for now. Your money is still in your wallet.');

  const product = await tx.listedProduct.findFirst({
    where: { slug: input.productSlug, publishedAt: { lte: new Date() } },
    include: { campaigns: { orderBy: { round: 'desc' }, take: 1, select: { id: true } } },
  });
  const latest = product?.campaigns[0];
  if (!product || !latest || !view) throw productNotFound();

  const campaign = await lockCampaign(tx, latest.id);
  const times = timesOf(campaign);
  const status = effectiveStatus(times, now.getTime());
  if (status === 'paused') throw campaignPaused();
  if ((status !== 'live' && status !== 'fully_funded') || !view.series) throw campaignClosed();
  if (!product.plans.includes(input.plan)) throw validationError({ plan: 'This product does not offer that plan.' });

  const amountCents = BigInt(input.amountCents);
  if (amountCents < product.minInvestmentCents) {
    throw new ApiError(422, 'below_minimum', `The smallest investment is ${usd(product.minInvestmentCents)}`);
  }
  if (amountCents > product.maxInvestmentCents) {
    throw new ApiError(422, 'above_maximum', `The most you can invest in this product is ${usd(product.maxInvestmentCents)}`);
  }
  const space = spaceLeftCents(times);
  if (input.amountCents > space) {
    throw new AppError(409, 'not_enough_space', `Only ${usd(BigInt(space))} of space is left.`, { spaceLeftCents: space });
  }

  return openInvestment(tx, {
    userId,
    productId: product.id,
    campaignId: campaign.id,
    plan: input.plan,
    lockDays: input.lockDays,
    amountCents,
    autoRenew: input.autoRenew,
    acceptedRiskAt: now,
    startUnitValue: valueAt(view.series, now.getTime()),
    now,
  });
}

/* ---------------------------------- cancel --------------------------------- */

/**
 * 45 (investor: nijer, 15 minute) ar A101 (admin: je kono "active"). Puro taka Available-e, fee nai.
 * Investor dubar cancel korle ek-i cancelled investment ferot.
 */
export async function cancelInvestment(
  tx: Tx,
  id: string,
  by: { investorId: string } | { adminId: string },
  now: Date,
): Promise<ListedInvestment> {
  const adminId = 'adminId' in by ? by.adminId : null;
  const refuse = () => (adminId ? new ApiError(409, 'not_active', 'Only an active investment can be cancelled.') : cancelWindowPassed());
  const where: Prisma.ListedInvestmentWhereInput = 'investorId' in by ? { id, userId: by.investorId } : { id };
  const found = await tx.listedInvestment.findFirst({ where });
  if (!found) throw investmentNotFound();
  if (found.status === 'cancelled' && !adminId) return found;

  const claimed = await tx.listedInvestment.updateMany({
    where: { id, status: 'active', maturesAt: { gt: now }, ...(adminId ? {} : { cancellableUntil: { gte: now } }) },
    data: { status: 'cancelled', cancelledAt: now },
  });
  const investment = await tx.listedInvestment.findUniqueOrThrow({ where: { id } });
  if (claimed.count !== 1) {
    // Parallel cancel: onno request age korese
    if (investment.status === 'cancelled' && !adminId) return investment;
    throw refuse();
  }

  const { userId, productId, campaignId, amountCents } = investment;
  const campaign = await lockCampaign(tx, campaignId);
  const back = await adjustWallet(tx, userId, { availableCents: amountCents, [bucketOf(investment.plan)]: -amountCents });
  if (!back) throw new Error(`investment ${id}: invested balance is smaller than the investment`);

  const others = await tx.listedInvestment.findFirst({ where: { userId, campaignId, status: { not: 'cancelled' } }, select: { id: true } });
  await tx.campaign.update({
    where: { id: campaignId },
    data: {
      poolCents: { decrement: amountCents < campaign.poolCents ? amountCents : campaign.poolCents },
      ...(!others && campaign.investorCount > 0 ? { investorCount: { decrement: 1 } } : {}),
      // Campaign bondho hoyar por cancel: "raised" theke-o bad
      ...(campaign.raisedAtCloseCents !== null && campaign.raisedAtCloseCents >= amountCents
        ? { raisedAtCloseCents: { decrement: amountCents } }
        : {}),
    },
  });
  await tx.listedInvestmentEvent.create({ data: { investmentId: id, type: 'cancelled', at: now, actorId: adminId } });
  await tx.walletTransaction.create({
    data: {
      userId,
      type: 'invest_cancel',
      status: 'completed',
      amountCents,
      reference: newReference('INV'),
      investmentId: id,
      createdAt: now,
      completedAt: now,
    },
  });
  await post(tx, { userId, investmentId: id, productId, at: now, actorId: adminId }, [
    { type: 'invest_cancel', from: poolAccount(productId), to: AVAILABLE, amountCents },
  ]);
  return investment;
}

/* -------------------------------- auto-renew ------------------------------- */

/** 46: shudhu running investment-e */
export async function setAutoRenew(userId: string, id: string, autoRenew: boolean, db: Tx): Promise<ListedInvestment> {
  const changed = await db.listedInvestment.updateMany({ where: { id, userId, status: { in: [...RUNNING] } }, data: { autoRenew } });
  const investment = await db.listedInvestment.findFirst({ where: { id, userId } });
  if (!investment) throw investmentNotFound();
  if (changed.count !== 1) throw validationError({ autoRenew: 'This investment has ended.' }, 'This investment has ended.');
  return investment;
}
