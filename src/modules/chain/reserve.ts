/**
 * Reserve-e taka jog (A117): admin nijer wallet theke amader kono treasury
 * address-e USDT pathay, tarpor TXID dey. Server chain-e dekhe (USDT, amader
 * address-e, paka, age kaje lage ni), tarpor-i ledger-e reserve_top_up lekhe.
 * TXID chara reserve bare na: tai reserve shob shomoy wallet-e ashole ja ache
 * tar sathe mele.
 */
import type { Prisma, TreasuryWallet } from '@prisma/client';
import { audit } from '../../lib/audit';
import { OUTSIDE, RESERVE } from '../invest/ledger';
import { ApiError } from '../vestora/core/errors';
import { adapterFor, unitsToCents, type ChainAdapter } from './index';
import { chainKeyOf } from './deposits';
import { chainMismatch } from './stamp';
import type { ChainTransfer, TxLookup } from './types';

export type ReserveTx = { network: string; txHash: string; chainKey: string; cents: bigint; to: string; from: string; walletLabel: string };

const NAME: Record<string, string> = { TRC20: 'TRON', BEP20: 'BEP-20' };

/** Kon transfer-ta reserve-er: amader address-e, bairer address theke. Na hole keno na (pure, test kora jay) */
export function pickReserveTransfer(
  found: TxLookup,
  a: ChainAdapter,
  wallets: Pick<TreasuryWallet, 'address' | 'label'>[],
): { ok: true; transfer: ChainTransfer; walletLabel: string } | { ok: false; code: string; message: string } {
  const name = NAME[a.network] ?? a.network;
  if (found.state === 'not_found') return { ok: false, code: 'tx_not_found', message: `This transaction isn't on the ${name} chain. Check the TXID and the network.` };
  if (found.state === 'pending') return { ok: false, code: 'tx_pending', message: 'The transaction is still waiting for confirmations. Try again in a minute.' };
  if (found.state === 'failed') return { ok: false, code: 'tx_failed', message: `This transaction failed on the chain${found.reason ? ` (${found.reason})` : ''}: no USDT was sent.` };
  const mine = (addr: string) => wallets.find((w) => a.sameAddress(w.address, addr));
  const into = found.transfers.filter((t) => mine(t.to) && !mine(t.from));
  if (!into.length) {
    const internal = found.transfers.some((t) => mine(t.to) && mine(t.from));
    return internal
      ? { ok: false, code: 'internal_transfer', message: 'This moved USDT between our own wallets: it adds nothing to the reserve.' }
      : { ok: false, code: 'not_ours', message: `This transaction didn't send USDT to any of our ${name} addresses on the Wallet page.` };
  }
  if (into.length > 1) return { ok: false, code: 'many_transfers', message: 'This transaction sent USDT to more than one of our addresses. Add it by hand with a reference.' };
  return { ok: true, transfer: into[0], walletLabel: mine(into[0].to)!.label };
}

/** TXID theke reserve-er transfer, chain-e live dekhe. Network call: transaction-er baire chalao */
export async function verifyReserveTx(tx: Prisma.TransactionClient, network: string, txText: string): Promise<ReserveTx> {
  const wrongChain = await chainMismatch();
  if (wrongChain) throw new ApiError(409, 'wrong_chain', wrongChain);
  const a = adapterFor(network);
  const name = NAME[network] ?? network;
  const hash = a.normalizeTx(txText);
  if (!hash) throw new ApiError(422, 'invalid_tx', `That is not a ${name} transaction ID.`, { fields: { txHash: `That is not a ${name} transaction ID.` } });
  const wallets = await tx.treasuryWallet.findMany({ where: { network }, select: { address: true, label: true } });
  let found: TxLookup;
  try {
    found = await a.lookup(hash);
  } catch {
    throw new ApiError(503, 'chain_unavailable', `We can't reach the ${name} chain right now. Try again in a minute.`);
  }
  const pick = pickReserveTransfer(found, a, wallets);
  if (!pick.ok) throw new ApiError(422, pick.code, pick.message, { fields: { txHash: pick.message } });
  const t = pick.transfer;
  return { network, txHash: t.txHash, chainKey: chainKeyOf(network, t), cents: unitsToCents(a, t.units), to: t.to, from: t.from, walletLabel: pick.walletLabel };
}

/**
 * Lock-er bhitore: ei transfer age kaje lage ni to (investor-er deposit, ba
 * age-r reserve). Watcher "unmatched" kore rakhle, seta reserve-e chole jay.
 */
export async function claimReserveTx(tx: Prisma.TransactionClient, r: ReserveTx) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${r.chainKey}))`;
  const credited = await tx.walletTransaction.findUnique({ where: { chainKey: r.chainKey }, select: { id: true } });
  const before = await tx.platformLedgerEntry.findFirst({ where: { type: 'reserve_top_up', reference: r.chainKey }, select: { id: true } });
  const unmatched = await tx.unmatchedDeposit.findUnique({ where: { chainKey: r.chainKey } });
  if (credited || before || (unmatched?.matchedTxId && !unmatched.matchedTxId.startsWith('reserve'))) {
    throw new ApiError(409, 'tx_used', 'This transaction was already added: to an investor\'s deposit or to the reserve.', { fields: { txHash: 'This transaction was already added.' } });
  }
  return unmatched;
}

/**
 * Payout wallet-e bairer theke asha USDT = admin-er deya taka: TXID chharai khatay. Ei address investor-ke kokhono dekhano
 * hoy na. Age-i lekha thakle (Treasury page-e TXID diye) abar lekhe na.
 */
export async function bookTopUp(tx: Prisma.TransactionClient, wallet: Pick<TreasuryWallet, 'network' | 'label'>, a: ChainAdapter, t: ChainTransfer): Promise<string> {
  const chainKey = chainKeyOf(wallet.network, t);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${chainKey}))`;
  const before = await tx.platformLedgerEntry.findFirst({ where: { type: 'reserve_top_up', reference: chainKey }, select: { id: true } });
  if (before) return before.id;
  const row = await tx.platformLedgerEntry.create({
    data: {
      type: 'reserve_top_up', fromAccount: OUTSIDE, toAccount: RESERVE, amountCents: unitsToCents(a, t.units), reference: chainKey,
      note: 'Arrived in the payout wallet',
      meta: { network: wallet.network, txHash: t.txHash, from: t.from, to: t.to, wallet: wallet.label, auto: true },
    },
  });
  await audit(tx, { action: 'treasury.reserve_top_up', entity: 'PlatformLedgerEntry', entityId: row.id, actorKind: 'system', actorName: 'Chain watcher', entityLabel: `${wallet.label}: ${t.txHash}` });
  return row.id;
}

/** Ledger-e lekha hole: unmatched list theke shoriye dao */
export async function markReserveUnmatched(tx: Prisma.TransactionClient, chainKey: string, entryId: string) {
  await tx.unmatchedDeposit.updateMany({ where: { chainKey, matchedTxId: null }, data: { matchedTxId: `reserve:${entryId}`, status: 'reserve' } });
}
