/** Wallet-er shared jinish: error, balance bodol, DTO, SMS code */
import { markInvestor } from '../../lib/live';
import { randomInt } from 'node:crypto';
import type { NetworkSetting, Prisma, WalletTransaction } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { logger } from '../../lib/logger';
import { CURRENCY, centsToNumber } from '../../lib/cents';
import { generateOtp, hashOtp, otpMatches } from '../../lib/otp';
import { ApiError, notFoundError, rateLimited } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { sendCodeSms } from '../vestora/core/notify';
import { provider } from './provider';
import { actingFor } from '../../lib/actAs';
import { verifyTotp, decryptSecret } from '../staff/totp';
import { acting } from '../../lib/actAs';

export type Tx = Prisma.TransactionClient;

export const accountFrozen = () => new ApiError(403, 'account_frozen', 'Your account is on hold. Contact us.');
export const insufficientFunds = () => new ApiError(422, 'insufficient_funds', "That's more than your Available balance.");
export const depositsPaused = () => new ApiError(409, 'deposits_paused', 'Deposits are paused for now. Try again later.');
export const withdrawalsPaused = () => new ApiError(409, 'withdrawals_paused', 'Withdrawals on this network are paused for now.');
export const otpExpired = () => new ApiError(422, 'otp_expired', 'That code has expired. Go back and start again to get a new one.');
export const notMine = () => notFoundError('We could not find that.');

/** Taka-r kajer age DB theke taja obostha (cache na) */
export async function assertNotFrozen(userId: string, db: Tx = prisma) {
  if (actingFor(userId)) return; // admin act-as-e hold khate na (admin docs 05)
  const user = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { accountStatus: true } });
  if (user.accountStatus === 'frozen') throw accountFrozen();
}

/* --------------------------------- balance --------------------------------- */

type Delta = {
  availableCents?: bigint;
  pendingCents?: bigint;
  unwithdrawnProfitCents?: bigint;
  lockedLowRiskCents?: bigint;
  inHighRiskCents?: bigint;
};

/**
 * Balance bodlanor EKMATRO jayga. Komale `WHERE column >= amount` diye atomic, tai ek shathe onek request-eo
 * negative hoy na. `false` = jotheshto nai (kichui bodlay na). Transaction history caller ek-i `tx`-e likhbe.
 * Wallet row thakle EK query (UPDATE); row na thakle (prothom bar) toiri kore abar UPDATE.
 */
export async function adjustWallet(tx: Tx, userId: string, delta: Delta): Promise<boolean> {
  markInvestor(userId); // live: background kaj shesh hole oi investor-er screen bodlay
  const entries = Object.entries(delta).filter(([, v]) => v !== 0n) as [keyof Delta, bigint][];
  if (!entries.length) {
    await tx.investorWallet.upsert({ where: { userId }, create: { userId }, update: {} });
    return true;
  }
  const update = () =>
    tx.investorWallet.updateMany({
      where: { userId, ...Object.fromEntries(entries.filter(([, v]) => v < 0n).map(([k, v]) => [k, { gte: -v }])) },
      data: Object.fromEntries(entries.map(([k, v]) => [k, { increment: v }])),
    });
  const result = await update();
  if (result.count === 1) return true;
  // 0 row: hoy wallet nai (toiri kore abar), noy jotheshto taka nai (toiri hoy na: false)
  const created = await tx.investorWallet.createMany({ data: [{ userId }], skipDuplicates: true });
  return created.count === 1 && (await update()).count === 1;
}

/** "WD-48213077": investor-ke dekhano ar support-e bola */
export const newReference = (prefix: 'DEP' | 'WD' | 'ADJ' | 'INV') => `${prefix}-${randomInt(10_000_000, 100_000_000)}`;

/* ----------------------------------- DTO ----------------------------------- */

const CRYPTO_TYPES = new Set(['deposit', 'withdrawal', 'network_fee']);

/** Doc 05 `Transaction`: shob field required */
export function toTransaction(t: WalletTransaction) {
  return {
    id: t.id,
    type: t.type,
    status: t.status,
    currency: CURRENCY,
    amountCents: centsToNumber(t.amountCents),
    feeCents: centsToNumber(t.feeCents),
    reference: t.reference,
    investmentId: t.investmentId,
    createdAt: iso(t.createdAt),
    completedAt: t.completedAt && iso(t.completedAt),
    crypto:
      CRYPTO_TYPES.has(t.type) && t.asset && t.network && t.address
        ? {
            asset: t.asset,
            network: t.network,
            address: t.address,
            txHash: t.txHash,
            explorerUrl: t.explorerUrl,
            confirmations: t.confirmations,
            confirmationsRequired: t.confirmationsRequired,
          }
        : null,
  };
}

/* --------------------------------- network --------------------------------- */

/** Provider na thakle DB-te khola thakleo bondho dhora hoy */
export function openState(s: NetworkSetting) {
  const active = provider();
  const live = active !== null && (!active.supports || active.supports(s.asset, s.network));
  return { depositsOpen: live && s.depositsOpen, withdrawalsOpen: live && s.withdrawalsOpen };
}

export const networkSetting = (asset: string, network: string, db: Tx = prisma) =>
  db.networkSetting.findUnique({ where: { asset_network: { asset, network } } });

/* -------------------------------- SMS code --------------------------------- */

export const CODE_TTL_MS = 5 * 60_000;
export const CODE_MAX_ATTEMPTS = 5;

export const walletLimits = { codesPerHour: 10 };

/**
 * Ek ghonta-y koyta SMS code (withdraw + notun address). ASOL pathano code-i gona hoy:
 * bhul address ba Idempotency-Key replay-te kota komena. Notun code toirir transaction-er bhitore call koro.
 */
export async function assertCodeAllowance(db: Tx, userId: string) {
  const since = new Date(Date.now() - 3_600_000);
  const [withdrawals, addresses] = await Promise.all([
    db.cryptoWithdrawal.findMany({ where: { userId, requestedAt: { gt: since } }, select: { requestedAt: true } }),
    db.withdrawalAddress.findMany({ where: { userId, createdAt: { gt: since } }, select: { createdAt: true } }),
  ]);
  const sent = [...withdrawals.map((w) => w.requestedAt), ...addresses.map((a) => a.createdAt)].map((d) => d.getTime()).sort();
  if (sent.length >= walletLimits.codesPerHour) {
    const freeAt = (sent[sent.length - walletLimits.codesPerHour] ?? Date.now()) + 3_600_000;
    throw rateLimited((freeAt - Date.now()) / 1000, 'Too many codes asked for. Try again later.');
  }
}

/** Notun code; DB-te shudhu hash (target-er sathe bandha, tai onno request-e chole na) */
export function newCode(target: string) {
  const code = generateOtp();
  return { code, codeHash: hashOtp(target, 'WALLET', code), codeExpiresAt: new Date(Date.now() + CODE_TTL_MS) };
}

/** Act-as-e SMS code-er jaygay admin-er authenticator code */
export const codeMatches = (hash: string, target: string, code: string) => {
  const admin = acting();
  return admin ? verifyTotp(decryptSecret(admin.totpSecret), code) : otpMatches(hash, target, 'WALLET', code);
};

/**
 * SMS pathano request-er answer atkay na (asol provider dhire holeo): pechone chole, fail hole log.
 * Transaction ager-i commit hoye geche, tai ekhane error dile-o withdraw/address theke jeto; ekhon answer thik ase.
 */
export function textCode(userId: string, code: string): void {
  if (actingFor(userId)) return;
  void prisma.user
    .findUniqueOrThrow({ where: { id: userId }, select: { mobile: true } })
    .then(({ mobile }) => sendCodeSms(mobile, code))
    .catch((err: unknown) => logger.error({ err, userId }, 'wallet code SMS failed'));
}

export const wrongCode = (attempts: number) =>
  new ApiError(422, 'invalid_otp', "That code isn't right. Check the text message and try again.", {
    attemptsLeft: Math.max(0, CODE_MAX_ATTEMPTS - attempts),
  });
