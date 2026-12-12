/**
 * Admin Wallet page (`/api/admin/treasury-wallets`): TRC20 ar BEP20 USDT. Shudhu address: private key ekhane kokhono
 * ashe na (payout key server env-e encrypted; ekhane shudhu "loaded, address mile"), dashboard-e kokhono na.
 *
 *  - Dhukte authenticator code (`POST /unlock`), 10 minute; tarpor `Wallet-Token` header.
 *  - Address jog / bondho: abar 2-step code (Step-Up-Token), karon, audit, shob admin-ke email.
 *    Notun address shathe shathe chalu (admin ek jon); mucha jay na, shudhu bondho.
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
import { adapterFor, centsToUnits, unitsToCents } from '../chain';
import { BSC, bscUsdt } from '../chain/bsc';
import { hasPayoutKey, payoutAddress } from '../chain/keys';
import { autoSend } from '../chain/payout';
import { CHAIN_NETWORKS, isChainNetwork } from '../chain/types';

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
const lowGas = (w: TreasuryWallet) => w.kind === 'hot' && w.gasUnits !== null && units(w.gasUnits) < adapterFor(w.network).lowGasUnits;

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

// Shob kichu ek bare: wallet, balance, hisab melano, shotorko, sign-er opekkhay withdraw, sheshe dekha transfer
adminTreasuryWalletsRouter.get('/', async (_req, res) => {
  const now = Date.now();
  const weekAgo = new Date(now - 7 * 86_400_000);
  const [wallets, openByWallet, waiting, transfers, nets, investorSums, sent7d, unmatched, unknownOut] = await Promise.all([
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
  ]);
  const names = await staffNames([...wallets.flatMap((w) => [w.addedById, w.disabledById]), ...waiting.flatMap((w) => [w.decidedById, w.signingById])]);
  const open = new Map(openByWallet.map((g) => [g.walletId, g._count._all]));

  const usdt = (kind: string) => wallets.filter((w) => w.kind === kind).reduce((n, w) => n + unitsToCents(adapterFor(w.network), units(w.usdtUnits)), 0n);
  const hot = usdt('hot');
  const cold = usdt('cold');
  const onChain = hot + cold;
  const investorMoney = (investorSums._sum.availableCents ?? 0n) + (investorSums._sum.pendingCents ?? 0n);
  // Boi-er hisab: bairer theke asha - baire jaoa - khoroch
  const books = -((nets.get(OUTSIDE) ?? 0n) + (nets.get(EXPENSES) ?? 0n));
  const toSend = waiting.reduce((n, w) => n + receive(w), 0n);
  const perDay = (sent7d._sum.amountCents ?? 0n) / 7n;
  const hotTarget = perDay * BigInt(HOT_DAYS);

  const alerts: Alert[] = [];
  const activeHot = wallets.filter((w) => w.kind === 'hot' && effectiveStatus(w) === 'active');
  for (const n of CHAIN_NETWORKS) {
    if (!activeHot.some((w) => w.network === n)) {
      alerts.push({ code: 'no_hot_wallet', level: 'alert', message: `No active ${n} hot wallet: investors cannot deposit on ${n} and nothing can be sent there.` });
    }
  }
  const payout = CHAIN_NETWORKS.map((n) => {
    const address = payoutAddress(n, adapterFor(n).addressOf);
    const wallet = address ? activeHot.find((w) => w.network === n && adapterFor(n).sameAddress(w.address, address)) : undefined;
    return { network: n, keyLoaded: hasPayoutKey(n) && !!address, address, onPage: !!wallet, walletLabel: wallet?.label ?? null };
  });
  for (const p of payout) {
    if (!p.keyLoaded) alerts.push({ code: 'no_payout_key', level: 'warning', message: `No payout key on the server for ${p.network}: approved ${p.network} withdrawals must be sent by hand.` });
    else if (!p.onPage) alerts.push({ code: 'payout_not_on_page', level: 'alert', message: `The ${p.network} payout key's address ${p.address} is not an active hot wallet here. Add it, or nothing is sent automatically.` });
  }
  for (const w of wallets.filter((x) => effectiveStatus(x) === 'pending')) {
    alerts.push({
      code: 'wallet_pending',
      level: 'warning',
      message: `New ${w.kind} address "${w.label}" (${w.address}) added by ${names.get(w.addedById) ?? 'an admin'} turns on at ${iso(w.activatesAt)}. If nobody here added it, turn it off now.`,
    });
  }
  for (const w of activeHot.filter(lowGas)) {
    const sym = adapterFor(w.network).gasSymbol;
    alerts.push({ code: 'low_gas', level: 'warning', message: `${w.label} is low on ${sym}. Add ${sym}, or sending USDT from it will fail.` });
  }
  if (wallets.some((w) => w.balanceAt) && onChain < investorMoney) {
    alerts.push({ code: 'short_of_investors', level: 'alert', message: `The wallets hold less USDT than investors have in their wallets. Short by ${usd(investorMoney - onChain)}.` });
  }
  if (unknownOut) alerts.push({ code: 'unknown_out', level: 'alert', message: `${unknownOut} USDT ${unknownOut === 1 ? 'transfer' : 'transfers'} left a wallet this week without a matching withdrawal. Check them below.` });
  if (hot < toSend) alerts.push({ code: 'hot_short', level: 'warning', message: `Approved withdrawals need ${usd(toSend)}, more than the hot wallets hold. Bring USDT from the cold wallet.` });
  if (hotTarget > 0n && hot > hotTarget * 2n) {
    const excess = hot - hotTarget;
    alerts.push({
      code: wallets.some((w) => w.kind === 'cold' && effectiveStatus(w) === 'active') ? 'move_to_cold' : 'add_cold',
      level: 'info',
      message: wallets.some((w) => w.kind === 'cold' && effectiveStatus(w) === 'active')
        ? `Hot wallets hold more than ${HOT_DAYS} days of withdrawals. Move about ${usd(excess)} to the cold wallet.`
        : `Hot wallets hold more than ${HOT_DAYS} days of withdrawals. Add a cold wallet (Ledger) and keep the rest there.`,
    });
  }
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
    autoSendMaxCents: env.AUTO_SEND_MAX_CENTS,
    autoSendDailyCents: env.AUTO_SEND_DAILY_CENTS,
    wallets: wallets.map((w) => toWallet(w, names, open.get(w.id) ?? 0)),
    totals: {
      hotCents: centsToNumber(hot),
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

/* ------------------------------ address add / off --------------------------- */

const ADDRESS = { TRC20: 'Enter a Tron address (starts with T, 34 characters).', BEP20: 'Enter a BEP-20 address (0x and 40 letters and numbers).' } as const;
const walletBody = z.object({
  label: z.string({ error: 'Give it a name.' }).trim().min(1, 'Give it a name.').max(40, 'Up to 40 characters.'),
  network: z.enum(CHAIN_NETWORKS, { error: 'Choose TRON or BEP-20.' }).default('TRC20'),
  address: z.string({ error: 'Enter the address.' }).trim().min(1, 'Enter the address.').max(64, 'That address is too long.'),
  kind: z.enum(['hot', 'cold'], { error: 'Choose hot or cold.' }),
  reason: reasonField,
});

adminTreasuryWalletsRouter.post('/wallets', stepUp, async (req, res) => {
  const input = parse(walletBody, req.body);
  const a = adapterFor(input.network);
  const bad = (message: string) => new ApiError(422, 'invalid_address', message, { fields: { address: message } });
  if (input.network === 'TRC20' && !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(input.address)) throw bad(ADDRESS.TRC20);
  if (input.network === 'BEP20' && !/^0x[0-9a-fA-F]{40}$/.test(input.address)) throw bad(ADDRESS.BEP20);
  if (!a.isAddress(input.address)) throw bad('This address has a typo: one character is wrong.');
  // EVM address boro/chhoto hater ek-i: ek bhabe rakhi (unique)
  const address = input.network === 'BEP20' ? input.address.toLowerCase() : input.address;
  if (a.sameAddress(address, a.usdtContract())) throw bad("That's the USDT contract, not a wallet.");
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

const idParam = z.object({ id: z.string().min(1).max(64) });

adminTreasuryWalletsRouter.post('/wallets/:id/disable', stepUp, async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { reason } = parse(z.object({ reason: reasonField }), req.body);
  const row = await prisma.$transaction(async (tx) => {
    const done = await tx.treasuryWallet.updateMany({
      where: { id, status: { not: 'disabled' } },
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

// Deposit neowa chalu/bondho (address thake, withdraw cholte pare)
adminTreasuryWalletsRouter.post('/wallets/:id/deposits', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { on } = parse(z.object({ on: z.boolean() }), req.body);
  const row = await prisma.$transaction(async (tx) => {
    const done = await tx.treasuryWallet.updateMany({ where: { id, kind: 'hot', status: { not: 'disabled' } }, data: { depositsOn: on } });
    if (done.count !== 1) throw notFoundError('This wallet is not on the list.');
    if (!on) await tx.tronDepositRequest.updateMany({ where: { walletId: id, status: 'open' }, data: { status: 'cancelled' } });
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
  const from = await prisma.treasuryWallet.findMany({ where: { network: 'TRC20', kind: 'hot', status: { in: ['active', 'pending'] } } });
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
  if (!wallet || wallet.network !== target.network || wallet.kind !== 'hot' || effectiveStatus(wallet) !== 'active') {
    throw new ApiError(422, 'unknown_wallet', `It was sent from an address that is not an active ${target.network} hot wallet on this page.`);
  }
  try {
    await prisma.$transaction(async (tx) => {
      const done = await tx.cryptoWithdrawal.updateMany({
        where: { id, state: 'approved', txHash: null },
        data: { state: 'sent', txHash: hash, fromAddress, broadcastAt: new Date(), chainNote: null },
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
