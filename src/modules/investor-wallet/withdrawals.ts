/**
 * Withdraw (doc 05: 38-40; admin docs 06). Obostha:
 *
 *   awaiting_code --code--> awaiting_review --admin approve--> approved --> sent --> completed
 *        |                    |   ^ on_hold                       |           |
 *        v                    v reject                            v           v
 *     expired              rejected                             failed      failed
 *
 * 39-e taka `available` theke `pending`-e atkay (profit ongsho `unwithdrawnProfit` theke kome).
 * expired / rejected / failed hole puro ferot. Prottek obostha bodol "claim" (updateMany + purono state), tai dubar hoy na.
 */
import type { Request } from 'express';
import type { CryptoWithdrawal, Prisma, WithdrawalState } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { centsToNumber, percentOfCents } from '../../lib/cents';
import { runIdempotent } from '../../lib/idempotency';
import { logger } from '../../lib/logger';
import { clockNow } from '../../lib/clock';
import { feesAt, getEmergency } from '../../lib/settings';
import { acting } from '../../lib/actAs';
import { markInvestor } from '../../lib/live';
import { AVAILABLE, OUTSIDE, PENDING, post, postMany, REVENUE } from '../invest/ledger';
import { notify } from '../notifications/service';
import { usd } from './chain';
import type { CryptoProvider, SendResult } from './provider';
import { ApiError } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { feeWaiverFor } from '../teams/benefits';
import {
  adjustWallet,
  assertCodeAllowance,
  assertNotFrozen,
  CODE_MAX_ATTEMPTS,
  codeMatches,
  insufficientFunds,
  networkSetting,
  newCode,
  newReference,
  notMine,
  openState,
  otpExpired,
  textCode,
  toTransaction,
  withdrawalsPaused,
  wrongCode,
  type Tx,
} from './core';

export const QUOTE_TTL_MS = 15 * 60_000;
/** Protita withdraw admin dekhe (decided): chain-er minute na, koyek ghonta */
export const REVIEW_HOURS = 6;

const quoteExpired = () => new ApiError(409, 'quote_expired', 'The fees changed. Check the new amount.');

type PriceSettings = { pauseWithdrawals: boolean; withdrawalFeePercent: number };

/** Withdraw-er emergency switch ar fee: cache theke (`lib/settings`), transaction-er AGE pora */
async function priceSettings(): Promise<PriceSettings> {
  const [emergency, fees] = await Promise.all([getEmergency(), clockNow().then((now) => feesAt(now))]);
  return { pauseWithdrawals: emergency.pauseWithdrawals, withdrawalFeePercent: fees.withdrawalFeePercent };
}

/**
 * 38 ar 39-er ek-i check; fee ar profit ongsho ekhaner. Duto-tei transaction-er AGE (`prisma`), tai pool connection atke na.
 * Ek-ek kore na: nijer moddhe nirbhor na kora read ek shathe (2 round trip).
 */
async function price(db: Tx, userId: string, amountCents: bigint, addressId: string, s: PriceSettings) {
  const [, address, wallet] = await Promise.all([
    assertNotFrozen(userId, db),
    db.withdrawalAddress.findFirst({ where: { id: addressId, userId, deletedAt: null, confirmedAt: { not: null } } }),
    db.investorWallet.findUnique({ where: { userId } }),
  ]);
  if (s.pauseWithdrawals) throw withdrawalsPaused();
  if (!address) throw notMine();
  const profitPart = wallet && wallet.unwithdrawnProfitCents < amountCents ? wallet.unwithdrawnProfitCents : wallet ? amountCents : 0n;
  const fullFeeCents = percentOfCents(profitPart, s.withdrawalFeePercent);
  const [setting, waived] = await Promise.all([
    networkSetting(address.asset, address.network, db),
    // Team benefit (dhap 3): 10+ active member-er team-e profit ongsher fee maaf; network fee thake
    fullFeeCents > 0n ? feeWaiverFor(db, userId) : false,
  ]);
  if (!setting || !openState(setting).withdrawalsOpen) throw withdrawalsPaused();
  if (address.readyAt! > new Date()) {
    throw new ApiError(409, 'address_cooling_off', "You can't withdraw to this address yet. It isn't ready.");
  }
  const feeWaivedCents = waived ? fullFeeCents : 0n;
  const feeCents = fullFeeCents - feeWaivedCents;
  const networkFeeCents = setting.networkFeeCents;
  const minimum = (cents: bigint) => {
    const message = `The smallest withdrawal is ${usd(cents)}`;
    return new ApiError(422, 'below_minimum', message, { fields: { amount: message } });
  };
  if (amountCents < setting.minWithdrawalCents) throw minimum(setting.minWithdrawalCents);
  if (amountCents <= feeCents + networkFeeCents) throw minimum(feeCents + networkFeeCents + 1n);
  if (!wallet || amountCents > wallet.availableCents) throw insufficientFunds();
  return { address, profitPartCents: profitPart, feeCents, feeWaivedCents, networkFeeCents, receiveCents: amountCents - feeCents - networkFeeCents };
}

export async function quoteWithdrawal(userId: string, amountCents: bigint, addressId: string) {
  const [settings] = await Promise.all([priceSettings(), releaseExpired({ userId })]);
  const p = await price(prisma, userId, amountCents, addressId, settings);
  const quote = await prisma.withdrawalQuote.create({
    data: {
      userId,
      addressId,
      amountCents,
      profitPartCents: p.profitPartCents,
      feeCents: p.feeCents,
      feeWaivedCents: p.feeWaivedCents,
      networkFeeCents: p.networkFeeCents,
      expiresAt: new Date(Date.now() + QUOTE_TTL_MS),
    },
  });
  return {
    quoteId: quote.id,
    currency: 'USD',
    amountCents: centsToNumber(amountCents),
    profitPartCents: centsToNumber(p.profitPartCents),
    feeCents: centsToNumber(p.feeCents),
    // "Team benefit: fee waived" line
    feeWaivedCents: centsToNumber(p.feeWaivedCents),
    feeWaiver: p.feeWaivedCents > 0n ? 'team' : null,
    networkFeeCents: centsToNumber(p.networkFeeCents),
    receiveCents: centsToNumber(p.receiveCents),
    asset: p.address.asset,
    network: p.address.network,
    arrivesBy: iso(new Date(Date.now() + REVIEW_HOURS * 3_600_000)),
    expiresAt: iso(quote.expiresAt),
  };
}

type Attempt<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** Error-o ferot (throw na): transaction-er age check, kintu error transaction-er BHITORE throw, jate replay age chole */
const attempt = <T>(p: Promise<T>): Promise<Attempt<T>> =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );

/**
 * 39: taka atkay, SMS code pathay. `Idempotency-Key`: ek key = ek withdraw, ek code.
 * Validation read (`price`: frozen, address, wallet, network, fee waiver; code-er limit) transaction-er AGE, parallel:
 * tx-e shudhu quote claim, wallet hold (`WHERE >=` atomic), withdraw row, ledger (~7 round trip, ~14-r bodole).
 * Ager-o lock chhara pora hoto, tai taka-r niyom ek-i: hold-er UPDATE-i asol check.
 */
export async function requestWithdrawal(req: Request, input: { amountCents: bigint; addressId: string; quoteId: string }) {
  const userId = req.auth!.id;
  let sendCode: string | null = null;
  const settings = await priceSettings();
  const [priced, allowed] = await Promise.all([
    attempt(price(prisma, userId, input.amountCents, input.addressId, settings)),
    attempt(assertCodeAllowance(prisma, userId)),
  ]);
  const result = await runIdempotent(req, async (tx) => {
    // Quote "use" ar pora EK query-te; mile na gele throw, tai transaction rollback-e quote abar khola thake
    const [quote] = await tx.withdrawalQuote.updateManyAndReturn({
      where: { id: input.quoteId, userId, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });
    if (!quote || quote.addressId !== input.addressId || quote.amountCents !== input.amountCents) throw quoteExpired();
    // Quote-er por kichu bodlale (balance, fee, profit, address, pause) notun quote. Frozen check-o `price`-e
    if (!priced.ok) throw priced.error;
    const now = priced.value;
    if (now.feeCents !== quote.feeCents || now.feeWaivedCents !== quote.feeWaivedCents || now.networkFeeCents !== quote.networkFeeCents || now.profitPartCents !== quote.profitPartCents) {
      throw quoteExpired();
    }
    if (!allowed.ok) throw allowed.error;

    const id = crypto.randomUUID();
    const { code, codeHash, codeExpiresAt } = newCode(id);
    const held = await adjustWallet(tx, userId, {
      availableCents: -input.amountCents,
      pendingCents: input.amountCents,
      unwithdrawnProfitCents: -quote.profitPartCents,
    });
    if (!held) {
      // Eki somoye onno withdraw profit ongsho niye gele-o taka thakte pare: tokhon notun quote
      const wallet = await tx.investorWallet.findUnique({ where: { userId } });
      throw wallet && wallet.availableCents >= input.amountCents ? quoteExpired() : insufficientFunds();
    }
    await tx.cryptoWithdrawal.create({
      data: {
        id,
        userId,
        addressId: now.address.id,
        asset: now.address.asset,
        network: now.address.network,
        address: now.address.address,
        amountCents: input.amountCents,
        profitPartCents: quote.profitPartCents,
        feeCents: quote.feeCents,
        feeWaivedCents: quote.feeWaivedCents,
        networkFeeCents: quote.networkFeeCents,
        reference: newReference('WD'),
        codeHash,
        codeExpiresAt,
      },
    });
    await post(tx, { userId }, [{ type: 'withdrawal_hold', from: AVAILABLE, to: PENDING, amountCents: input.amountCents }]);
    sendCode = code;
    return { status: 201, body: { id, ...(acting() ? { codeChannel: 'admin_authenticator' } : {}) } };
  });
  if (sendCode && !result.replayed) textCode(userId, sendCode);
  return result;
}

/** Atkano taka puro ferot */
async function refund(tx: Tx, w: CryptoWithdrawal) {
  const ok = await adjustWallet(tx, w.userId, {
    availableCents: w.amountCents,
    pendingCents: -w.amountCents,
    unwithdrawnProfitCents: w.profitPartCents,
  });
  if (!ok) throw new Error(`withdrawal ${w.id}: pending balance is smaller than the held amount`);
  await post(tx, { userId: w.userId, reference: w.reference }, [{ type: 'withdrawal_release', from: PENDING, to: AVAILABLE, amountCents: w.amountCents }]);
}

/**
 * Onek withdraw-er hold ek shathe ferot: user proti jog kore wallet ekbar (ek UPDATE, `unnest`), ledger EK insert.
 * Ekadhik user hole wallet lock userId-er krome (deadlock na). Query O(1), row-er sonkha joto-i hok.
 */
async function refundMany(tx: Tx, rows: CryptoWithdrawal[]) {
  if (!rows.length) return;
  const byUser = new Map<string, { amount: bigint; profit: bigint }>();
  for (const w of rows) {
    const sum = byUser.get(w.userId) ?? { amount: 0n, profit: 0n };
    byUser.set(w.userId, { amount: sum.amount + w.amountCents, profit: sum.profit + w.profitPartCents });
  }
  const userIds = [...byUser.keys()].sort();
  const amounts = userIds.map((u) => String(byUser.get(u)!.amount));
  const profits = userIds.map((u) => String(byUser.get(u)!.profit));
  for (const u of userIds) markInvestor(u); // live: oi investor-er screen bodlay
  if (userIds.length > 1) {
    await tx.$queryRaw`SELECT "userId" FROM investor_wallets WHERE "userId" = ANY(${userIds}::text[]) ORDER BY "userId" FOR UPDATE`;
  }
  const updated = await tx.$executeRaw`UPDATE investor_wallets w
    SET "availableCents" = w."availableCents" + d.amount, "pendingCents" = w."pendingCents" - d.amount,
        "unwithdrawnProfitCents" = w."unwithdrawnProfitCents" + d.profit, "updatedAt" = (now() AT TIME ZONE 'utc')
    FROM unnest(${userIds}::text[], ${amounts}::text[]::bigint[], ${profits}::text[]::bigint[]) AS d("userId", amount, profit)
    WHERE w."userId" = d."userId" AND w."pendingCents" >= d.amount`;
  if (updated !== userIds.length) throw new Error(`withdrawal release: pending balance is smaller than the held amount (${userIds.join(', ')})`);
  await postMany(
    tx,
    rows.map((w) => ({
      about: { userId: w.userId, reference: w.reference },
      entries: [{ type: 'withdrawal_release' as const, from: PENDING, to: AVAILABLE, amountCents: w.amountCents }],
    })),
  );
}

/**
 * Code kokhono confirm na hole hold chere dey (scheduler ar balance porar age).
 * Ek transaction-e: claim EK query (`updateManyAndReturn`), tarpor `refundMany`. Mot ~4 query, K ta row-e K ta tx-er bodole.
 */
export async function releaseExpired(where: Prisma.CryptoWithdrawalWhereInput = {}) {
  const due = await prisma.cryptoWithdrawal.findMany({
    where: { ...where, state: 'awaiting_code', codeExpiresAt: { lte: new Date() } },
    select: { id: true },
    take: 100,
  });
  return due.length ? expireMany(due.map((w) => w.id)) : 0;
}

/** `ids`-er moddhe ekhono code-er opekkhay thaka gulo expired + ferot. Koyta holo ferot */
function expireMany(ids: string[]): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const claimed = await tx.cryptoWithdrawal.updateManyAndReturn({ where: { id: { in: ids }, state: 'awaiting_code' }, data: { state: 'expired' } });
    await refundMany(tx, claimed);
    return claimed.length;
  });
}

const expire = (w: CryptoWithdrawal) => expireMany([w.id]);

/** 40: code thik hole admin-er review-e jay ar history-te ashe */
export async function confirmWithdrawal(userId: string, id: string, code: string) {
  // Tin-ta read ek shathe (ek round trip); error-er kram ager moto: frozen, pause, tarpor khuje na paoa
  const [, emergency, w] = await Promise.all([
    assertNotFrozen(userId),
    getEmergency(),
    prisma.cryptoWithdrawal.findFirst({ where: { id, userId } }),
  ]);
  if (emergency.pauseWithdrawals) throw withdrawalsPaused();
  if (!w) throw notMine();
  const transaction = () =>
    prisma.walletTransaction.findFirstOrThrow({ where: { withdrawalId: id, type: 'withdrawal' } }).then(toTransaction);

  if (w.state !== 'awaiting_code') {
    // Age-i confirm hoyeche (answer harale app abar pathay): ek-i code-e ek-i answer
    if (w.state !== 'expired' && w.codeHash && codeMatches(w.codeHash, id, code)) return transaction();
    throw otpExpired();
  }
  if (w.codeExpiresAt <= new Date()) {
    await expire(w);
    throw otpExpired();
  }
  // Compare-er age attempt gona (atomic)
  const counted = await prisma.cryptoWithdrawal.updateMany({
    where: { id, state: 'awaiting_code', codeAttempts: { lt: CODE_MAX_ATTEMPTS } },
    data: { codeAttempts: { increment: 1 } },
  });
  if (counted.count !== 1) {
    await expire(w);
    throw otpExpired();
  }
  if (!w.codeHash || !codeMatches(w.codeHash, id, code)) {
    const { codeAttempts } = await prisma.cryptoWithdrawal.findUniqueOrThrow({ where: { id } });
    if (codeAttempts >= CODE_MAX_ATTEMPTS) await expire(w);
    throw wrongCode(codeAttempts);
  }

  const made = await prisma.$transaction(async (tx) => {
    const claimed = await tx.cryptoWithdrawal.updateMany({
      where: { id, state: 'awaiting_code' },
      data: { state: 'awaiting_review', confirmedAt: new Date() },
    });
    if (claimed.count !== 1) return null; // parallel confirm: onno-ta likhche/likheche
    const base = { userId, status: 'pending' as const, reference: w.reference, withdrawalId: id, createdAt: new Date() };
    const chain = { asset: w.asset, network: w.network, address: w.address };
    // Tin-ta row (ek INSERT-e), jog korle investor-er chaowa amount (doc 05). Fee 0 hole oi row nai.
    // Row ferot (`createManyAndReturn`): answer-er jonno commit-er por abar porte hoy na
    const rows = await tx.walletTransaction.createManyAndReturn({
      data: [
        { ...base, ...chain, type: 'withdrawal', amountCents: -(w.amountCents - w.feeCents - w.networkFeeCents) },
        ...(w.feeCents > 0n ? [{ ...base, type: 'withdrawal_fee' as const, amountCents: -w.feeCents }] : []),
        ...(w.networkFeeCents > 0n ? [{ ...base, ...chain, type: 'network_fee' as const, amountCents: -w.networkFeeCents }] : []),
      ],
    });
    return rows.find((r) => r.type === 'withdrawal') ?? null;
  });
  return made ? toTransaction(made) : transaction();
}

/* ---------------------------- admin ar provider ---------------------------- */

/** Withdraw shesh: taka gese, ba ferot. History-r tin row ek sathe. Dubar hoy na */
export async function finishWithdrawal(
  tx: Tx,
  w: CryptoWithdrawal,
  from: WithdrawalState[],
  to: 'completed' | 'rejected' | 'failed',
  extra: Prisma.CryptoWithdrawalUpdateManyMutationInput = {},
  reason?: string,
): Promise<boolean> {
  const claimed = await tx.cryptoWithdrawal.updateMany({ where: { id: w.id, state: { in: from } }, data: { ...extra, state: to } });
  if (claimed.count !== 1) return false;
  const sent = to === 'completed';
  if (sent) {
    if (!(await adjustWallet(tx, w.userId, { pendingCents: -w.amountCents }))) {
      throw new Error(`withdrawal ${w.id}: pending balance is smaller than the held amount`);
    }
    const fees = w.feeCents + w.networkFeeCents;
    await post(tx, { userId: w.userId, reference: w.reference }, [
      { type: 'withdrawal_sent', from: PENDING, to: OUTSIDE, amountCents: w.amountCents - fees },
      { type: 'withdrawal_fee', from: PENDING, to: REVENUE, amountCents: w.feeCents },
      // Team benefit: taka nare na, koto maaf holo shudhu memo
      { type: 'withdrawal_fee_waived', from: PENDING, to: REVENUE, amountCents: 0n, memoCents: w.feeWaivedCents },
      { type: 'network_fee', from: PENDING, to: REVENUE, amountCents: w.networkFeeCents },
      { type: 'network_fee', from: REVENUE, to: OUTSIDE, amountCents: w.networkFeeCents },
    ]);
  } else {
    await refund(tx, w);
  }
  await tx.walletTransaction.updateMany({
    where: { withdrawalId: w.id },
    data: { status: sent ? 'completed' : 'failed', completedAt: new Date() },
  });
  const main = await tx.walletTransaction.findFirst({ where: { withdrawalId: w.id, type: 'withdrawal' }, select: { id: true } });
  await notify(tx, {
    userId: w.userId,
    type: sent ? 'withdrawal_sent' : 'withdrawal_rejected',
    title: sent ? 'Withdrawal sent' : 'Withdrawal not sent',
    body: sent
      ? `${usd(w.amountCents - w.feeCents - w.networkFeeCents)} in ${w.asset} is on its way to your address.`
      : (reason ?? 'The money is back in your Available balance.'),
    link: main ? { kind: 'transaction', id: main.id } : { kind: 'none' },
  });
  return true;
}

/** Admin approve-er por provider-ke pathano. Timeout hole `approved`-ei thake: webhook-i shesh kotha */
export async function sendToProvider(id: string, provider: CryptoProvider) {
  const w = await prisma.cryptoWithdrawal.findUniqueOrThrow({ where: { id } });
  if (w.state !== 'approved') return;
  let result: SendResult;
  try {
    result = await provider.sendWithdrawal({
      id: w.id,
      asset: w.asset,
      network: w.network,
      address: w.address,
      receiveCents: w.amountCents - w.feeCents - w.networkFeeCents,
    });
  } catch (err) {
    logger.error({ err, withdrawalId: id }, 'provider send result unknown: withdrawal stays approved, check with the provider');
    return;
  }
  if (result.accepted) {
    await prisma.cryptoWithdrawal.update({ where: { id }, data: { providerRef: result.providerRef } });
  } else {
    // Provider-er technical karon log-e; investor shadharon message pay
    logger.warn({ withdrawalId: id, reason: result.reason }, 'provider refused the withdrawal');
    await prisma.$transaction((tx) => finishWithdrawal(tx, w, ['approved'], 'failed'));
  }
}
