/**
 * Provider webhook-er event -> taka (doc 05 "Who does what"). Niyom:
 *  - ek `eventId` ekbar (ProviderEvent, kaj-er sathe ek transaction-e): provider abar pathale kichu hoy na
 *  - ek on-chain payment ekbar (`chainKey`), alada eventId ashle-o dubar credit na
 *  - obostha pichone jay na (completed-er por asha "pending" ignore)
 *  - $20-er kom ba bhul coin/network: `failed`, balance bodlay na, ferot-o na
 */
import { audience, withLive } from '../../lib/live';
import { Prisma, type DepositAddress } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { logger } from '../../lib/logger';
import { notify } from '../notifications/service';
import { coinToCents, sameAddress, usd } from './chain';
import { adjustWallet, newReference, type Tx } from './core';
import type { ProviderEvent } from './provider';
import { finishWithdrawal } from './withdrawals';
import { AVAILABLE, OUTSIDE, PENDING, post } from '../invest/ledger';

export type EventOutcome = 'applied' | 'duplicate' | 'ignored';

export async function processEvent(providerName: string, event: ProviderEvent): Promise<EventOutcome> {
  // Commit-er por je investor-er taka bodleche take ar admin-der live shongket
  return withLive('wallet', [audience.staff], () => applyEvent(providerName, event));
}

async function applyEvent(providerName: string, event: ProviderEvent): Promise<EventOutcome> {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.providerEvent.create({
        data: { provider: providerName, eventId: event.eventId, type: `${event.type}.${event.status}`, payload: event as Prisma.InputJsonValue },
      });
      return event.type === 'deposit' ? deposit(tx, event, providerName) : withdrawal(tx, event);
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      const seen = await prisma.providerEvent.findUnique({
        where: { provider_eventId: { provider: providerName, eventId: event.eventId } },
      });
      if (seen) return 'duplicate';
    }
    throw e; // provider abar pathabe
  }
}

async function deposit(tx: Tx, e: Extract<ProviderEvent, { type: 'deposit' }>, providerName: string): Promise<EventOutcome> {
  // Address kar: network bhul hole-o investor khuje failed dekhai
  // lower(address) = lower(...) form-e likhle 0027-er expression index kaje lage (Prisma-r insensitive ILIKE seta pare na)
  const owners = await tx.$queryRaw<Pick<DepositAddress, 'userId' | 'asset' | 'network' | 'address'>[]>`
    SELECT "userId", asset, network, address FROM deposit_addresses WHERE lower(address) = lower(${e.address})`;
  const matching = owners.filter((o) => sameAddress(o.network, o.address, e.address));
  const exact = matching.find((o) => o.asset === e.asset && o.network === e.network);
  const owner = exact ?? matching[0];
  const cents = coinToCents(e.amount);
  if (!owner || cents === null) {
    logger.warn({ eventId: e.eventId, txHash: e.txHash }, 'deposit could not be matched to an investor');
    // Admin hate melate pare (A85)
    if (cents !== null) {
      const key = `${e.network}|${e.asset}|${e.address}|${e.txHash.toLowerCase()}`;
      await tx.unmatchedDeposit.createMany({
        data: [{ chainKey: key, status: 'unmatched', asset: e.asset, network: e.network, address: e.address, txHash: e.txHash, onChainAmount: e.amount, amountCents: cents, provider: providerName, paymentId: e.eventId }],
        skipDuplicates: true,
      });
    }
    return 'ignored';
  }

  const chainKey = `${e.network}|${e.asset}|${owner.network === 'TRC20' ? e.address : e.address.toLowerCase()}|${e.txHash.toLowerCase()}`;
  // Ek payment-er event gulo ek-ek kore
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${chainKey}))`;
  const existing = await tx.walletTransaction.findUnique({ where: { chainKey } });
  const chain = {
    txHash: e.txHash,
    explorerUrl: e.explorerUrl ?? null,
    confirmations: e.confirmations ?? null,
    confirmationsRequired: e.confirmationsRequired ?? null,
  };

  const setting = await tx.networkSetting.findUnique({ where: { asset_network: { asset: e.asset, network: e.network } } });
  const reported = e.status === 'failed' ? 'failed' : e.status === 'confirmed' ? 'completed' : 'pending';
  // Minimum ar network check shudhu PROTHOM bar: pending deposit-er majhe admin minimum bodlale taka harabe na
  const rejected = !exact || !setting || cents < setting.minDepositCents;
  const status = existing ? reported : rejected ? 'failed' : reported;

  if (existing) {
    if (existing.status !== 'pending') return 'ignored';
    if (status === 'pending') {
      await tx.walletTransaction.update({ where: { id: existing.id }, data: chain });
      return 'applied';
    }
    await tx.walletTransaction.update({ where: { id: existing.id }, data: { ...chain, status, completedAt: new Date() } });
    const amount = existing.amountCents; // prothom dekha amount-i hisab-e ache
    const moved = await adjustWallet(tx, existing.userId, {
      pendingCents: -amount,
      availableCents: status === 'completed' ? amount : 0n,
    });
    if (!moved) throw new Error(`deposit ${existing.id}: pending balance is smaller than the deposit`);
    await post(tx, { userId: existing.userId, reference: existing.reference }, [
      status === 'completed'
        ? { type: 'deposit', from: PENDING, to: AVAILABLE, amountCents: amount }
        : { type: 'deposit_reversal', from: PENDING, to: OUTSIDE, amountCents: amount },
    ]);
    if (status === 'completed') await received(tx, existing.userId, existing.id, amount, existing.asset!);
    return 'applied';
  }

  const row = await tx.walletTransaction.create({
    data: {
      userId: owner.userId,
      type: 'deposit',
      status,
      amountCents: cents,
      reference: newReference('DEP'),
      asset: e.asset,
      network: e.network,
      address: owner.address,
      chainKey,
      onChainAmount: e.amount,
      ...chain,
      completedAt: status === 'pending' ? null : new Date(),
    },
  });
  if (status !== 'failed' && cents > 0n) {
    await adjustWallet(tx, owner.userId, status === 'pending' ? { pendingCents: cents } : { availableCents: cents });
    await post(tx, { userId: owner.userId, reference: row.reference }, [
      { type: 'deposit', from: OUTSIDE, to: status === 'pending' ? PENDING : AVAILABLE, amountCents: cents },
    ]);
    if (status === 'completed') await received(tx, owner.userId, row.id, cents, e.asset);
  }
  return 'applied';
}

export const received = (tx: Tx, userId: string, transactionId: string, cents: bigint, asset: string) =>
  notify(tx, {
    userId,
    type: 'deposit_received',
    title: 'Deposit received',
    body: `${usd(cents)} in ${asset} was added to your Available balance.`,
    link: { kind: 'transaction', id: transactionId },
  });

async function withdrawal(tx: Tx, e: Extract<ProviderEvent, { type: 'withdrawal' }>): Promise<EventOutcome> {
  const w = await tx.cryptoWithdrawal.findUnique({ where: { id: e.withdrawalId } });
  if (!w) {
    logger.warn({ eventId: e.eventId, withdrawalId: e.withdrawalId }, 'webhook for an unknown withdrawal');
    return 'ignored';
  }
  const chain = {
    ...(e.txHash ? { txHash: e.txHash } : {}),
    ...(e.explorerUrl ? { explorerUrl: e.explorerUrl } : {}),
    ...(e.confirmations != null ? { confirmations: e.confirmations } : {}),
    ...(e.confirmationsRequired != null ? { confirmationsRequired: e.confirmationsRequired } : {}),
  };
  const open = w.state === 'approved' || w.state === 'sent';
  if (!open) {
    // Jemon "failed" hoye taka ferot gelo, tarpor "completed": hate dekha lagbe
    logger.error({ withdrawalId: w.id, state: w.state, event: e.status }, 'withdrawal webhook does not fit its state');
    return 'ignored';
  }
  await tx.walletTransaction.updateMany({ where: { withdrawalId: w.id, type: { in: ['withdrawal', 'network_fee'] } }, data: chain });
  const txHash = e.txHash ? { txHash: e.txHash } : {};
  if (e.status === 'broadcast') {
    await tx.cryptoWithdrawal.updateMany({ where: { id: w.id, state: { in: ['approved', 'sent'] } }, data: { state: 'sent', ...txHash } });
    return 'applied';
  }
  const done = await finishWithdrawal(tx, w, ['approved', 'sent'], e.status, txHash, e.reason ?? undefined);
  return done ? 'applied' : 'ignored';
}
