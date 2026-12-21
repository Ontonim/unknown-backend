/**
 * Admin Wallet page (`/api/admin/treasury-wallets`): TRC20 ar BEP20 USDT. Private key shudhu ek jaygay ashe:
 * `PUT /payout-key/:network` (2-step code), shathe shathe encrypt hoye DB-te (chain/keys.ts). Kono answer, audit,
 * email ba log-e key jay na, shudhu address.
 *
 *  - Dui dhoroner wallet (WALLET_PLAN.md):
 *      `hot`    = deposit wallet: shudhu address, investor ekhane pathay, ek network-e 50-ta porjonto, alada kore pause.
 *      `payout` = Reserve fund: private key theke toiri, ek network-e ekta, withdraw ekhan theke jay. Investor-ke dekhay na.
 *      (`cold`  = offline joma.)
 *  - Dhukte authenticator code (`POST /unlock`), 10 minute; tarpor `Wallet-Token` header.
 *  - Address jog / bondho: abar 2-step code (Step-Up-Token), karon, audit, shob admin-ke email.
 *    Notun address shathe shathe chalu (admin ek jon). Kokhono taka ba request ashe ni emon address mucha jay, baki bondho.
 *  - Withdraw: approve-e server nije pathay (chain/payout.ts). Na parle (shima, key nai, gas kom) ekhane "Send again"
 *    (`auto-send`), ba hate: Tron-e TronLink (`sign-start`), ba je kono wallet theke pathiye TXID (`broadcast`).
 *    Completed hoy watcher chain-e milie dekhle.
 */
import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import type { CryptoWithdrawal, TreasuryWallet } from '@prisma/client';
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { centsToNumber } from '../../lib/cents';
import { audience, publish } from '../../lib/live';
import { env } from '../../config/env';
import { ApiError, notFoundError, parse } from '../vestora/core/errors';
import { iso, newToken, sha256 } from '../vestora/core/format';
import { usd } from '../investor-wallet/chain';
import { checkCode } from '../staff/auth';
import { mailAdmins, permit, reasonField, record, stepUp } from '../staff/core';
import { accountNets } from '../staff/treasury';
import { EXPENSES, OUTSIDE } from '../invest/ledger';
import { FEE_LIMIT_SUN, TRON, tronNetwork, usdtContract } from './client';
import { telegramRouter, telegramStatus } from '../telegram/routes';
import { adapterFor, centsToUnits, unitsToCents } from '../chain';
import { BSC, bscUsdt } from '../chain/bsc';
import { masterReady, payoutKeyInfo, payoutKeyRow, savePayoutKey } from '../chain/keys';
import { chainMismatch } from '../chain/stamp';
import { autoSend, leavingCents, payoutWallet } from '../chain/payout';
import { networkSetting } from '../investor-wallet/core';
import { CHAIN_NETWORKS, isChainNetwork, type ChainNetwork } from '../chain/types';

export const UNLOCK_MS = 10 * 60_000;
/** Ek admin sign shuru korle onno keu 10 minute pathate pare na: dubar taka jay na */
const SIGN_LOCK_MS = 10 * 60_000;
const HOT_DAYS = 3;
/** Ek network-e eto-ti hot address porjonto (deposit-e random) */
const MAX_HOT_PER_NETWORK = 50;

/* ---------------------------------- unlock --------------------------------- */

const unlockTries = new Map<string, number>();

const locked = () => new ApiError(403, 'wallet_locked', 'Enter your authenticator code to open the Wallet page.');

export const walletUnlocked: RequestHandler = async (req, _res, next) => {
  const token = req.get('wallet-token');
  if (!token) throw locked();
  const found = await prisma.staffSession.findFirst({
    where: { id: req.staff!.sessionId, walletUnlockHash: sha256(token), walletUnlockExpiresAt: { gt: new Date() } },
    select: { id: true },
  });
  if (!found) throw locked();
  next();
};

/* ----------------------------------- DTO ----------------------------------- */

const units = (s: string | null) => (s && /^\d+$/.test(s) ? BigInt(s) : 0n);

function effectiveStatus(w: TreasuryWallet, now = Date.now()) {
  if (w.status === 'pending' && w.activatesAt.getTime() <= now) return 'active';
  return w.status;
}

async function staffNames(ids: (string | null | undefined)[]) {
  const rows = await prisma.staffUser.findMany({ where: { id: { in: ids.filter((x): x is string => !!x) } }, select: { id: true, name: true } });
  return new Map(rows.map((r) => [r.id, r.name]));
}

const gasNumber = (w: TreasuryWallet) => {
  if (w.gasUnits === null) return null;
  const perCoin = w.network === 'BEP20' ? 10n ** 18n : 1_000_000n;
  return Number((units(w.gasUnits) * 10_000n) / perCoin) / 10_000;
};
// Server shudhu payout wallet theke pathay: gas shudhu sekhane lage
const lowGas = (w: TreasuryWallet) => w.kind === 'payout' && w.gasUnits !== null && units(w.gasUnits) < adapterFor(w.network).lowGasUnits;

const toWallet = (w: TreasuryWallet, names: Map<string, string>, openRequests: number) => ({
  id: w.id,
  label: w.label,
  network: w.network,
  address: w.address,
  kind: w.kind,
  status: effectiveStatus(w),
  depositsOn: w.depositsOn,
  activatesAt: iso(w.activatesAt),
  addedBy: names.get(w.addedById) ?? null,
  addReason: w.addReason,
  disabledAt: w.disabledAt && iso(w.disabledAt),
  disabledBy: w.disabledById ? (names.get(w.disabledById) ?? null) : null,
  disableReason: w.disableReason,
  usdtCents: w.usdtUnits === null ? null : centsToNumber(unitsToCents(adapterFor(w.network), units(w.usdtUnits))),
  gas: gasNumber(w),
  gasSymbol: adapterFor(w.network).gasSymbol,
  lowGas: lowGas(w),
  // Purono dashboard-er jonno (Tron)
  trx: w.network === 'TRC20' ? gasNumber(w) : null,
  lowTrx: w.network === 'TRC20' && lowGas(w),
  balanceAt: w.balanceAt && iso(w.balanceAt),
  lastTransferAt: w.lastTransferAt && iso(w.lastTransferAt),
  openRequests,
  createdAt: iso(w.createdAt),
});

const receive = (w: CryptoWithdrawal) => w.amountCents - w.feeCents - w.networkFeeCents;

const toPending = (w: CryptoWithdrawal & { user: { username: string; kycCheck: { fullName: string | null } | null } }, names: Map<string, string>) => ({
  id: w.id,
  reference: w.reference,
  state: w.state,
  investor: { id: w.userId, name: w.user.kycCheck?.fullName ?? w.user.username },
  network: w.network,
  auto: !!w.providerRef?.startsWith('auto:'),
  to: w.address,
  receiveCents: centsToNumber(receive(w)),
  approvedAt: w.decidedAt && iso(w.decidedAt),
  approvedBy: w.decidedById ? (names.get(w.decidedById) ?? null) : null,
  signingBy: w.signingById && w.signingAt && Date.now() - w.signingAt.getTime() < SIGN_LOCK_MS ? (names.get(w.signingById) ?? null) : null,
  txHash: w.txHash,
  explorerUrl: w.txHash ? adapterFor(w.network).explorerUrl(w.txHash) : null,
  fromAddress: w.fromAddress,
  broadcastAt: w.broadcastAt && iso(w.broadcastAt),
  chainNote: w.chainNote,
});

type Alert = { code: string; level: 'info' | 'warning' | 'alert'; message: string };

/* ---------------------------------- router --------------------------------- */

export const adminTreasuryWalletsRouter = Router(); // /api/admin/treasury-wallets
adminTreasuryWalletsRouter.use(permit('wallet.manage'));

// Authenticator code -> 10 minute-er token (ei session-er)
adminTreasuryWalletsRouter.post('/unlock', async (req: Request, res) => {
  const { code } = parse(z.object({ code: z.string().trim().max(12) }), req.body);
  const s = req.staff!;
  if (!checkCode(s, code)) {
    const tries = (unlockTries.get(s.sessionId) ?? 0) + 1;
    unlockTries.set(s.sessionId, tries);
    if (tries >= 5) {
      unlockTries.delete(s.sessionId);
      await prisma.staffSession.update({ where: { id: s.sessionId }, data: { revokedAt: new Date() } });
    }
    throw new ApiError(401, 'invalid_code', 'That code is wrong.', { attemptsLeft: Math.max(0, 5 - tries) });
  }
  unlockTries.delete(s.sessionId);
  const token = `wlt_${newToken()}`;
  const expiresAt = new Date(Date.now() + UNLOCK_MS);
  await prisma.$transaction(async (tx) => {
    await tx.staffSession.update({ where: { id: s.sessionId }, data: { walletUnlockHash: sha256(token), walletUnlockExpiresAt: expiresAt } });
    await record(tx, req, { action: 'wallet.unlock', entity: 'TreasuryWallet', label: 'Wallet page opened' });
  });
  res.json({ walletToken: token, expiresAt: iso(expiresAt) });
});

adminTreasuryWalletsRouter.use(walletUnlocked);
adminTreasuryWalletsRouter.use('/telegram', telegramRouter);

// Shob kichu ek bare: wallet, balance, hisab melano, shotorko, sign-er opekkhay withdraw, sheshe dekha transfer
adminTreasuryWalletsRouter.get('/', async (req, res) => {
  const now = Date.now();
  const weekAgo = new Date(now - 7 * 86_400_000);
  const [wallets, openByWallet, waiting, transfers, nets, investorSums, sent7d, unmatched, unknownOut, asked, moves, settings] = await Promise.all([
    prisma.treasuryWallet.findMany({ orderBy: [{ kind: 'asc' }, { createdAt: 'asc' }] }),
    prisma.tronDepositRequest.groupBy({ by: ['walletId'], where: { status: 'open' }, _count: { _all: true } }),
    prisma.cryptoWithdrawal.findMany({
      where: { state: { in: ['approved', 'sent'] } },
      include: { user: { select: { username: true, kycCheck: { select: { fullName: true } } } } },
      orderBy: { decidedAt: 'asc' },
      take: 100,
    }),
    prisma.treasuryTransfer.findMany({ orderBy: [{ blockAt: 'desc' }, { id: 'desc' }], take: 30, include: { wallet: { select: { label: true, network: true } } } }),
    accountNets(),
    prisma.investorWallet.aggregate({ _sum: { availableCents: true, pendingCents: true } }),
    prisma.cryptoWithdrawal.aggregate({ where: { state: 'completed', decidedAt: { gte: weekAgo } }, _sum: { amountCents: true } }),
    prisma.unmatchedDeposit.count({ where: { matchedTxId: null, provider: { in: ['tron', 'chain'] } } }),
    prisma.treasuryTransfer.count({ where: { direction: 'out', kind: 'unknown', blockAt: { gte: weekAgo } } }),
    prisma.tronDepositRequest.groupBy({ by: ['walletId'], _count: { _all: true } }),
    prisma.treasuryTransfer.groupBy({ by: ['walletId', 'direction'], _sum: { amountCents: true }, _count: { _all: true } }),
    Promise.all(CHAIN_NETWORKS.map(async (n) => [n, await networkSetting('USDT', n)] as const)),
  ]);
  const names = await staffNames([...wallets.flatMap((w) => [w.addedById, w.disabledById]), ...waiting.flatMap((w) => [w.decidedById, w.signingById])]);
  const open = new Map(openByWallet.map((g) => [g.walletId, g._count._all]));

  const usdt = (kind: string) => wallets.filter((w) => w.kind === kind).reduce((n, w) => n + unitsToCents(adapterFor(w.network), units(w.usdtUnits)), 0n);
  const deposit = usdt('hot');
  const payoutHeld = wallets.filter((w) => w.kind === 'payout' && effectiveStatus(w) === 'active').reduce((x, w) => x + unitsToCents(adapterFor(w.network), units(w.usdtUnits)), 0n);
  const hot = deposit + usdt('payout');
  const cold = usdt('cold');
  const onChain = hot + cold;
  const used = new Map(asked.map((g) => [g.walletId, g._count._all]));
  const movesOf = (id: string) => moves.filter((m) => m.walletId === id);
  const extras = (w: TreasuryWallet) => ({
    receivedCents: centsToNumber(movesOf(w.id).find((m) => m.direction === 'in')?._sum.amountCents ?? 0n),
    canRemove: w.kind !== 'payout' && !used.get(w.id) && !movesOf(w.id).length && units(w.usdtUnits) === 0n,
  });
  const investorMoney = (investorSums._sum.availableCents ?? 0n) + (investorSums._sum.pendingCents ?? 0n);
  // Boi-er hisab: bairer theke asha - baire jaoa - khoroch
  const books = -((nets.get(OUTSIDE) ?? 0n) + (nets.get(EXPENSES) ?? 0n));
  const toSend = waiting.reduce((n, w) => n + receive(w), 0n);
  const review = await prisma.cryptoWithdrawal.findMany({ where: { state: { in: ['awaiting_review', 'on_hold'] }, confirmedAt: { not: null } } });
  const perDay = (sent7d._sum.amountCents ?? 0n) / 7n;
  const hotTarget = perDay * BigInt(HOT_DAYS);

  const alerts: Alert[] = [];
  const activeHot = wallets.filter((w) => w.kind === 'hot' && effectiveStatus(w) === 'active');
  const open2 = new Map(settings);
  for (const n of CHAIN_NETWORKS) {
    // Network-ta Settings-e bondho hole ba ekhono byabohar-i na hole shotorko na
    const taking = activeHot.filter((w) => w.network === n && w.depositsOn);
    if (!taking.length && open2.get(n)?.depositsOpen) {
      const paused = activeHot.some((w) => w.network === n);
      alerts.push({
        code: 'no_deposit_wallet',
        level: 'alert',
        message: paused ? `Every ${n} deposit wallet is paused: investors can't deposit on ${n}. Resume one.` : `There is no ${n} deposit wallet: investors can't deposit on ${n}. Add one, or close ${n} deposits in Settings.`,
      });
    }
  }
  const payout = await Promise.all(CHAIN_NETWORKS.map(payoutStatus));
  const wrongChain = await chainMismatch();
  if (wrongChain) alerts.push({ code: 'wrong_chain', level: 'alert', message: wrongChain });
  for (const p of payout) {
    if (!open2.get(p.network)?.withdrawalsOpen) continue;
    if (!p.onPage) alerts.push({ code: 'no_payout_key', level: 'warning', message: `There is no ${p.network} payout wallet: ${p.network} withdrawals can't be confirmed. Add its private key, or close ${p.network} withdrawals in Settings.` });
  }
  // Payout wallet-e koto kom: confirm hoye jay ni + opekkhay ache
  for (const n of CHAIN_NETWORKS) {
    const held = wallets.filter((w) => w.network === n && w.kind === 'payout' && effectiveStatus(w) === 'active').reduce((x, w) => x + unitsToCents(adapterFor(n), units(w.usdtUnits)), 0n);
    const ask = review.filter((w) => w.network === n);
    const need = ask.reduce((x, w) => x + receive(w), 0n) + (await leavingCents(n));
    if (payout.some((p) => p.network === n && p.onPage) && held < need) {
      alerts.push({ code: 'payout_short', level: 'warning', message: `The ${n} payout wallet holds ${usd(held)}, but the withdrawals waiting need ${usd(need)}. Add ${usd(need - held)} USDT.` });
    }
  }
  for (const w of wallets.filter((x) => effectiveStatus(x) === 'pending')) {
    alerts.push({
      code: 'wallet_pending',
      level: 'warning',
      message: `New ${w.kind} address "${w.label}" (${w.address}) added by ${names.get(w.addedById) ?? 'an admin'} turns on at ${iso(w.activatesAt)}. If nobody here added it, turn it off now.`,
    });
  }
  for (const w of wallets.filter((x) => effectiveStatus(x) === 'active' && lowGas(x))) {
    const sym = adapterFor(w.network).gasSymbol;
    alerts.push({ code: 'low_gas', level: 'warning', message: `${w.label} is low on ${sym}. Add ${sym}, or sending USDT from it will fail.` });
  }
  if (wallets.some((w) => w.balanceAt) && onChain < investorMoney) {
    alerts.push({ code: 'short_of_investors', level: 'alert', message: `The wallets hold less USDT than investors have in their wallets. Short by ${usd(investorMoney - onChain)}.` });
  }
  if (unknownOut) alerts.push({ code: 'unknown_out', level: 'alert', message: `${unknownOut} USDT ${unknownOut === 1 ? 'transfer' : 'transfers'} left a wallet this week without a matching withdrawal. Check them below.` });

  if (unmatched) alerts.push({ code: 'unmatched', level: 'warning', message: `${unmatched} ${unmatched === 1 ? 'deposit' : 'deposits'} arrived without a matching request. Match them on the Deposits page.` });

  res.json({
    network: tronNetwork(),
    usdtContract: usdtContract(),
    explorerBase: TRON[tronNetwork()].explorer,
    providerOn: env.CRYPTO_PROVIDER === 'tron' || env.CRYPTO_PROVIDER === 'chain',
    networks: [
      { network: 'TRC20', chain: tronNetwork(), usdtContract: usdtContract(), explorerBase: TRON[tronNetwork()].explorer },
      { network: 'BEP20', chain: env.BSC_NETWORK, usdtContract: bscUsdt(), explorerBase: BSC[env.BSC_NETWORK].explorer },
    ],
    payout,
    telegram: await telegramStatus(req.staff!.id),
    autoSendMaxCents: env.AUTO_SEND_MAX_CENTS,
    autoSendDailyCents: env.AUTO_SEND_DAILY_CENTS,
    wallets: wallets.map((w) => ({ ...toWallet(w, names, open.get(w.id) ?? 0), ...extras(w) })),
    totals: {
      hotCents: centsToNumber(hot),
      depositCents: centsToNumber(deposit),
      payoutCents: centsToNumber(payoutHeld),
      waitingCents: centsToNumber(review.reduce((x, w) => x + receive(w), 0n)),
      waitingCount: review.length,
      coldCents: centsToNumber(cold),
      onChainCents: centsToNumber(onChain),
      investorWalletsCents: centsToNumber(investorMoney),
      booksCents: centsToNumber(books),
      differenceCents: centsToNumber(onChain - books),
      toSendCents: centsToNumber(toSend),
      hotTargetCents: centsToNumber(hotTarget),
    },
    alerts,
    awaitingSignature: waiting.map((w) => toPending(w, names)),
    recentTransfers: transfers.map((t) => ({
      id: t.id,
      wallet: t.wallet.label,
      network: t.wallet.network,
      direction: t.direction,
      kind: t.kind,
      amountCents: centsToNumber(t.amountCents),
      from: t.fromAddress,
      to: t.toAddress,
      txHash: t.txHash,
      explorerUrl: adapterFor(t.wallet.network).explorerUrl(t.txHash),
      blockAt: iso(t.blockAt),
    })),
  });
});

/* -------------------------------- payout key ------------------------------- */

/** Ek network-er payout key: ache kina, kon address, kotha theke. Key kokhono na */
async function payoutStatus(network: ChainNetwork) {
  const a = adapterFor(network);
  const info = await payoutKeyInfo(network, a.addressOf);
  const wallet = await payoutWallet(network);
  return {
    network,
    keyLoaded: !!info,
    address: info?.address ?? null,
    onPage: !!wallet,
    walletLabel: wallet ? wallet.label : null,
    usdtCents: wallet && wallet.usdtUnits !== null ? centsToNumber(unitsToCents(a, units(wallet.usdtUnits))) : null,
    gas: wallet ? gasNumber(wallet) : null,
    gasSymbol: a.gasSymbol,
    lowGas: !!wallet && lowGas(wallet),
    source: info?.source ?? null,
    addedBy: info?.addedById ? ((await staffNames([info.addedById])).get(info.addedById) ?? null) : null,
    addedAt: info?.addedAt ?? null,
  };
}

const networkParam = z.object({ network: z.enum(CHAIN_NETWORKS) });
const NOT_A_KEY = 'That is not a private key. It has 64 letters and numbers (0-9, a-f), with or without 0x. Never enter your recovery words.';
const badKey = () => new ApiError(422, 'invalid_key', NOT_A_KEY, { fields: { privateKey: NOT_A_KEY } });

// Key rakha: 2-step code lage. Tar address nijei payout wallet (Reserve fund) hoy; ager ta bondho hoy (balance dekha jay)
adminTreasuryWalletsRouter.put('/payout-key/:network', stepUp, async (req, res) => {
  const { network } = parse(networkParam, req.params);
  const typed = (req.body as { privateKey?: unknown } | undefined)?.privateKey;
  const hex = typeof typed === 'string' ? typed.trim().replace(/^0x/i, '') : '';
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw badKey();
  if (!masterReady()) throw new ApiError(409, 'no_master_key', 'WALLET_MASTER_KEY is not set on the server, so a key can\'t be stored safely. Set it first.');
  const wrongChain = await chainMismatch();
  if (wrongChain) throw new ApiError(409, 'wrong_chain', wrongChain);

  const a = adapterFor(network);
  const key = `0x${hex.toLowerCase()}` as const;
  let address: string;
  try {
    address = a.addressOf(key);
  } catch {
    throw badKey(); // 64 hex, kintu curve-er baire (jemon shob 0)
  }
  const label = `Payout ${network === 'BEP20' ? 'BEP-20' : 'TRON'} ${address.slice(-4)}`; // key bodlale dui wallet-er naam jeno ek na hoy
  const reason = 'Its payout key was added on the Wallet page.';
  await prisma.$transaction(async (tx) => {
    const wallet = (await tx.treasuryWallet.findMany({ where: { network } })).find((w) => a.sameAddress(w.address, address));
    if (wallet && wallet.kind !== 'payout') {
      throw new ApiError(409, 'wallet_not_usable', `This key is for "${wallet.label}", which is a ${wallet.kind === 'cold' ? 'cold' : 'deposit'} wallet. Use a separate wallet for payouts.`);
    }
    await tx.treasuryWallet.updateMany({
      where: { network, kind: 'payout', status: { not: 'disabled' }, ...(wallet ? { id: { not: wallet.id } } : {}) },
      data: { status: 'disabled', depositsOn: false, disabledById: req.staff!.id, disabledAt: new Date(), disableReason: 'Replaced by another payout wallet.' },
    });
    if (wallet?.status === 'disabled') {
      await tx.treasuryWallet.update({ where: { id: wallet.id }, data: { status: 'active', disabledById: null, disabledAt: null, disableReason: null } });
    }
    if (!wallet) {
      const added = await tx.treasuryWallet.create({
        data: { label, network, address, kind: 'payout', depositsOn: false, status: 'active', activatesAt: new Date(), addedById: req.staff!.id, addReason: reason },
      });
      await record(tx, req, { action: 'wallet.add', entity: 'TreasuryWallet', entityId: added.id, label: `${label} (${network} ${address})`, reason });
    }
    await savePayoutKey(tx, network, key, address, req.staff!.id);
    await record(tx, req, { action: 'wallet.payout_key.set', entity: 'PayoutKey', entityId: network, label: `${network} ${address}` });
  });
  await mailAdmins(
    `The ${network} payout key was changed`,
    `${req.staff!.name} set the ${network} payout key. Withdrawals are now sent from ${address}.\n\nIf nobody on the team did this, sign in and remove it right away.`,
  );
  publish([audience.staff], 'wallet');
  res.json(await payoutStatus(network));
});

adminTreasuryWalletsRouter.delete('/payout-key/:network', stepUp, async (req, res) => {
  const { network } = parse(networkParam, req.params);
  await prisma.$transaction(async (tx) => {
    const gone = await tx.appSetting.deleteMany({ where: { key: payoutKeyRow(network) } });
    if (gone.count !== 1) throw notFoundError('No payout key was added here for this network.');
    await record(tx, req, { action: 'wallet.payout_key.remove', entity: 'PayoutKey', entityId: network });
  });
  await mailAdmins(`The ${network} payout key was removed`, `${req.staff!.name} removed the ${network} payout key from the Wallet page.`);
  publish([audience.staff], 'wallet');
  res.json(await payoutStatus(network));
});

/* ------------------------------ address add / off --------------------------- */

const idParam = z.object({ id: z.string().min(1).max(64) });
const ADDRESS = { TRC20: 'Enter a Tron address (starts with T, 34 characters).', BEP20: 'Enter a BEP-20 address (0x and 40 letters and numbers).' } as const;
const walletBody = z.object({
  label: z.string({ error: 'Give it a name.' }).trim().min(1, 'Give it a name.').max(40, 'Up to 40 characters.'),
  network: z.enum(CHAIN_NETWORKS, { error: 'Choose TRON or BEP-20.' }).default('TRC20'),
  address: z.string({ error: 'Enter the address.' }).trim().min(1, 'Enter the address.').max(64, 'That address is too long.'),
  kind: z.enum(['hot', 'cold'], { error: 'Choose hot or cold.' }),
  reason: reasonField,
});

/** Address thik na hole karon, thik hole null */
function addressProblem(network: ChainNetwork, address: string, payoutAddress: string | null): string | null {
  const a = adapterFor(network);
  if (network === 'TRC20' && !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address)) return ADDRESS.TRC20;
  if (network === 'BEP20' && !/^0x[0-9a-fA-F]{40}$/.test(address)) return ADDRESS.BEP20;
  if (!a.isAddress(address)) return 'This address has a typo: one character is wrong.';
  if (a.sameAddress(address, a.usdtContract())) return "That's the USDT contract, not a wallet.";
  if (payoutAddress && a.sameAddress(address, payoutAddress)) return "That's the payout wallet. Deposits need a separate wallet.";
  return null;
}
/** EVM address boro/chhoto hater ek-i: ek bhabe rakhi (unique) */
const oneForm = (network: ChainNetwork, address: string) => (network === 'BEP20' ? address.toLowerCase() : address);

/** Ek shathe onek deposit wallet: shudhu address, naam nije boshe ("Deposit 4"). Ekta-o bhul hole kichui jog hoy na */
const bulkBody = z.object({
  network: z.enum(CHAIN_NETWORKS, { error: 'Choose TRON or BEP-20.' }),
  addresses: z.array(z.string().trim().min(1).max(100)).min(1, 'Paste at least one address.').max(MAX_HOT_PER_NETWORK, `Up to ${MAX_HOT_PER_NETWORK} at a time.`),
});
adminTreasuryWalletsRouter.post('/wallets/bulk', stepUp, async (req, res) => {
  const { network, addresses } = parse(bulkBody, req.body);
  const payoutAddress = (await payoutKeyInfo(network, adapterFor(network).addressOf))?.address ?? null;
  const list = addresses.map((x) => oneForm(network, x));
  const bad = (n: number, why: string) => {
    const message = list.length > 1 ? `Line ${n + 1}: ${why}` : why;
    return new ApiError(422, 'invalid_address', message, { fields: { addresses: message } });
  };
  list.forEach((address, i) => {
    const why = addressProblem(network, address, payoutAddress) ?? (list.indexOf(address) !== i ? `the same address is on line ${list.indexOf(address) + 1}.` : null);
    if (why) throw bad(i, why);
  });
  const rows = await prisma.$transaction(async (tx) => {
    // Ek shathe dui admin jog korle naam ar shima thik thake
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('treasury:wallets'))`;
    const known = await tx.treasuryWallet.findMany({ select: { address: true, label: true, network: true, kind: true, status: true } });
    list.forEach((address, i) => {
      const have = known.find((w) => w.address === address);
      if (have) throw bad(i, `this address is already here, as "${have.label}".`);
    });
    const on = known.filter((w) => w.network === network && w.kind === 'hot' && w.status !== 'disabled').length;
    if (on + list.length > MAX_HOT_PER_NETWORK) {
      throw new ApiError(409, 'too_many_wallets', `${network} can have ${MAX_HOT_PER_NETWORK} deposit wallets, and ${on} are on already. Add ${Math.max(0, MAX_HOT_PER_NETWORK - on)} or fewer.`);
    }
    let n = Math.max(0, ...known.filter((w) => w.network === network).map((w) => Number(/^Deposit (\d+)$/.exec(w.label)?.[1] ?? 0)));
    const made: TreasuryWallet[] = [];
    for (const address of list) {
      const label = `Deposit ${++n}`;
      const row = await tx.treasuryWallet.create({ data: { label, network, address, kind: 'hot', status: 'active', activatesAt: new Date(), addedById: req.staff!.id, addReason: 'Deposit wallet' } });
      await record(tx, req, { action: 'wallet.add', entity: 'TreasuryWallet', entityId: row.id, label: `${label} (${network} ${address})` });
      made.push(row);
    }
    return made;
  }, { timeout: 30_000 });
  await mailAdmins(
    `${rows.length} ${network} deposit ${rows.length === 1 ? 'wallet' : 'wallets'} added`,
    `${req.staff!.name} added:\n${rows.map((r) => `${r.label}: ${r.address}`).join('\n')}\n\nInvestors can be shown ${rows.length === 1 ? 'it' : 'them'} from now. If nobody on the team did this, sign in and turn ${rows.length === 1 ? 'it' : 'them'} off right away.`,
  );
  publish([audience.staff], 'wallet');
  const names = await staffNames([req.staff!.id]);
  res.status(201).json({ added: rows.map((r) => ({ ...toWallet(r, names, 0), receivedCents: 0, canRemove: true })) });
});

// Kokhono kaje lage ni emon address ekdom mucha. Taka, transfer ba request thakle na (hisab hariye jabe)
adminTreasuryWalletsRouter.delete('/wallets/:id', stepUp, async (req, res) => {
  const { id } = parse(idParam, req.params);
  const gone = await prisma.$transaction(async (tx) => {
    // createRequest ei shomoy notun request banale foreign key atkabe
    const w = await tx.treasuryWallet.findUnique({ where: { id }, include: { _count: { select: { requests: true, transfers: true } } } });
    if (!w) throw notFoundError('This wallet is not on the list.');
    if (w.kind === 'payout') throw new ApiError(409, 'wallet_in_use', 'The payout wallet stays in the records. Replace its key instead.');
    if (w._count.requests || w._count.transfers || units(w.usdtUnits) > 0n) {
      throw new ApiError(409, 'wallet_in_use', 'This wallet was already used or holds USDT, so it stays in the records. Turn it off instead.');
    }
    await tx.treasuryWallet.delete({ where: { id } });
    await record(tx, req, { action: 'wallet.delete', entity: 'TreasuryWallet', entityId: id, label: `${w.label} (${w.network} ${w.address})` });
    return w;
  });
  await mailAdmins(`Wallet removed: ${gone.label}`, `${req.staff!.name} removed the unused wallet "${gone.label}" (${gone.address}).`);
  publish([audience.staff], 'wallet');
  res.status(204).end();
});

adminTreasuryWalletsRouter.post('/wallets', stepUp, async (req, res) => {
  const input = parse(walletBody, req.body);
  const payoutAddress = (await payoutKeyInfo(input.network, adapterFor(input.network).addressOf))?.address ?? null;
  const why = addressProblem(input.network, input.address, payoutAddress);
  if (why) throw new ApiError(422, 'invalid_address', why, { fields: { address: why } });
  const address = oneForm(input.network, input.address);
  const activatesAt = new Date();
  let row: TreasuryWallet;
  try {
    row = await prisma.$transaction(async (tx) => {
      if (input.kind === 'hot') {
        const count = await tx.treasuryWallet.count({ where: { network: input.network, kind: 'hot', status: { not: 'disabled' } } });
        if (count >= MAX_HOT_PER_NETWORK) {
          throw new ApiError(409, 'too_many_wallets', `There are already ${MAX_HOT_PER_NETWORK} ${input.network} hot addresses. Turn one off first.`);
        }
      }
      const created = await tx.treasuryWallet.create({
        data: { label: input.label, network: input.network, address, kind: input.kind, status: 'active', activatesAt, addedById: req.staff!.id, addReason: input.reason },
      });
      await record(tx, req, { action: 'wallet.add', entity: 'TreasuryWallet', entityId: created.id, label: `${input.label} (${input.network} ${address})`, reason: input.reason });
      return created;
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      throw new ApiError(409, 'duplicate_address', 'This address is already on the list.');
    }
    throw e;
  }
  await mailAdmins(
    `New ${input.network} ${input.kind} wallet address added: ${input.label}`,
    `${req.staff!.name} added the ${input.network} ${input.kind} wallet "${input.label}" (${address}).\nReason: ${input.reason}\n\nIt is on now. If nobody on the team added this, sign in and turn it off right away.`,
  );
  publish([audience.staff], 'wallet');
  res.status(201).json(toWallet(row, await staffNames([row.addedById]), 0));
});


adminTreasuryWalletsRouter.post('/wallets/:id/disable', stepUp, async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { reason } = parse(z.object({ reason: reasonField }), req.body);
  const row = await prisma.$transaction(async (tx) => {
    const done = await tx.treasuryWallet.updateMany({
      where: { id, status: { not: 'disabled' }, kind: { not: 'payout' } },
      data: { status: 'disabled', depositsOn: false, disabledById: req.staff!.id, disabledAt: new Date(), disableReason: reason },
    });
    if (done.count !== 1) throw notFoundError('This wallet is not on the list, or is already off.');
    // Ei address-er cholti request: investor-ke r ekhane pathate bola hobe na
    await tx.tronDepositRequest.updateMany({ where: { walletId: id, status: 'open' }, data: { status: 'cancelled' } });
    const w = await tx.treasuryWallet.findUniqueOrThrow({ where: { id } });
    await record(tx, req, { action: 'wallet.disable', entity: 'TreasuryWallet', entityId: id, label: `${w.label} (${w.address})`, reason });
    return w;
  });
  await mailAdmins(`Wallet turned off: ${row.label}`, `${req.staff!.name} turned off the wallet "${row.label}" (${row.address}).\nReason: ${reason}`);
  publish([audience.staff], 'wallet');
  res.json(toWallet(row, await staffNames([row.addedById, row.disabledById]), 0));
});

// Pause / Resume: notun keu ei address pay na. Jar 10 minute cholche tar request thake, taka ele dhora hoy
adminTreasuryWalletsRouter.post('/wallets/:id/deposits', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { on } = parse(z.object({ on: z.boolean() }), req.body);
  const row = await prisma.$transaction(async (tx) => {
    const done = await tx.treasuryWallet.updateMany({ where: { id, kind: 'hot', status: { not: 'disabled' } }, data: { depositsOn: on } });
    if (done.count !== 1) throw notFoundError('This wallet is not on the list.');

    const w = await tx.treasuryWallet.findUniqueOrThrow({ where: { id } });
    await record(tx, req, { action: on ? 'wallet.deposits_on' : 'wallet.deposits_off', entity: 'TreasuryWallet', entityId: id, label: w.label });
    return w;
  });
  publish([audience.staff], 'wallet');
  res.json(toWallet(row, await staffNames([row.addedById, row.disabledById]), 0));
});

/* ------------------------------ withdraw: TronLink -------------------------- */

const notApproved = () => new ApiError(409, 'not_awaiting_signature', 'This withdrawal is not waiting to be sent. Refresh to see what happened.');

// Ki pathate hobe: server-er hisab, browser bodlate pare na (broadcast-er por chain-e milie dekha hoy)
adminTreasuryWalletsRouter.post('/withdrawals/:id/sign-start', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const me = req.staff!.id;
  const pending = await prisma.cryptoWithdrawal.findUnique({ where: { id }, select: { network: true } });
  if (pending && pending.network !== 'TRC20') {
    throw new ApiError(409, 'not_tron', 'TronLink only sends Tron. Send this one from your BEP-20 wallet, then paste the TXID.');
  }
  const w = await prisma.$transaction(async (tx) => {
    const claimed = await tx.cryptoWithdrawal.updateMany({
      where: {
        id,
        state: 'approved',
        txHash: null,
        OR: [{ signingAt: null }, { signingById: me }, { signingAt: { lt: new Date(Date.now() - SIGN_LOCK_MS) } }],
      },
      data: { signingById: me, signingAt: new Date() },
    });
    if (claimed.count !== 1) {
      const row = await tx.cryptoWithdrawal.findUnique({ where: { id } });
      if (row?.state === 'approved' && row.signingById && row.signingById !== me) {
        const name = (await staffNames([row.signingById])).get(row.signingById) ?? 'Another admin';
        throw new ApiError(409, 'being_signed', `${name} is sending this one right now. Wait 10 minutes before trying.`);
      }
      throw notApproved();
    }
    await record(tx, req, { action: 'withdrawal.sign_start', entity: 'CryptoWithdrawal', entityId: id });
    return tx.cryptoWithdrawal.findUniqueOrThrow({ where: { id } });
  });
  const from = await prisma.treasuryWallet.findMany({ where: { network: 'TRC20', kind: { in: ['payout', 'hot'] }, status: { in: ['active', 'pending'] } } });
  res.json({
    id: w.id,
    reference: w.reference,
    network: tronNetwork(),
    usdtContract: usdtContract(),
    to: w.address,
    amountUnits: centsToUnits(adapterFor('TRC20'), receive(w)).toString(),
    receiveCents: centsToNumber(receive(w)),
    feeLimitSun: FEE_LIMIT_SUN,
    fromAddresses: from.filter((x) => effectiveStatus(x) === 'active').map((x) => ({ label: x.label, address: x.address })),
    lockedUntil: iso(new Date(w.signingAt!.getTime() + SIGN_LOCK_MS)),
  });
});

adminTreasuryWalletsRouter.post('/withdrawals/:id/sign-cancel', async (req, res) => {
  const { id } = parse(idParam, req.params);
  await prisma.cryptoWithdrawal.updateMany({ where: { id, state: 'approved', signingById: req.staff!.id }, data: { signingById: null, signingAt: null } });
  res.status(204).end();
});

const broadcastBody = z.object({
  txHash: z.string().trim().min(64).max(70),
  fromAddress: z.string().trim().min(1).max(64),
});

// Hate pathiye (TronLink ba onno wallet) TXID dile: rakhi. Completed hoy watcher chain-e mile dekhle
adminTreasuryWalletsRouter.post('/withdrawals/:id/broadcast', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const body = parse(broadcastBody, req.body);
  const target = await prisma.cryptoWithdrawal.findUnique({ where: { id }, select: { network: true } });
  if (!target || !isChainNetwork(target.network)) throw notApproved();
  const a = adapterFor(target.network);
  const hash = a.normalizeTx(body.txHash);
  if (!hash) throw new ApiError(422, 'invalid_tx', `That is not a ${target.network} transaction ID.`, { fields: { txHash: `That is not a ${target.network} transaction ID.` } });
  const fromAddress = target.network === 'BEP20' ? body.fromAddress.toLowerCase() : body.fromAddress;
  const wallet = await prisma.treasuryWallet.findUnique({ where: { address: fromAddress } });
  if (!wallet || wallet.network !== target.network || wallet.kind === 'cold' || effectiveStatus(wallet) !== 'active') {
    throw new ApiError(422, 'unknown_wallet', `It was sent from an address that is not an active ${target.network} wallet on this page.`);
  }
  try {
    await prisma.$transaction(async (tx) => {
      const done = await tx.cryptoWithdrawal.updateMany({
        where: { id, state: 'approved', txHash: null },
        data: { state: 'sent', txHash: hash, fromAddress, broadcastAt: new Date(), chainNote: null, chainSeenAt: null },
      });
      if (done.count !== 1) throw notApproved();
      await tx.walletTransaction.updateMany({
        where: { withdrawalId: id, type: { in: ['withdrawal', 'network_fee'] } },
        data: { txHash: hash, explorerUrl: a.explorerUrl(hash) },
      });
      await record(tx, req, { action: 'withdrawal.broadcast', entity: 'CryptoWithdrawal', entityId: id, label: hash });
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      throw new ApiError(409, 'tx_already_used', 'This transaction ID is already recorded for another withdrawal.');
    }
    throw e;
  }
  publish([audience.staff], 'wallet');
  const names = await staffNames([]);
  const w = await prisma.cryptoWithdrawal.findUniqueOrThrow({
    where: { id },
    include: { user: { select: { username: true, kycCheck: { select: { fullName: true } } } } },
  });
  res.json(toPending(w, names));
});

// Server abar pathak (approve-e pathano jay ni: shima, key, gas). Taka pathay, tai 2-step code
adminTreasuryWalletsRouter.post('/withdrawals/:id/auto-send', stepUp, async (req, res) => {
  const { id } = parse(idParam, req.params);
  const result = await autoSend(id, req.staff!.id);
  await prisma.$transaction((tx) =>
    record(tx, req, { action: 'withdrawal.auto_send', entity: 'CryptoWithdrawal', entityId: id, label: result.sent ? result.txHash : `not sent: ${result.reason}` }),
  );
  publish([audience.staff], 'wallet');
  res.json(result);
});
