/**
 * Invest, cancel, auto-renew (docs/backend-docs/06-invest.md).
 *
 * Taka-r niyom: wallet, investment, campaign pool, history ar ledger EK-I transaction-e.
 * Deadlock na hote lock-er order shob jaygay ek: investment row -> campaign row -> wallet row.
 * Invest/cancel campaign row shudhu SHESH-e lock kore (notun row insert-er pore), tai ek product-e
 * onek invest ek shathe holeo lock ~4 round trip (pool UPDATE, investor songkha, wallet, COMMIT) dhora thake.
 */
import { Prisma, type Campaign, type ListedInvestment } from '@prisma/client';
import { z } from 'zod';
import { AppError } from '../../middleware/errors';
import { centsToNumber } from '../../lib/cents';
import { type Plan } from '../../lib/payout';
import { feesAt, getEmergency, getRules, getTeamRules, type Emergency, type TeamRules } from '../../lib/settings';
import { acting, actingFor } from '../../lib/actAs';
import { DAY_MS, valueAt } from '../../lib/unitValue';
import { effectiveStatus, spaceLeftCents, type CampaignTimes } from '../browse/campaign';
import { usd } from '../investor-wallet/chain';
import { notify } from '../notifications/service';
import { accountFrozen, adjustWallet, newReference, type Tx } from '../investor-wallet/core';
import { ApiError, notFoundError, validationError } from '../vestora/core/errors';
import { RUNNING, type ProductView } from './dto';
import { AVAILABLE, poolAccount, post } from './ledger';
import { isRoundInvestment, isRoundProduct, ROUND_CANCEL_MINUTES, roundTermsAt } from './round';
import { stampFor, uncountInvestment } from '../teams/cycles';
import { earlyAccessFor } from '../teams/benefits';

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

/**
 * Row lock kore taja obostha: ek shathe onek invest-eo pool over-fill hoy na.
 * Lock ar pora EK query-te (`SELECT *`): Campaign-er kono field-e `@map` nai, tai column = field.
 */
export async function lockCampaign(tx: Tx, id: string): Promise<Campaign> {
  const [row] = await tx.$queryRaw<Campaign[]>`SELECT * FROM campaigns WHERE id = ${id} FOR UPDATE`;
  if (!row) throw new Error(`campaign ${id} not found`);
  return row;
}

/** Invest-er product ar tar shesh round-er campaign, lock chhara (ek query). Pool/status-er asol check shesh-e UPDATE-e */
export type InvestTarget = Prisma.ListedProductGetPayload<{ include: { campaigns: true } }>;

export async function investTarget(db: Tx, productSlug: string): Promise<InvestTarget | null> {
  return db.listedProduct.findFirst({
    where: { slug: productSlug, publishedAt: { lte: new Date() } },
    include: { campaigns: { orderBy: { round: 'desc' }, take: 1 } },
  });
}

/**
 * Invest-er setting: transaction-er AGE cache theke pora (`lib/settings`), tai tx-er bhitore setting query lage na.
 * Ekta round trip (cache miss hole), parallel.
 */
export type InvestSettings = { emergency: Emergency; transactionFeePercent: number; cancelWindowMinutes: number; teamRules: TeamRules };

export async function investSettings(now: Date): Promise<InvestSettings> {
  const [emergency, fees, rules, teamRules] = await Promise.all([getEmergency(), feesAt(now), getRules(), getTeamRules()]);
  return { emergency, transactionFeePercent: fees.transactionFeePercent, cancelWindowMinutes: rules.cancelWindowMinutes, teamRules };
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
  /** Funding round: lock kora shesh, % ar slot (classic-e nai) */
  round?: { maturesAt: Date; returnPercent: number; slotHours: number | null; resultReason: string | null };
  /** Round notification-er naam: caller-er hate thakle dao (abar query na) */
  productName?: string;
};

/** Investment ar tar bodlano campaign (pool, investor songkha): caller-ke campaign abar porte hoy na */
export type Opened = ListedInvestment & { campaign: Campaign };

/** Notun invest-er campaign shorto, pool-e jog korar UPDATE-er WHERE-e check hoy. `earlyAccess`: team-er age-khola janala */
export type CampaignGuard = { earlyAccess: boolean };

const notEnoughSpace = (space: number) =>
  new AppError(409, 'not_enough_space', `Only ${usd(BigInt(space))} of space is left.`, { spaceLeftCents: space });

/** Guard-er UPDATE 0 row: lock kora taja campaign dekhe kon error */
async function whyNotOpen(tx: Tx, campaignId: string, now: Date) {
  const fresh = await tx.campaign.findUniqueOrThrow({ where: { id: campaignId } });
  return effectiveStatus(timesOf(fresh), now.getTime()) === 'paused' ? campaignPaused() : campaignClosed();
}

/**
 * Pool-e taka jog, tarpor investor songkha. Ekhanei campaign row lock hoy (COMMIT porjonto).
 * `guard` dile UPDATE-er WHERE status/somoy check kore, ar cap chharale throw (rollback): lock age nite hoy na.
 * Investor songkha alada query: pool UPDATE lock pawar POR shuru, tai age commit howa ek-i user-er invest/cancel dekhe.
 * `none` filter `(productId, userId)` index-e: O(log n + oi user-er oi product-e investment).
 */
async function addToPool(tx: Tx, n: NewInvestment, investmentId: string, guard?: CampaignGuard): Promise<Campaign> {
  const where: Prisma.CampaignWhereInput = guard
    ? {
        id: n.campaignId,
        status: { notIn: ['paused', 'closed', 'completed'] },
        endsAt: { gt: n.now },
        ...(guard.earlyAccess ? {} : { OR: [{ status: { not: 'scheduled' } }, { startsAt: { lte: n.now } }] }),
      }
    : { id: n.campaignId };
  const [added] = await tx.campaign.updateManyAndReturn({ where, data: { poolCents: { increment: n.amountCents } } });
  if (!added) throw guard ? await whyNotOpen(tx, n.campaignId, n.now) : new Error(`campaign ${n.campaignId} not found`);
  if (guard && added.poolCents > added.targetCapCents) {
    const before = added.poolCents - n.amountCents;
    throw notEnoughSpace(spaceLeftCents({ ...timesOf(added), poolCents: centsToNumber(before) }));
  }
  const counted = await tx.campaign.updateMany({
    where: {
      id: n.campaignId,
      investments: { none: { productId: n.productId, userId: n.userId, status: { not: 'cancelled' }, id: { not: investmentId } } },
    },
    data: { investorCount: { increment: 1 } },
  });
  return counted.count ? { ...added, investorCount: added.investorCount + 1 } : added;
}

/**
 * Available theke taka niye product-er pool-e. Notun invest (44) ar auto-renew duto-i ei function.
 * Order: notun row (investment, event, history, ledger: kono lock nai) -> campaign pool (lock) -> wallet.
 * `guard` dile (notun invest) pool UPDATE-ei status ar cap check; na dile (auto-renew) caller age check kore.
 * `settings` (transaction-er age pora) dile fee/rule/team rule tx-e pora hoy na; na dile (payout-er auto-renew) tx theke.
 */
export async function openInvestment(tx: Tx, n: NewInvestment, settings?: InvestSettings, guard?: CampaignGuard): Promise<Opened> {
  const { now, round, productName, ...data } = n;
  const transactionFeePercent = settings ? settings.transactionFeePercent : (await feesAt(now, tx)).transactionFeePercent;
  const cancelWindowMinutes = settings ? settings.cancelWindowMinutes : (await getRules(tx)).cancelWindowMinutes;
  const maturesAt = round ? round.maturesAt : new Date(now.getTime() + n.lockDays * DAY_MS);
  // Investor team (0021): tokhon je team-e, ar lock shomoy diye gona obodan. Job pore cycle-e jog kore.
  const team = await stampFor(tx, n.userId, n.amountCents, maturesAt.getTime() - now.getTime(), settings?.teamRules);
  const investment = await tx.listedInvestment.create({
    data: {
      ...data,
      ...team,
      // Round-e lav-e fee nai; cancel shudhu 5 minute
      feePercent: round ? 0 : transactionFeePercent,
      createdAt: now,
      maturesAt,
      cancellableUntil: new Date(now.getTime() + (round ? ROUND_CANCEL_MINUTES : cancelWindowMinutes) * 60_000),
      ...(round ? { returnPercent: round.returnPercent, slotHours: round.slotHours, resultReason: round.resultReason, autoRenew: false } : {}),
    },
  });
  if (round && !n.renewedFromId) {
    // Funding round (0016): invest howar shathe investor-ke
    const name = productName ?? (await tx.listedProduct.findUniqueOrThrow({ where: { id: n.productId }, select: { name: true } })).name;
    await notify(tx, {
      userId: n.userId,
      type: 'invested',
      title: `You invested ${usd(n.amountCents)}`,
      body: `${name}. You can cancel within ${ROUND_CANCEL_MINUTES} minutes.`,
      link: { kind: 'investment', id: investment.id },
    });
  }
  await tx.listedInvestmentEvent.createMany({
    data: (['invested', 'started'] as const).map((type) => ({ investmentId: investment.id, type, at: now, actorId: acting()?.staffId })),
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
  const campaign = await addToPool(tx, n, investment.id, guard);
  // Ek-i UPDATE-e Available kome, plan-er ongsho bare; Available kom hole kichui bodlay na (throw = puro tx rollback)
  const moved = await adjustWallet(tx, n.userId, { availableCents: -n.amountCents, [bucketOf(n.plan)]: n.amountCents });
  if (!moved) throw new AppError(422, 'insufficient_funds', "You don't have enough Available in your wallet for this amount.");
  return { ...investment, campaign };
}

export type InvestRequest = {
  productSlug: string;
  plan: Plan;
  lockDays?: number;
  /** Funding round high_risk */
  slotHours?: number | null;
  amountCents: number;
  autoRenew: boolean;
};

/** Transaction-er AGE pora (cache ar lock chhara read): setting ar product + shesh campaign */
export type InvestPreload = { settings: InvestSettings; target: InvestTarget | null };

/**
 * 44: user-er check transaction-er bhitore; product ar campaign-er check lock chhara (agam error-er jonno),
 * ar asol status/cap check shesh-e pool UPDATE-e (`addToPool`), tai cap kokhono chharay na.
 * `view` ar `pre` transaction-er age load kora (cache): pool connection kom shomoy atke thake.
 * `pre` na dile (script) ager moto tx theke pora.
 */
export async function invest(tx: Tx, userId: string, input: InvestRequest, view: ProductView | undefined, now: Date, pre?: InvestPreload): Promise<Opened> {
  const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { kycStatus: true, accountStatus: true } });
  if (user.kycStatus !== 'approved') throw kycRequired();
  if (user.accountStatus === 'frozen' && !actingFor(userId)) throw accountFrozen();
  const emergency = pre ? pre.settings.emergency : await getEmergency(tx);
  if (emergency.pauseInvestments) throw new ApiError(409, 'campaign_paused', emergency.platformNotice ?? 'Investing is paused for now. Your money is still in your wallet.');

  const product = pre ? pre.target : await investTarget(tx, input.productSlug);
  const campaign = product?.campaigns[0];
  if (!product || !campaign || !view) throw productNotFound();
  const times = timesOf(campaign);
  let status = effectiveStatus(times, now.getTime());
  // Team early access (dhap 3): 5+ active member-er team public khola-r 4 ghonta age theke
  const earlyAccess = status === 'scheduled' && (await earlyAccessFor(tx, userId, campaign.startsAt, now));
  if (earlyAccess) {
    status = campaign.poolCents >= campaign.targetCapCents ? 'fully_funded' : 'live';
  }
  if (status === 'paused') throw campaignPaused();
  const round = isRoundProduct(product);
  // Classic bad (0016): shudhu funding round-e invest
  if ((status !== 'live' && status !== 'fully_funded') || !round) throw campaignClosed();
  if (!product.plans.includes(input.plan)) throw validationError({ plan: 'This product does not offer that plan.' });
  if (!round) assertLockDays(input.plan, input.lockDays ?? 0);
  const terms = round ? roundTermsAt(product, campaign, input.plan, input.slotHours, now) : null;

  const amountCents = BigInt(input.amountCents);
  if (amountCents < product.minInvestmentCents) {
    throw new ApiError(422, 'below_minimum', `The smallest investment is ${usd(product.minInvestmentCents)}`);
  }
  if (amountCents > product.maxInvestmentCents) {
    throw new ApiError(422, 'above_maximum', `The most you can invest in this product is ${usd(product.maxInvestmentCents)}`);
  }
  const space = spaceLeftCents(times);
  if (input.amountCents > space) throw notEnoughSpace(space);

  return openInvestment(
    tx,
    {
      userId,
      productId: product.id,
      productName: product.name,
      campaignId: campaign.id,
      plan: input.plan,
      lockDays: terms ? terms.lockDays : input.lockDays!,
      amountCents,
      autoRenew: terms ? false : input.autoRenew,
      acceptedRiskAt: now,
      startUnitValue: terms || !view.series ? 1 : valueAt(view.series, now.getTime()),
      now,
      ...(terms ? { round: { maturesAt: terms.maturesAt, returnPercent: terms.returnPercent, slotHours: terms.slotHours, resultReason: terms.resultReason } } : {}),
    },
    pre?.settings,
    { earlyAccess },
  );
}

/* ---------------------------------- cancel --------------------------------- */

/**
 * 45 (investor: nijer, 15 minute) ar A101 (admin: je kono "active"). Puro taka Available-e, fee nai.
 * Investor dubar cancel korle ek-i cancelled investment ferot (`campaign` tokhon null: kichu bodlay ni).
 */
export async function cancelInvestment(
  tx: Tx,
  id: string,
  by: { investorId: string } | { adminId: string },
  now: Date,
): Promise<ListedInvestment & { campaign: Campaign | null }> {
  const adminId = 'adminId' in by ? by.adminId : null;
  const refuse = () => (adminId ? new ApiError(409, 'not_active', 'Only an active investment can be cancelled.') : cancelWindowPassed());
  const where: Prisma.ListedInvestmentWhereInput = 'investorId' in by ? { id, userId: by.investorId } : { id };
  // Claim ar notun row EK query-te; na hole tokhon-i kharap path-er jonno pora
  const [investment] = await tx.listedInvestment.updateManyAndReturn({
    where: { ...where, status: 'active', maturesAt: { gt: now }, ...(adminId ? {} : { cancellableUntil: { gte: now } }) },
    data: { status: 'cancelled', cancelledAt: now },
  });
  if (!investment) {
    const found = await tx.listedInvestment.findFirst({ where });
    if (!found) throw investmentNotFound();
    // Age-i cancel (ba parallel cancel): ek-i answer
    if (found.status === 'cancelled' && !adminId) return { ...found, campaign: null };
    throw refuse();
  }

  const { userId, productId, amountCents } = investment;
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
  // Lock ekhan theke COMMIT porjonto: campaign -> wallet
  const campaign = await takeFromPool(tx, investment);
  const back = await adjustWallet(tx, userId, { availableCents: amountCents, [bucketOf(investment.plan)]: -amountCents });
  if (!back) throw new Error(`investment ${id}: invested balance is smaller than the investment`);
  // Team cycle-e gona hoye thakle (admin cancel, cancel shomoy-er pore) obodan bad
  await uncountInvestment(tx, investment);
  return { ...investment, campaign };
}

/**
 * Cancel-er pool theke bad, EK UPDATE-e (ekhanei campaign lock): pool-er beshi kome na, campaign bondho-r por
 * "raised" theke-o bad, ar round-er taka company-te gele (releasedCents > 0) 0 row = throw.
 * Tarpor investor songkha: lock pawar POR alada query, tai age commit howa ek-i user-er invest dekhe.
 */
async function takeFromPool(tx: Tx, i: ListedInvestment): Promise<Campaign> {
  const roundOnly = i.returnPercent !== null ? Prisma.sql`AND "releasedCents" <= 0` : Prisma.empty;
  const [updated] = await tx.$queryRaw<Campaign[]>`
    UPDATE campaigns SET
      "poolCents" = "poolCents" - LEAST(${i.amountCents}, "poolCents"),
      "raisedAtCloseCents" = CASE WHEN "raisedAtCloseCents" >= ${i.amountCents} THEN "raisedAtCloseCents" - ${i.amountCents} ELSE "raisedAtCloseCents" END
    WHERE id = ${i.campaignId} ${roundOnly}
    RETURNING *`;
  // Round-er taka company-te gele pool theke ferot deya jay na
  if (!updated) throw new ApiError(409, 'round_released', "This round's money was already sent to the company.");
  const left = await tx.campaign.updateMany({
    where: {
      id: i.campaignId,
      investorCount: { gt: 0 },
      investments: { none: { productId: i.productId, userId: i.userId, status: { not: 'cancelled' } } },
    },
    data: { investorCount: { decrement: 1 } },
  });
  return left.count ? { ...updated, investorCount: updated.investorCount - 1 } : updated;
}

/* -------------------------------- auto-renew ------------------------------- */

/**
 * 46: shudhu running investment-e. Shadharon path EK query (bodlao ar row ferot);
 * na bodlale tokhon-i pora, kon error ta bujhte.
 */
export async function setAutoRenew(userId: string, id: string, autoRenew: boolean, db: Tx): Promise<ListedInvestment> {
  // Funding round investment-e auto-renew nai: `returnPercent: null` shudhu classic
  const [changed] = await db.listedInvestment.updateManyAndReturn({
    where: { id, userId, status: { in: [...RUNNING] }, ...(autoRenew ? { returnPercent: null } : {}) },
    data: { autoRenew },
  });
  if (changed) return changed;
  const current = await db.listedInvestment.findFirst({ where: { id, userId } });
  if (!current) throw investmentNotFound();
  if (autoRenew && isRoundInvestment(current)) {
    throw validationError({ autoRenew: 'A funding round investment cannot renew.' }, 'A funding round investment cannot renew.');
  }
  throw validationError({ autoRenew: 'This investment has ended.' }, 'This investment has ended.');
}
