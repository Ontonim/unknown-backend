/**
 * Chain watcher (CRYPTO_PROVIDER=chain): protita tick-e amader protita wallet-er (TRC20 ar BEP20) PAKA USDT asha/jaoa pore.
 *
 *  - asha: deposit request-er sathe mille investor-er Available-e (Submit na korle-o); age-i Submit-e jom hole "deposit";
 *    na mille "unmatched" (admin hate melay, A85). Amader-i onno wallet theke asha = "internal".
 *    Payout wallet-e (Reserve fund) bairer theke asha = admin-er taka, nijei khatay ("reserve").
 *  - jaoa: withdraw-er TXID (server pathiyeche ba admin hate) chain-e mile (ei address, ei poriman) tobe-i completed.
 *    Kono withdraw-er sathe na mela jaoa = "unknown": Wallet page-e lal shotorko.
 *  - "sent" withdraw chain-e fail korle (gas shesh) abar "approved": admin-ke bola.
 *  - balance (USDT, TRX/BNB) cache; notun address 24 ghonta por chalu.
 *
 * Protita transfer `treasury_transfers`-e unique: ek-i jinish dubar kaj kore na, tai dui server ek shathe chalaleo thik.
 */
import { Prisma, type CryptoWithdrawal, type TreasuryWallet } from '@prisma/client';
import { asJob, prisma } from '../../lib/prisma';
import { logger } from '../../lib/logger';
import { mapLimit } from '../../lib/concurrency';
import { audience, withLive } from '../../lib/live';
import { env } from '../../config/env';
import { mailAdmins } from '../staff/core';
import { finishWithdrawal } from '../investor-wallet/withdrawals';
import { adapterFor, centsToUnits, chainOn, coinOf, unitsToCents, unitsToExactCents, type ChainAdapter } from './index';
import { chainKeyOf, claimants, creditRequest, expireRequests, findRequests, ASSET } from './deposits';
import { bookTopUp } from './reserve';
import { chainMismatch } from './stamp';
import type { ChainTransfer } from './types';

const IDLE_SCAN_MS = 2 * 60_000;
const BALANCE_EVERY_MS = 60_000;
/** Broadcast-er por eto shomoy chain-e na pele admin-ke bola */
const MISSING_AFTER_MS = 30 * 60_000;
/** Prothom scan: wallet toiri-r eto age theke */
const FIRST_SCAN_BACK_MS = 3_600_000;
/** Ek shathe koyta wallet/withdraw-er RPC (job pool-e 3 connection) */
const CHAIN_CONCURRENCY = 3;

const lastInScan = new Map<string, number>();
const lastOutScan = new Map<string, number>();
let lastBalances = 0;

export const receive = (w: Pick<CryptoWithdrawal, 'amountCents' | 'feeCents' | 'networkFeeCents'>) => w.amountCents - w.feeCents - w.networkFeeCents;

const isDuplicate = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/** Transfer-ta ekbar-i: unique row age, tarpor kaj, shob ek transaction-e */
async function once(
  wallet: TreasuryWallet,
  a: ChainAdapter,
  direction: 'in' | 'out',
  t: ChainTransfer,
  work: (tx: Prisma.TransactionClient) => Promise<{ kind: string; refId?: string | null }>,
) {
  try {
    await withLive('wallet', [audience.staff], () =>
      prisma.$transaction(async (tx) => {
        const row = await tx.treasuryTransfer.create({
          data: {
            walletId: wallet.id,
            direction,
            txHash: t.txHash,
            fromAddress: t.from,
            toAddress: t.to,
            units: t.units.toString(),
            amountCents: unitsToCents(a, t.units),
            blockAt: t.blockAt,
            kind: 'pending',
          },
        });
        const { kind, refId } = await work(tx);
        await tx.treasuryTransfer.update({ where: { id: row.id }, data: { kind, refId: refId ?? null } });
        await tx.treasuryWallet.update({ where: { id: wallet.id }, data: { lastTransferAt: t.blockAt } });
      }),
      () => true,
    );
  } catch (e) {
    if (!isDuplicate(e)) throw e;
  }
}

async function incoming(wallet: TreasuryWallet, a: ChainAdapter, t: ChainTransfer, ours: Set<string>) {
  await once(wallet, a, 'in', t, async (tx) => {
    if (ours.has(t.from.toLowerCase())) return { kind: 'internal' };
    // Investor Submit-e age-i jom hoyeche
    const credited = await tx.walletTransaction.findUnique({ where: { chainKey: chainKeyOf(wallet.network, t) }, select: { id: true } });
    if (credited) return { kind: 'deposit', refId: credited.id };
    // Admin TXID diye reserve-e jog koreche (chain/reserve.ts)
    const reserve = await tx.platformLedgerEntry.findFirst({ where: { type: 'reserve_top_up', reference: chainKeyOf(wallet.network, t) }, select: { id: true } });
    if (reserve) return { kind: 'reserve', refId: reserve.id };
    const exact = unitsToExactCents(a, t.units);
    const requests = exact !== null && wallet.kind !== 'cold' ? await findRequests(tx, wallet.id, exact, t.blockAt) : [];
    if (requests.length === 1) {
      const id = await creditRequest(tx, requests[0]!, t, a);
      if (id) return { kind: 'deposit', refId: id };
    }
    if (wallet.kind === 'payout') {
      if (unitsToCents(a, t.units) === 0n) return { kind: 'dust' }; // 0 USDT-r spam transfer
      // Age deposit address chilo, kono investor-er request oi shomoye khola: admin dekhuk
      const asked = await tx.tronDepositRequest.count({ where: { walletId: wallet.id, createdAt: { lte: t.blockAt }, expiresAt: { gte: new Date(t.blockAt.getTime() - 30 * 60_000) } } });
      if (!asked) return { kind: 'reserve', refId: await bookTopUp(tx, wallet, a, t) };
    }
    // Ek-i address + poriman + shomoy-e onek jon: ke pathalo bola jay na, admin dekhe
    const claimNote = requests.length > 1 ? `Same address, amount and time for several deposits: ${claimants(requests)}. Check who really sent it.` : null;
    // Admin hate melabe (A85)
    await tx.unmatchedDeposit.createMany({
      data: [{
        chainKey: chainKeyOf(wallet.network, t),
        status: 'unmatched',
        asset: ASSET,
        network: wallet.network,
        address: t.to,
        txHash: t.txHash,
        onChainAmount: coinOf(a, t.units),
        amountCents: unitsToCents(a, t.units),
        provider: 'chain',
        paymentId: t.txHash,
        ...(claimNote ? { claimNote } : {}),
      }],
      skipDuplicates: true,
    });
    logger.warn({ network: wallet.network, txHash: t.txHash, to: t.to, amount: coinOf(a, t.units) }, 'deposit did not match a request');
    return { kind: 'unmatched' };
  });
}

/** Chain-er transfer withdraw-er sathe hubohu mele: ei address, ei poriman */
const fits = (a: ChainAdapter, w: CryptoWithdrawal, t: ChainTransfer) => a.sameAddress(w.address, t.to) && centsToUnits(a, receive(w)) === t.units;

async function complete(tx: Prisma.TransactionClient, a: ChainAdapter, w: CryptoWithdrawal, t: ChainTransfer) {
  const chain = { txHash: t.txHash, explorerUrl: a.explorerUrl(t.txHash) };
  await tx.walletTransaction.updateMany({ where: { withdrawalId: w.id, type: { in: ['withdrawal', 'network_fee'] } }, data: chain });
  return finishWithdrawal(tx, w, ['approved', 'sent'], 'completed', { txHash: t.txHash, fromAddress: t.from, chainNote: null });
}

async function outgoing(wallet: TreasuryWallet, a: ChainAdapter, t: ChainTransfer, ours: Set<string>) {
  await once(wallet, a, 'out', t, async (tx) => {
    if (ours.has(t.to.toLowerCase())) return { kind: 'internal' };
    const byHash = await tx.cryptoWithdrawal.findUnique({ where: { txHash: t.txHash } });
    if (byHash) {
      if (fits(a, byHash, t) && (await complete(tx, a, byHash, t))) return { kind: 'withdrawal', refId: byHash.id };
      if (!fits(a, byHash, t)) {
        const note = `On chain this paid ${coinOf(a, t.units)} USDT to ${t.to}, not what the withdrawal asked for. Check it on the explorer.`;
        await tx.cryptoWithdrawal.update({ where: { id: byHash.id }, data: { chainNote: note } });
        logger.error({ withdrawalId: byHash.id, txHash: t.txHash }, 'withdrawal does not match the chain');
      }
      return { kind: 'unknown', refId: byHash.id };
    }
    // TXID server-e pouchay ni (hate pathano, crash): address ar poriman diye khuji
    const candidates = await tx.cryptoWithdrawal.findMany({ where: { state: { in: ['approved', 'sent'] }, network: wallet.network, txHash: null } });
    const matching = candidates.filter((w) => fits(a, w, t));
    if (matching.length === 1 && (await complete(tx, a, matching[0]!, t))) return { kind: 'withdrawal', refId: matching[0]!.id };
    logger.error({ network: wallet.network, txHash: t.txHash, from: t.from, to: t.to, amount: coinOf(a, t.units) }, 'USDT left a hot wallet without a matching withdrawal');
    return { kind: 'unknown' };
  });
}

async function scan(wallet: TreasuryWallet, direction: 'in' | 'out', ours: Set<string>) {
  const a = adapterFor(wallet.network);
  const field = direction === 'in' ? 'scanInFromMs' : 'scanOutFromMs';
  const { transfers, next } = await a.transfers(wallet.address, direction, wallet[field], new Date(wallet.createdAt.getTime() - FIRST_SCAN_BACK_MS));
  for (const t of transfers) {
    if (direction === 'in' && !a.sameAddress(t.to, wallet.address)) continue;
    if (direction === 'out' && !a.sameAddress(t.from, wallet.address)) continue;
    await (direction === 'in' ? incoming(wallet, a, t, ours) : outgoing(wallet, a, t, ours));
  }
  if (next !== null) await prisma.treasuryWallet.update({ where: { id: wallet.id }, data: { [field]: next } });
}

/**
 * "sent" withdraw chain-e ki holo. Safol hole `chainSeenAt` (leavingCents ar RPC kore na, ar eta abar dekhte hoy na);
 * fail hole (gas shesh hole USDT jay na) 2 minute por abar "approved".
 */
async function checkSent() {
  const sent = await prisma.cryptoWithdrawal.findMany({
    where: { state: 'sent', txHash: { not: null }, chainSeenAt: null },
    orderBy: { broadcastAt: 'asc' },
    take: 20,
  });
  await mapLimit(sent, CHAIN_CONCURRENCY, checkOne);
}

async function checkOne(w: CryptoWithdrawal) {
  const a = adapterFor(w.network);
  const result = await a.outcome(w.txHash!).catch((err: unknown) => {
    logger.warn({ err: err instanceof Error ? err.message : 'failed', withdrawalId: w.id }, 'send outcome read failed: next tick tries again');
    return undefined;
  });
  if (result === undefined) return;
  const settled = !!w.broadcastAt && Date.now() - w.broadcastAt.getTime() >= 2 * 60_000;
  if (result?.success) {
    await prisma.cryptoWithdrawal.updateMany({ where: { id: w.id, state: 'sent', txHash: w.txHash }, data: { chainSeenAt: new Date() } });
    return;
  }
  if (!settled) return;
  if (result) {
    const note = `The last send failed on chain (${result.reason ?? 'failed'}). No USDT left the wallet. Check the ${a.gasSymbol} balance, then send again.`;
    const back = await withLive('wallet', [audience.staff], () =>
      prisma.cryptoWithdrawal.updateMany({
        where: { id: w.id, state: 'sent', txHash: w.txHash },
        data: { state: 'approved', txHash: null, broadcastAt: null, signingAt: null, signingById: null, providerRef: null, chainNote: note, chainSeenAt: null },
      }),
      (r) => r.count > 0,
    );
    if (back.count) await mailAdmins(`Withdrawal ${w.reference} failed on chain`, `${note}\n\nIt is back in "approved". Open the Wallet page to send it again.`);
    logger.warn({ withdrawalId: w.id, txHash: w.txHash, reason: result.reason }, 'withdrawal failed on chain: back to approved');
  } else if (Date.now() - w.broadcastAt!.getTime() > MISSING_AFTER_MS && !w.chainNote) {
    await prisma.cryptoWithdrawal.update({
      where: { id: w.id },
      data: { chainNote: 'Not found on chain 30 minutes after it was sent. Look it up on the explorer before sending again.' },
    });
  }
}

async function activateDue() {
  const due = await prisma.treasuryWallet.findMany({ where: { status: 'pending', activatesAt: { lte: new Date() } } });
  for (const w of due) {
    const done = await prisma.treasuryWallet.updateMany({ where: { id: w.id, status: 'pending' }, data: { status: 'active' } });
    if (done.count === 1) {
      await mailAdmins(
        `Wallet ${w.label} is now active`,
        `The ${w.network} ${w.kind} wallet ${w.label} (${w.address}) finished its 24-hour wait and is now active.${w.kind === 'hot' ? ' Investors can now be shown this address.' : ''}`,
      );
    }
  }
}

async function refreshBalances(wallets: TreasuryWallet[]) {
  await mapLimit(wallets, CHAIN_CONCURRENCY, async (w) => {
    try {
      const b = await adapterFor(w.network).balances(w.address);
      await prisma.treasuryWallet.update({
        where: { id: w.id },
        data: { usdtUnits: b.usdtUnits.toString(), gasUnits: b.gasUnits.toString(), balanceAt: new Date() },
      });
    } catch (err) {
      logger.warn({ err, wallet: w.label }, 'balance read failed');
    }
  });
}

export async function chainTick(now = Date.now()) {
  if (await chainMismatch()) return; // onno network-er DB: kichu chhui na
  await activateDue();
  await expireRequests();
  const wallets = await prisma.treasuryWallet.findMany({ orderBy: { createdAt: 'asc' } });
  if (!wallets.length) return;
  const ours = new Set(wallets.map((w) => w.address.toLowerCase()));
  const busy = new Set(
    (await prisma.tronDepositRequest.findMany({
      where: { status: { in: ['open', 'expired'] }, expiresAt: { gt: new Date(now - 30 * 60_000) } },
      select: { walletId: true },
      distinct: ['walletId'],
    })).map((r) => r.walletId),
  );
  const sendingOn = new Set((await prisma.cryptoWithdrawal.findMany({ where: { state: { in: ['approved', 'sent'] } }, select: { network: true }, distinct: ['network'] })).map((r) => r.network));

  // Wallet gula ek shathe CHAIN_CONCURRENCY ta (RPC-r opekkha-i beshi): tick O(W × RPC) theke O(W / 3 × RPC)
  const live = wallets.filter((x) => x.status !== 'disabled' || (x.disabledAt && now - x.disabledAt.getTime() < 7 * 86_400_000));
  await mapLimit(live, CHAIN_CONCURRENCY, async (w) => {
    try {
      if (busy.has(w.id) || now - (lastInScan.get(w.id) ?? 0) >= IDLE_SCAN_MS) {
        await scan(w, 'in', ours);
        lastInScan.set(w.id, now);
      }
      if ((sendingOn.has(w.network) && w.kind !== 'cold') || now - (lastOutScan.get(w.id) ?? 0) >= IDLE_SCAN_MS) {
        await scan(await prisma.treasuryWallet.findUniqueOrThrow({ where: { id: w.id } }), 'out', ours);
        lastOutScan.set(w.id, now);
      }
    } catch (err) {
      logger.warn({ err, wallet: w.label, network: w.network }, 'chain scan failed: next tick tries again');
    }
  });
  await checkSent().catch((err) => logger.warn({ err }, 'sent check failed'));
  if (now - lastBalances >= BALANCE_EVERY_MS) {
    lastBalances = now;
    await refreshBalances(wallets);
  }
}

let timer: NodeJS.Timeout | null = null;
let running = false;

export function startChainWatcher() {
  if (timer || !chainOn()) return;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await asJob(() => chainTick());
    } catch (err) {
      logger.error({ err }, 'chain watcher tick failed');
    } finally {
      running = false;
    }
  };
  void run();
  timer = setInterval(() => void run(), env.TRON_WATCH_INTERVAL_SEC * 1000);
  timer.unref();
  logger.info(`chain watcher: Tron ${env.TRON_NETWORK}, BSC ${env.BSC_NETWORK}, every ${env.TRON_WATCH_INTERVAL_SEC}s`);
}

export function stopChainWatcher() {
  if (timer) clearInterval(timer);
  timer = null;
}
