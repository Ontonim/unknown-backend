/**
 * Withdraw, server nije pathay (admin Confirm-er por). Kram:
 *  1. Lock: `approved` + txHash nai + keu pathacche na -> `signingAt` (dui request/dui server ek shathe pathay na).
 *  2. Shima: ek withdraw ba 24 ghonta-r mot shima-r beshi hole pathay na, admin-ke bole (hate pathabe).
 *  3. Key khule sign -> txHash AGE DB-te (`sent`) -> tarpor broadcast. Crash holeo txHash jana, dubar jay na.
 *  4. Chain spasto "na" bolle abar `approved` + karon; ojana hole `sent` thake, watcher chain dekhe thik kore.
 *  Completed hoy watcher chain-e hubohu transfer dekhle (finishWithdrawal investor-ke notification dey).
 */
import type { CryptoWithdrawal } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { logger } from '../../lib/logger';
import { env } from '../../config/env';
import { audience, publish } from '../../lib/live';
import { mailAdmins } from '../staff/core';
import { usd } from '../investor-wallet/chain';
import { BroadcastRefused } from '../tron/client';
import { adapterFor, centsToUnits, unitsToCents } from './index';
import { hasPayoutKey, payoutKeyInfo, withPayoutKey } from './keys';
import { chainMismatch } from './stamp';
import { isChainNetwork, type ChainNetwork } from './types';

/** Ek admin/server pathano shuru korle eto shomoy onno keu na */
export const SEND_LOCK_MS = 10 * 60_000;

const receive = (w: Pick<CryptoWithdrawal, 'amountCents' | 'feeCents' | 'networkFeeCents'>) => w.amountCents - w.feeCents - w.networkFeeCents;

export type AutoSendResult =
  | { sent: true; txHash: string }
  | { sent: false; reason: 'not_approved' | 'no_key' | 'over_limit' | 'no_wallet' | 'refused' | 'unknown'; message: string };

async function note(id: string, message: string) {
  await prisma.cryptoWithdrawal.updateMany({ where: { id, state: 'approved' }, data: { chainNote: message, signingAt: null, signingById: null } });
  publish([audience.staff], 'wallet');
}

/** 24 ghonta-y server koto pathiyeche (ei network) */
async function sentToday(network: string) {
  const since = new Date(Date.now() - 86_400_000);
  const rows = await prisma.cryptoWithdrawal.findMany({
    where: { network, providerRef: { startsWith: 'auto:' }, broadcastAt: { gte: since }, state: { in: ['sent', 'completed'] } },
    select: { amountCents: true, feeCents: true, networkFeeCents: true },
  });
  return rows.reduce((n, w) => n + receive(w), 0n);
}

/** Ei network-er payout wallet (Reserve fund): key-er address, page-e chalu. Na thakle null */
export async function payoutWallet(network: ChainNetwork) {
  const a = adapterFor(network);
  const key = await payoutKeyInfo(network, a.addressOf);
  if (!key) return null;
  const rows = await prisma.treasuryWallet.findMany({ where: { network, kind: 'payout', status: 'active' } });
  return rows.find((x) => a.sameAddress(x.address, key.address)) ?? null;
}

/** Wallet chharbe emon taka: approve hoyeche kintu jay ni, ar pathano kintu chain-e ekhono paka na */
/**
 * Chain-e safol pathano (`chainSeenAt`, watcher bosay) balance theke age-i kateche, tai bad.
 * Ek aggregate query; ager moto withdraw proti RPC na. O(1) round trip.
 */
export async function leavingCents(network: ChainNetwork, except?: string) {
  const s = await prisma.cryptoWithdrawal.aggregate({
    where: { network, ...(except ? { id: { not: except } } : {}), OR: [{ state: 'approved' }, { state: 'sent', chainSeenAt: null }] },
    _sum: { amountCents: true, feeCents: true, networkFeeCents: true },
  });
  return (s._sum.amountCents ?? 0n) - (s._sum.feeCents ?? 0n) - (s._sum.networkFeeCents ?? 0n);
}

export type PayoutProblem = { code: 'wrong_chain' | 'payout_not_ready' | 'payout_over_limit' | 'payout_short' | 'payout_low_gas' | 'chain_unavailable'; message: string };

/**
 * Confirm-er AGE: payout wallet ekhon eta dite parbe kina. Problem hole approve hoy na, request opekkhay-i thake.
 * Dashboard, batch ar Telegram shobai etai dake. null = thik ache.
 */
export async function payoutProblem(w: Pick<CryptoWithdrawal, 'id' | 'network' | 'amountCents' | 'feeCents' | 'networkFeeCents'>): Promise<PayoutProblem | null> {
  if (!isChainNetwork(w.network)) return { code: 'payout_not_ready', message: `${w.network} has no payout wallet, so nothing can be sent from here.` };
  const network = w.network;
  const a = adapterFor(network);
  const wrongChain = await chainMismatch();
  if (wrongChain) return { code: 'wrong_chain', message: wrongChain };
  const wallet = await payoutWallet(network);
  if (!wallet) return { code: 'payout_not_ready', message: `There is no ${network} payout wallet yet. Add its private key on the Wallet page first.` };
  const amount = receive(w);
  const max = BigInt(env.AUTO_SEND_MAX_CENTS);
  const daily = BigInt(env.AUTO_SEND_DAILY_CENTS);
  if (amount > max) return { code: 'payout_over_limit', message: `${usd(amount)} is over the automatic limit of ${usd(max)} per withdrawal. Approve it on the dashboard to send it by hand.` };
  if ((await sentToday(network)) + amount > daily) {
    return { code: 'payout_over_limit', message: `This would pass the automatic limit of ${usd(daily)} in 24 hours on ${network}. Wait, or approve it on the dashboard to send it by hand.` };
  }
  let have;
  try {
    have = await a.balances(wallet.address);
  } catch {
    return { code: 'chain_unavailable', message: `We can't read the ${network} payout wallet right now. Try again in a minute.` };
  }
  const leaving = await leavingCents(network, w.id);
  const free = unitsToCents(a, have.usdtUnits) - leaving;
  if (free < amount) {
    const promised = leaving > 0n ? ` (${usd(leaving)} of it is already promised to other withdrawals)` : '';
    return { code: 'payout_short', message: `The ${network} payout wallet holds ${usd(unitsToCents(a, have.usdtUnits))}${promised}, and this needs ${usd(amount)}. Add ${usd(amount - free)} USDT to ${wallet.address}, then confirm again.` };
  }
  if (have.gasUnits < a.lowGasUnits) return { code: 'payout_low_gas', message: `The ${network} payout wallet is low on ${a.gasSymbol} for the network fee. Add ${a.gasSymbol} to ${wallet.address}, then confirm again.` };
  return null;
}

/**
 * Ek approved withdraw pathano. Throw kore na: fol ferot dey (approve-er answer-e admin dekhe).
 * `by` = je admin Confirm diyeche (audit-e).
 */
export async function autoSend(id: string, by: string): Promise<AutoSendResult> {
  const w = await prisma.cryptoWithdrawal.findUnique({ where: { id } });
  if (!w || w.state !== 'approved' || w.txHash) return { sent: false, reason: 'not_approved', message: 'This withdrawal is not waiting to be sent.' };
  if (!isChainNetwork(w.network) || w.asset !== 'USDT') return { sent: false, reason: 'refused', message: `Only USDT on TRC-20 or BEP-20 can be sent.` };
  const network = w.network;
  const a = adapterFor(network);
  const amount = receive(w);

  const wrongChain = await chainMismatch();
  if (wrongChain) {
    await note(id, wrongChain);
    return { sent: false, reason: 'refused', message: wrongChain };
  }
  if (!(await hasPayoutKey(network))) {
    const message = `No payout key is set for ${network}, so it can't be sent automatically. Add the key on the Wallet page, or send it by hand from there.`;
    await note(id, message);
    return { sent: false, reason: 'no_key', message };
  }
  if (amount > BigInt(env.AUTO_SEND_MAX_CENTS)) {
    const message = `${usd(amount)} is over the automatic limit of ${usd(BigInt(env.AUTO_SEND_MAX_CENTS))} per withdrawal. Send it by hand from the Wallet page.`;
    await note(id, message);
    return { sent: false, reason: 'over_limit', message };
  }
  if ((await sentToday(network)) + amount > BigInt(env.AUTO_SEND_DAILY_CENTS)) {
    const message = `Sending this would pass the ${usd(BigInt(env.AUTO_SEND_DAILY_CENTS))} automatic limit for 24 hours on ${network}. Send it by hand from the Wallet page.`;
    await note(id, message);
    return { sent: false, reason: 'over_limit', message };
  }

  // 1. Lock
  const claimed = await prisma.cryptoWithdrawal.updateMany({
    where: { id, state: 'approved', txHash: null, OR: [{ signingAt: null }, { signingAt: { lt: new Date(Date.now() - SEND_LOCK_MS) } }] },
    data: { signingById: by, signingAt: new Date(), chainNote: null },
  });
  if (claimed.count !== 1) return { sent: false, reason: 'not_approved', message: 'Someone else is sending this one right now.' };

  try {
    return await withPayoutKey(network, async (key) => {
      const from = a.addressOf(key);
      const wallet = (await prisma.treasuryWallet.findMany({ where: { network, kind: 'payout', status: 'active' } })).find((x) => a.sameAddress(x.address, from));
      if (!wallet) {
        const message = `The payout key's address (${from}) is not the active payout wallet on the Wallet page, so nothing was sent. Add its key there first.`;
        await note(id, message);
        return { sent: false, reason: 'no_wallet', message } as const;
      }
      // 2. Sign, 3. txHash age DB-te, tarpor broadcast
      let signed;
      try {
        signed = await a.signTransfer(key, w.address, centsToUnits(a, amount));
      } catch (err) {
        const message = `Could not prepare the transfer: ${err instanceof Error ? err.message : 'unknown error'}. Nothing was sent.`.slice(0, 300);
        await note(id, message);
        return { sent: false, reason: 'refused', message } as const;
      }
      const marked = await prisma.cryptoWithdrawal.updateMany({
        where: { id, state: 'approved', txHash: null, signingById: by },
        data: { state: 'sent', txHash: signed.txHash, fromAddress: wallet.address, broadcastAt: new Date(), providerRef: `auto:${signed.txHash}`, chainSeenAt: null },
      });
      if (marked.count !== 1) return { sent: false, reason: 'not_approved', message: 'This withdrawal changed while it was being sent. Nothing was sent.' } as const;
      await prisma.walletTransaction.updateMany({
        where: { withdrawalId: id, type: { in: ['withdrawal', 'network_fee'] } },
        data: { txHash: signed.txHash, explorerUrl: a.explorerUrl(signed.txHash) },
      });
      try {
        await signed.broadcast();
      } catch (err) {
        if (err instanceof BroadcastRefused) {
          // Chain nilo na: kichu jay ni, abar approved
          const message = `The ${network} network refused the transfer (${err.message}). No USDT left the wallet. Check the ${a.gasSymbol} balance, then send again.`;
          await prisma.cryptoWithdrawal.updateMany({
            where: { id, state: 'sent', txHash: signed.txHash },
            data: { state: 'approved', txHash: null, broadcastAt: null, fromAddress: null, providerRef: null, signingAt: null, signingById: null, chainNote: message, chainSeenAt: null },
          });
          await prisma.walletTransaction.updateMany({ where: { withdrawalId: id, txHash: signed.txHash }, data: { txHash: null, explorerUrl: null } });
          publish([audience.staff], 'wallet');
          await mailAdmins(`Withdrawal ${w.reference} was not sent`, message);
          return { sent: false, reason: 'refused', message } as const;
        }
        // Ojana (timeout): hoyto gechhe. `sent` thake; watcher chain dekhe completed ba abar approved kore
        logger.error({ err, withdrawalId: id, txHash: signed.txHash }, 'broadcast result unknown: the watcher will check the chain');
        const message = 'The network did not answer in time. It may still go through: the Wallet page updates by itself once the chain shows it.';
        return { sent: false, reason: 'unknown', message } as const;
      }
      publish([audience.staff], 'wallet');
      logger.info({ withdrawalId: id, network, txHash: signed.txHash }, 'withdrawal sent by the server');
      return { sent: true, txHash: signed.txHash } as const;
    });
  } catch (err) {
    // Key khola gelo na ityadi: kichu jay ni
    logger.error({ err: err instanceof Error ? err.message : err, withdrawalId: id }, 'auto send failed before signing');
    const message = 'The payout key could not be opened on the server. Nothing was sent. Check WALLET_MASTER_KEY and the payout key.';
    await note(id, message);
    return { sent: false, reason: 'no_key', message };
  }
}
