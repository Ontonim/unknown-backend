/**
 * Deposit (TRC20 ba BEP20 USDT), investor-er dik theke:
 *  1. Network bachhle server ekta SECRET TOKEN dey (HMAC: user id, role, phone-er hash, network, shomoy; DB-te kichu
 *     na). User DB-te na thakle, role/phone bodlale token ar chole na.
 *  2. Browser nijer ekta gopon man banay; poriman (jemon 100.00) deyar shomoy tar SHA-256 pathay. Server amader ekta
 *     chalu address dey: age jekhane ei porimaner kono khola request nai, na pele jetay shobcheye kom. Kauke
 *     "busy" bole na: jotojon ashuk. Request-e token-er hash, browser-er hash ar 8-12 okkhorer reference. 10 minute.
 *  3. Investor pathiye TXID dey ar Submit (token + browser-er asol man): TXID chain-e live dekhi (ei address, ei
 *     poriman, shomoyer moddhe, SUCCESS, paka, age use hoy ni). Mille Available-e; na mille karon.
 *  Backup: Submit na korleo watcher ek-i niyome (address + poriman + shomoy) mile gele nije jom kore.
 *
 * Ek-i address + poriman + shomoy-e dui jon thakle (chain shobai dekhe: ekjon onner TXID dabi korte pare) taka nije
 * jom hoy na: admin-er "Needs review"-e jay, shob dabidar-er reference shoho. Address bachai age khali jora dey,
 * tai eta hoy shudhu jokhon ek porimane address-er cheye beshi lok ek-i shomoye ashe.
 */
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { Prisma, type TronDepositRequest } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { env } from '../../config/env';
import { logger } from '../../lib/logger';
import { centsToNumber } from '../../lib/cents';
import { AVAILABLE, OUTSIDE, post } from '../invest/ledger';
import { received } from '../investor-wallet/events';
import { adjustWallet, assertNotFrozen, depositsPaused, networkSetting, newReference, openState, type Tx } from '../investor-wallet/core';
import { getEmergency } from '../../lib/settings';
import { ApiError, notFoundError } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { adapterFor, coinOf, unitsToCents, type ChainAdapter } from './index';
import { chainMismatchCached } from './stamp';
import { CHAIN_ASSET, CHAIN_NETWORKS, centsToCoin, type ChainNetwork, type ChainTransfer, type TxLookup } from './types';

/** Address dekhanor por eto shomoy pathate */
export const REQUEST_TTL_MS = 10 * 60_000;
/** Ghori shesh hobar por-o eto shomoy-er moddhe block hole mele (exchange deri kore pathay) */
export const LATE_GRACE_MS = 10 * 60_000;
const EARLY_GRACE_MS = 2 * 60_000;
/** Jom na hoya (address, poriman) shesh hobar por eto shomoy "byasto" dhora hoy (address bachai-e pore ashe) */
export const REUSE_GAP_MS = 20 * 60_000;
/** Token (network bachhar por) eto shomoy chole */
const TOKEN_TTL_MS = 30 * 60_000;
/** Submit-er por "ekhono pai ni" ke eto shomoy "checking" boli (chain-e pouchate deri) */
const NOT_FOUND_GRACE_MS = 2 * 60_000;
/** Ek request-e shorboccho eto bar Submit */
const MAX_SUBMITS = 40;
/** Request toiri-r eto por porjonto Submit kora jay */
const SUBMIT_WINDOW_MS = 24 * 3_600_000;
const MAX_REQUEST_CENTS = 100_000_000n; // $1,000,000

export const ASSET = CHAIN_ASSET;

/* ---------------------------------- token ---------------------------------- */

const tokenKey = () => createHash('sha256').update(`deposit-token:${env.OTP_SECRET}`).digest();
const b64 = (b: Buffer) => b.toString('base64url');
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** Token-e jeta bandha: ke (id), ki (role), kar phone (hash: phone token-e khola thake na) */
export type TokenUser = { id: string; role: string; mobile: string };
const phoneTag = (mobile: string) => createHash('sha256').update(`deposit-phone:${mobile}`).digest('base64url').slice(0, 16);

/** "dt_<payload>.<sig>": ei investor (id + role + phone), ei network, 30 minute. Server chhara keu banate pare na */
export function issueToken(user: TokenUser, network: ChainNetwork, now = Date.now()) {
  const expiresAt = now + TOKEN_TTL_MS;
  const payload = b64(Buffer.from(JSON.stringify({ u: user.id, ro: user.role, p: phoneTag(user.mobile), n: network, x: expiresAt, r: b64(randomBytes(12)) })));
  const sig = b64(createHmac('sha256', tokenKey()).update(payload).digest());
  return { token: `dt_${payload}.${sig}`, expiresAt: new Date(expiresAt) };
}

const badToken = () => new ApiError(403, 'bad_deposit_token', 'This deposit page has expired. Start the deposit again.');

/** Token thik, ei investor-er (id, role, phone mile), ei network-er, ar meyad ache (`anyTime`: Submit-e meyad dekhi na) */
export function checkToken(token: string, user: TokenUser, network: string, now = Date.now(), anyTime = false) {
  const m = /^dt_([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(token);
  if (!m) throw badToken();
  const want = createHmac('sha256', tokenKey()).update(m[1]!).digest();
  const got = Buffer.from(m[2]!, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw badToken();
  let body: { u?: string; ro?: string; p?: string; n?: string; x?: number };
  try {
    body = JSON.parse(Buffer.from(m[1]!, 'base64url').toString('utf8')) as typeof body;
  } catch {
    throw badToken();
  }
  if (body.u !== user.id || body.ro !== user.role || body.p !== phoneTag(user.mobile) || body.n !== network) throw badToken();
  if (typeof body.x !== 'number' || (!anyTime && body.x < now)) throw badToken();
}

/** Token-er jonno user DB theke: na thakle ba investor na hole token chole na */
async function tokenUser(userId: string): Promise<TokenUser> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, role: true, mobile: true } });
  if (!user || user.role !== 'USER') throw badToken();
  return user;
}

/** Browser-er gopon man (64 hex) ar tar SHA-256 (64 hex) */
export const HEX64 = /^[0-9a-f]{64}$/;
export const proofOf = (secret: string) => createHash('sha256').update(secret).digest('hex');
function sameProof(r: Pick<TronDepositRequest, 'clientProofHash'>, secret: string | undefined) {
  if (!r.clientProofHash) return true; // 0019-er ager request
  if (!secret || !HEX64.test(secret)) return false;
  const a = Buffer.from(r.clientProofHash, 'hex');
  const b = Buffer.from(proofOf(secret), 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/* -------------------------------- reference -------------------------------- */

/** Gulie jay emon okkhor bad: O/o (0), l/I (1) */
export const REF_ALPHABET = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz';
/** 8-12 okkhor, random (investor admin-ke bole; gopon na) */
export function newRefCode(): string {
  const length = randomInt(8, 13);
  let out = '';
  for (let i = 0; i < length; i++) out += REF_ALPHABET[randomInt(REF_ALPHABET.length)];
  return out;
}
/** "482U 1j3A 62" theke "482U1j3A62"; thik na hole null */
export function cleanRefCode(text: string): string | null {
  const code = text.replace(/[\s-]/g, '');
  return /^[0-9A-Za-z]{8,12}$/.test(code) ? code : null;
}

/** Request-er token ei token kina (hash milie, shoman shomoy-e) */
function sameToken(r: TronDepositRequest, token: string) {
  if (!r.tokenHash) return false;
  const a = Buffer.from(r.tokenHash, 'hex');
  const b = Buffer.from(hashToken(token), 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/* ----------------------------------- DTO ----------------------------------- */

export const toDepositRequest = (r: TronDepositRequest) => {
  const a = adapterFor(r.network);
  return {
    id: r.id,
    asset: r.asset,
    network: r.network,
    address: r.address,
    amountCents: centsToNumber(r.amountCents),
    exactCents: centsToNumber(r.exactCents),
    exactAmount: centsToCoin(r.exactCents),
    status: r.status,
    expiresAt: iso(r.expiresAt),
    createdAt: iso(r.createdAt),
    paidAt: r.paidAt && iso(r.paidAt),
    transactionId: r.transactionId,
    txHash: r.txHash ?? r.submittedTxHash,
    explorerUrl: r.txHash ? a.explorerUrl(r.txHash) : null,
    failCode: r.failCode,
    failNote: r.failNote,
    refCode: r.refCode,
  };
};

/** Investor-ke dekhano jay emon wallet: ei network, hot, chalu, deposit nicche */
export const depositWallets = (network: ChainNetwork, db: Tx = prisma) =>
  db.treasuryWallet.findMany({ where: { network, kind: 'hot', status: 'active', depositsOn: true } });

async function assertCanDeposit(userId: string, kycStatus: string, network: ChainNetwork) {
  if (kycStatus !== 'approved') throw new ApiError(403, 'kyc_required', 'Complete your identity check to deposit.');
  // Ek-ta arek-tar upor nirbhor kore na: ek RTT-te shob. Frozen hole assertNotFrozen-i reject kore (age-r moto age)
  const [, emergency, wrongChain, setting] = await Promise.all([
    assertNotFrozen(userId),
    getEmergency(),
    chainMismatchCached(),
    networkSetting(ASSET, network),
  ]);
  if (emergency.pauseDeposits || wrongChain) throw depositsPaused();
  if (!setting || !openState(setting).depositsOpen) throw depositsPaused();
  return setting;
}

/** Network bachhar por: token (deposit-e Submit porjonto lagbe) */
export async function startDeposit(userId: string, kycStatus: string, network: ChainNetwork) {
  const [setting, wallets, user] = await Promise.all([
    assertCanDeposit(userId, kycStatus, network),
    depositWallets(network),
    tokenUser(userId),
  ]);
  if (!wallets.length) throw depositsPaused();
  const { token, expiresAt } = issueToken(user, network);
  return { token, network, asset: ASSET, expiresAt: iso(expiresAt), minDepositCents: centsToNumber(setting.minDepositCents) };
}

/** Investor-er cholti request (ba sheshe paid hoye gele 15 minute porjonto, jate "pelam" dekhay) */
export async function currentRequest(userId: string) {
  const open = await prisma.tronDepositRequest.findFirst({ where: { userId, status: 'open' }, orderBy: { createdAt: 'desc' } });
  if (open) return open;
  return prisma.tronDepositRequest.findFirst({
    where: { userId, status: 'paid', paidAt: { gt: new Date(Date.now() - 15 * 60_000) } },
    orderBy: { paidAt: 'desc' },
  });
}

/** Ei wallet-e ei poriman ekhon dewa jay na: khola, ba jom na hoye shesh holo REUSE_GAP-er moddhe */
const blocking = (now: number): Prisma.TronDepositRequestWhereInput => ({
  OR: [{ status: 'open' }, { status: { in: ['expired', 'cancelled'] }, expiresAt: { gt: new Date(now - REUSE_GAP_MS) } }],
});

/**
 * Address bachai (DB chhara, test kora jay): age jegulote ei porimaner kono khola/sodyo-shesh request nai, tader
 * moddhe random; na thakle jetay ei porimaner khola request shobcheye kom (shoman hole random). Kauke "busy" na.
 */
export function pickWallet<W extends { id: string }>(wallets: W[], busy: Map<string, number>, open: Map<string, number>, pick: (n: number) => number = (n) => randomInt(n)): W {
  const free = wallets.filter((w) => !busy.get(w.id));
  if (free.length) return free[pick(free.length)]!;
  const least = Math.min(...wallets.map((w) => open.get(w.id) ?? 0));
  const calm = wallets.filter((w) => (open.get(w.id) ?? 0) === least);
  return calm[pick(calm.length)]!;
}

/**
 * Poriman dile: address + 10 minute + reference. Ek-i token + browser + poriman abar chaile sheta-i ferot (refresh-e
 * bodlay na). Onno poriman chaile purono-ta bati. `clientProof` = browser-er gopon maner SHA-256.
 */
export async function createRequest(userId: string, kycStatus: string, network: ChainNetwork, amountCents: bigint, token: string, clientProof: string) {
  checkToken(token, await tokenUser(userId), network);
  if (!HEX64.test(clientProof)) throw badToken();
  const setting = await assertCanDeposit(userId, kycStatus, network);
  if (amountCents < setting.minDepositCents) {
    const message = `The smallest deposit is $${centsToCoin(setting.minDepositCents)}.`;
    throw new ApiError(422, 'below_minimum', message, { fields: { amountCents: message } });
  }
  if (amountCents > MAX_REQUEST_CENTS) {
    throw new ApiError(422, 'too_large', 'That amount is too large.', { fields: { amountCents: 'That amount is too large.' } });
  }
  const tokenHash = hashToken(token);

  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`deposit:request:${userId}`}))`;
        const open = await tx.tronDepositRequest.findFirst({ where: { userId, status: 'open' } });
        if (open && open.tokenHash === tokenHash && open.clientProofHash === clientProof && open.amountCents === amountCents && open.network === network) {
          return open;
        }
        if (open) await tx.tronDepositRequest.updateMany({ where: { userId, status: 'open' }, data: { status: 'cancelled' } });

        const wallets = await depositWallets(network, tx);
        if (!wallets.length) throw depositsPaused();
        const now = Date.now();
        const taken = await tx.tronDepositRequest.findMany({
          where: { walletId: { in: wallets.map((w) => w.id) }, amountCents, ...blocking(now) },
          select: { walletId: true, status: true },
        });
        const busy = new Map<string, number>();
        const openCount = new Map<string, number>();
        for (const t of taken) {
          busy.set(t.walletId, (busy.get(t.walletId) ?? 0) + 1);
          if (t.status === 'open') openCount.set(t.walletId, (openCount.get(t.walletId) ?? 0) + 1);
        }
        const w = pickWallet(wallets, busy, openCount);
        return tx.tronDepositRequest.create({
          data: {
            userId,
            walletId: w.id,
            address: w.address,
            asset: ASSET,
            network,
            amountCents,
            exactCents: amountCents,
            tokenHash,
            clientProofHash: clientProof,
            refCode: newRefCode(),
            expiresAt: new Date(now + REQUEST_TTL_MS),
          },
        });
      });
    } catch (e) {
      // Reference ek-i hoye gelo (khub-i kom): abar chesta
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') continue;
      throw e;
    }
  }
  throw new ApiError(503, 'deposits_busy', 'A lot of deposits are open right now. Try again in a few minutes.');
}

export async function cancelRequest(userId: string, id: string) {
  const done = await prisma.tronDepositRequest.updateMany({ where: { id, userId, status: 'open' }, data: { status: 'cancelled' } });
  if (done.count !== 1) throw notFoundError('We could not find that deposit.');
}

/** Shomoy shesh (grace shoho): "expired". Deri-te asha taka tobu-o mele (match `expired`-o dekhe) */
export const expireRequests = () =>
  prisma.tronDepositRequest.updateMany({
    where: { status: 'open', expiresAt: { lt: new Date(Date.now() - LATE_GRACE_MS) } },
    data: { status: 'expired' },
  });

/** Ek transfer-er unique chabi (Tron-e ager format-i, jate purono row-er sathe mele) */
export const chainKeyOf = (network: string, t: Pick<ChainTransfer, 'to' | 'txHash'>) =>
  `${network}|${ASSET}|${network === 'TRC20' ? t.to : t.to.toLowerCase()}|${t.txHash.toLowerCase()}`;

/** Block-er shomoy request-er janalar moddhe */
const inWindow = (r: Pick<TronDepositRequest, 'createdAt' | 'expiresAt'>, blockAt: Date) =>
  blockAt.getTime() >= r.createdAt.getTime() - EARLY_GRACE_MS && blockAt.getTime() <= r.expiresAt.getTime() + LATE_GRACE_MS;

/** Ei wallet-e ei hubohu poriman, block-er shomoy request-er janalar moddhe (jom na hoya shob) */
const fitting = (walletId: string, cents: bigint, blockAt: Date): Prisma.TronDepositRequestWhereInput => ({
  walletId,
  exactCents: cents,
  status: { in: ['open', 'expired'] },
  createdAt: { lte: new Date(blockAt.getTime() + EARLY_GRACE_MS) },
  expiresAt: { gte: new Date(blockAt.getTime() - LATE_GRACE_MS) },
});

/** Watcher: ek transfer-e mele emon shob request. Ekta hole jom; beshi hole admin dekhe */
export const findRequests = (tx: Tx, walletId: string, cents: bigint, blockAt: Date) =>
  tx.tronDepositRequest.findMany({ where: fitting(walletId, cents, blockAt), orderBy: { createdAt: 'desc' }, take: 20 });

/** Ei request chhara ek-i transfer-e mele emon onno request (dabidar) */
export const rivalsOf = (db: Tx, r: Pick<TronDepositRequest, 'id' | 'walletId' | 'exactCents'>, blockAt: Date) =>
  db.tronDepositRequest.findMany({ where: { ...fitting(r.walletId, r.exactCents, blockAt), id: { not: r.id } }, take: 20 });

/** Admin-er note-e dabidar: "ref 482U1j3A62 (request id)" */
export const claimants = (rows: Pick<TronDepositRequest, 'id' | 'refCode'>[]) =>
  rows.map((x) => (x.refCode ? `ref ${x.refCode} (${x.id})` : x.id)).join(', ');

/**
 * Mila deposit investor-er Available-e (ek transaction, ek bar). `null` = age-i jom hoyeche ba request onno keu niyeche.
 */
export async function creditRequest(tx: Tx, r: TronDepositRequest, t: ChainTransfer, a: ChainAdapter): Promise<string | null> {
  const chainKey = chainKeyOf(r.network, t);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${chainKey}))`;
  if (await tx.walletTransaction.findUnique({ where: { chainKey }, select: { id: true } })) return null;
  const claimed = await tx.tronDepositRequest.updateMany({ where: { id: r.id, status: { in: ['open', 'expired'] } }, data: { status: 'paid' } });
  if (claimed.count !== 1) return null;
  const cents = r.exactCents;
  const row = await tx.walletTransaction.create({
    data: {
      userId: r.userId,
      type: 'deposit',
      status: 'completed',
      amountCents: cents,
      reference: newReference('DEP'),
      asset: ASSET,
      network: r.network,
      address: t.to,
      txHash: t.txHash,
      explorerUrl: a.explorerUrl(t.txHash),
      chainKey,
      onChainAmount: coinOf(a, t.units),
      completedAt: new Date(),
    },
  });
  await tx.tronDepositRequest.update({
    where: { id: r.id },
    data: { txHash: t.txHash, transactionId: row.id, paidAt: new Date(), failCode: null, failNote: null },
  });
  await adjustWallet(tx, r.userId, { availableCents: cents });
  await post(tx, { userId: r.userId, reference: row.reference }, [{ type: 'deposit', from: OUTSIDE, to: AVAILABLE, amountCents: cents }]);
  await received(tx, r.userId, row.id, cents, ASSET);
  return row.id;
}

/* --------------------------------- Submit ---------------------------------- */

export type SubmitResult =
  | { result: 'paid'; request: ReturnType<typeof toDepositRequest> }
  | { result: 'checking'; message: string; request: ReturnType<typeof toDepositRequest> }
  | { result: 'review'; message: string; request: ReturnType<typeof toDepositRequest> }
  | { result: 'failed'; code: string; message: string; request: ReturnType<typeof toDepositRequest> };

const CONTACT = 'If you think this is wrong, contact the admin with this TXID.';

/** Na mela, kintu amader address-e asha taka: admin-er "Needs review"-e, ke dabi korlo shoho */
async function sendToReview(r: TronDepositRequest, t: ChainTransfer, a: ChainAdapter, note: string) {
  const chainKey = chainKeyOf(r.network, t);
  await prisma.unmatchedDeposit.createMany({
    data: [{
      chainKey,
      status: 'unmatched',
      asset: ASSET,
      network: r.network,
      address: t.to,
      txHash: t.txHash,
      onChainAmount: coinOf(a, t.units),
      amountCents: unitsToCents(a, t.units),
      provider: 'chain',
      paymentId: t.txHash,
    }],
    skipDuplicates: true,
  });
  await prisma.unmatchedDeposit.updateMany({ where: { chainKey, matchedTxId: null }, data: { claimedByUserId: r.userId, claimNote: note } });
}

const networkName = (n: string) => (n === 'TRC20' ? 'Tron (TRC-20)' : 'BNB Smart Chain (BEP-20)');

export type Verdict =
  | { kind: 'checking'; message: string }
  | { kind: 'fail'; code: string; message: string; review?: { transfer: ChainTransfer; note: string } }
  | { kind: 'match'; transfer: ChainTransfer };

/**
 * Chain ja bollo, ta ei request-er sathe mele kina (DB ba network chhara: test kora jay).
 * `ourWallets` = ei network-e amader shob address; `firstCheck` = ei TXID prothom kobe Submit holo.
 */
export function judge(
  r: Pick<TronDepositRequest, 'id' | 'network' | 'address' | 'exactCents' | 'createdAt' | 'expiresAt'>,
  found: TxLookup,
  a: ChainAdapter,
  ourWallets: string[],
  firstCheck: Date,
  now = Date.now(),
): Verdict {
  if (found.state === 'pending') return { kind: 'checking', message: 'Your transaction is on the blockchain and waiting for confirmations.' };
  if (found.state === 'not_found') {
    if (now - firstCheck.getTime() < NOT_FOUND_GRACE_MS) return { kind: 'checking', message: 'Looking for your transaction on the blockchain…' };
    return { kind: 'fail', code: 'not_found', message: `We can't find this transaction ID on the blockchain. Check you copied the whole TXID and picked the right network. ${CONTACT}` };
  }
  if (found.state === 'failed') {
    return { kind: 'fail', code: 'tx_failed', message: `This transaction failed on the blockchain, so no USDT was sent${found.reason ? ` (${found.reason})` : ''}.` };
  }
  if (!found.transfers.length) {
    return { kind: 'fail', code: 'not_usdt', message: `This transaction didn't send USDT. Only USDT on ${networkName(r.network)} is added. ${CONTACT}` };
  }
  const ours = found.transfers.filter((t) => a.sameAddress(t.to, r.address));
  if (!ours.length) {
    const elsewhere = found.transfers.find((t) => ourWallets.some((w) => a.sameAddress(w, t.to)));
    return {
      kind: 'fail',
      code: 'wrong_address',
      message: `This USDT went to a different address, not the one shown for this deposit. ${CONTACT}`,
      ...(elsewhere ? { review: { transfer: elsewhere, note: `Investor claimed it for deposit ${r.id}, but it went to ${elsewhere.to}, not ${r.address}.` } } : {}),
    };
  }
  const t = ours[0]!;
  if (t.units !== r.exactCents * a.unitsPerCent) {
    const sent = coinOf(a, t.units).replace(/0+$/, '').replace(/\.$/, '');
    return {
      kind: 'fail',
      code: 'amount_mismatch',
      message: `${sent} USDT arrived, but this deposit was for ${centsToCoin(r.exactCents)} USDT. We've sent it to the admin to check. ${CONTACT}`,
      review: { transfer: t, note: `Investor claimed it for deposit ${r.id}: sent ${coinOf(a, t.units)}, expected ${centsToCoin(r.exactCents)}.` },
    };
  }
  if (!inWindow(r, t.blockAt)) {
    const early = t.blockAt < r.createdAt;
    return {
      kind: 'fail',
      code: early ? 'too_early' : 'too_late',
      message: `This transaction was sent ${early ? 'before this deposit started' : 'after the 10 minutes ran out'}. We've sent it to the admin to check. ${CONTACT}`,
      review: { transfer: t, note: `Investor claimed it for deposit ${r.id}, but it was sent at ${iso(t.blockAt)}, outside the deposit's time.` },
    };
  }
  return { kind: 'match', transfer: t };
}

/**
 * Investor TXID dilo. Token ei investor-er kina, tarpor chain-e live. Kaj-ta bar bar chalano jay (modal poll kore):
 * "checking" = ekhono paka na; "paid" = jom; "failed" = karon.
 */
export async function submitTx(userId: string, id: string, token: string, txText: string, clientSecret?: string): Promise<SubmitResult> {
  let r = await prisma.tronDepositRequest.findFirst({ where: { id, userId } });
  if (!r) throw notFoundError('We could not find that deposit.');
  if (!sameToken(r, token) || !sameProof(r, clientSecret)) throw badToken();
  checkToken(token, await tokenUser(userId), r.network, Date.now(), true);
  if (r.status === 'paid') return { result: 'paid', request: toDepositRequest(r) };
  if (r.status === 'cancelled') throw new ApiError(409, 'deposit_cancelled', 'This deposit was cancelled. Start a new one.');
  if (Date.now() - r.createdAt.getTime() > SUBMIT_WINDOW_MS) throw new ApiError(409, 'deposit_too_old', `This deposit is too old to check here. ${CONTACT}`);
  if (r.submitTries >= MAX_SUBMITS) throw new ApiError(429, 'too_many_checks', `We've checked this deposit too many times. ${CONTACT}`);

  if (await chainMismatchCached()) throw depositsPaused();

  const a = adapterFor(r.network);
  const txHash = a.normalizeTx(txText);
  const fail = async (code: string, message: string): Promise<SubmitResult> => {
    r = await prisma.tronDepositRequest.update({
      where: { id: r!.id },
      data: { failCode: code, failNote: message, submitTries: { increment: 1 }, ...(txHash ? { submittedTxHash: txHash } : {}) },
    });
    return { result: 'failed', code, message, request: toDepositRequest(r) };
  };
  if (!txHash) {
    return fail('bad_txid', r.network === 'TRC20' ? 'That is not a Tron transaction ID (64 letters and numbers).' : 'That is not a BNB Smart Chain transaction ID (0x and 64 letters and numbers).');
  }

  // Ek TXID ekbar-i (onno deposit-e jom hoye gele)
  const used = await prisma.walletTransaction.findFirst({ where: { type: 'deposit', txHash: { in: [txHash, txHash.replace(/^0x/, '')] } }, select: { userId: true } });
  if (used) return fail('tx_used', `This transaction ID was already used for a deposit. ${CONTACT}`);

  // Notun TXID: "kobe theke khujchi" abar shuru
  const firstCheck = r.submittedTxHash === txHash && r.checkedAt ? r.checkedAt : new Date();
  r = await prisma.tronDepositRequest.update({
    where: { id: r.id },
    data: { submittedTxHash: txHash, checkedAt: firstCheck, submitTries: { increment: 1 } },
  });

  let found;
  try {
    found = await a.lookup(txHash);
  } catch (err) {
    logger.warn({ err, network: r.network }, 'deposit tx lookup failed');
    throw new ApiError(503, 'chain_unavailable', "We couldn't reach the blockchain just now. Press Submit again in a minute.");
  }

  if (found.state === 'not_found' && Date.now() - firstCheck.getTime() >= NOT_FOUND_GRACE_MS) {
    // Onno network-e ache?
    for (const other of CHAIN_NETWORKS.filter((n) => n !== r!.network)) {
      const o = adapterFor(other);
      const hash = o.normalizeTx(txText);
      const there = hash ? await o.lookup(hash).catch(() => null) : null;
      if (there && there.state !== 'not_found') {
        return fail('wrong_network', `This transaction is on ${networkName(other)}, but this deposit is on ${networkName(r.network)}. ${CONTACT}`);
      }
    }
  }
  const ourWallets = (await prisma.treasuryWallet.findMany({ where: { network: r.network }, select: { address: true } })).map((w) => w.address);
  const v = judge(r, found, a, ourWallets, firstCheck);
  if (v.kind === 'checking') return { result: 'checking', message: v.message, request: toDepositRequest(r) };
  if (v.kind === 'fail') {
    if (v.review) await sendToReview(r, v.review.transfer, a, v.review.note);
    return fail(v.code, v.message);
  }
  const t = v.transfer;
  // Ek-i address + poriman + shomoy-e onno keu-o: ke pathalo bola jay na, admin dekhe
  const rivals = await rivalsOf(prisma, r, t.blockAt);
  if (rivals.length) {
    await sendToReview(r, t, a, `Investor ref ${r.refCode ?? r.id} claimed it for deposit ${r.id}. Same address, amount and time as: ${claimants(rivals)}. Check who really sent it.`);
    const message = 'Another deposit of the same amount was open on this address at the same time, so the admin checks this one by hand before adding it. Your TXID is saved.';
    r = await prisma.tronDepositRequest.update({ where: { id: r.id }, data: { failCode: 'needs_review', failNote: message } });
    return { result: 'review', message, request: toDepositRequest(r) };
  }
  const request = r;
  const txId = await prisma.$transaction((tx) => creditRequest(tx, request, t, a));
  r = await prisma.tronDepositRequest.findUniqueOrThrow({ where: { id: r.id } });
  if (txId || r.status === 'paid') return { result: 'paid', request: toDepositRequest(r) };
  return fail('tx_used', `This transaction ID was already used for a deposit. ${CONTACT}`);
}

