/**
 * Saved withdrawal address (doc 05: 41-43). Notun address SMS code diye confirm; rule `addressCoolingOffHours` (ekhon 0)
 * por chalu. Ek user `newAddressEveryHours` (4) ghontay ekta-i notun address confirm korte pare (mucha gula-o gona hoy).
 */
import type { Request } from 'express';
import type { WithdrawalAddress } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { runIdempotent } from '../../lib/idempotency';
import { getRules } from '../../lib/settings';
import { acting } from '../../lib/actAs';
import { ApiError } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { isValidAddress, sameAddress, type Asset, type Network } from './chain';
import { addressBlockedUntil, waitText } from './gap';
import {
  assertCodeAllowance,
  assertNotFrozen,
  CODE_MAX_ATTEMPTS,
  codeMatches,
  networkSetting,
  newCode,
  notMine,
  openState,
  otpExpired,
  textCode,
  withdrawalsPaused,
  wrongCode,
  type Tx,
} from './core';

export const COOLING_OFF_MS = 24 * 3_600_000;

export const toAddress = (a: WithdrawalAddress, now = Date.now()) => ({
  id: a.id,
  label: a.label,
  asset: a.asset,
  network: a.network,
  address: a.address,
  status: a.readyAt && a.readyAt.getTime() <= now ? 'ready' : 'cooling_off',
  readyAt: iso(a.readyAt ?? new Date(a.createdAt.getTime() + COOLING_OFF_MS)),
  createdAt: iso(a.createdAt),
});

/** Confirm kora, na-mucha address */
const saved = (userId: string) => ({ userId, confirmedAt: { not: null }, deletedAt: null });

export async function listAddresses(userId: string) {
  const rows = await prisma.withdrawalAddress.findMany({ where: saved(userId), orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
  return rows.map((a) => toAddress(a));
}

async function assertNotSaved(db: Tx, userId: string, asset: string, network: string, address: string) {
  const rows = await db.withdrawalAddress.findMany({ where: { ...saved(userId), asset, network }, select: { address: true } });
  if (rows.some((r) => sameAddress(network, r.address, address))) {
    throw new ApiError(409, 'duplicate_address', "You've already saved this address for this coin and network.");
  }
}

/** Shesh confirm kora address (mucha shoho): mucha-jog kore niyom eranor upay nai */
async function assertAddressGap(db: Tx, userId: string) {
  // Rule cache theke (`lib/settings`): tx diye porle cache bypass hoye tx-e ekta query beshi
  const { newAddressEveryHours } = await getRules();
  if (newAddressEveryHours <= 0) return;
  const last = await db.withdrawalAddress.findFirst({
    where: { userId, confirmedAt: { not: null } },
    orderBy: { confirmedAt: 'desc' },
    select: { confirmedAt: true },
  });
  const until = addressBlockedUntil(last?.confirmedAt ?? null, newAddressEveryHours);
  if (until) {
    throw new ApiError(
      429,
      'address_added_recently',
      `You can add one new address every ${newAddressEveryHours} hours. Try again in ${waitText(until)}.`,
    );
  }
}

/** 42 */
export async function addAddress(req: Request, input: { label: string; asset: Asset; network: Network; address: string }) {
  const userId = req.auth!.id;
  let sendCode: string | null = null;
  const result = await runIdempotent(req, async (tx) => {
    await assertNotFrozen(userId, tx);
    if (!isValidAddress(input.network, input.address)) {
      const message = "This isn't a valid address for that network.";
      throw new ApiError(422, 'invalid_address', message, { fields: { address: message } });
    }
    const setting = await networkSetting(input.asset, input.network, tx);
    if (!setting || !openState(setting).withdrawalsOpen) throw withdrawalsPaused();
    await assertNotSaved(tx, userId, input.asset, input.network, input.address);
    await assertAddressGap(tx, userId);
    await assertCodeAllowance(tx, userId);
    const id = crypto.randomUUID();
    const { code, codeHash, codeExpiresAt } = newCode(id);
    await tx.withdrawalAddress.create({ data: { id, userId, ...input, codeHash, codeExpiresAt, ...(acting() ? { addedBy: 'support' } : {}) } });
    sendCode = code;
    return { status: 201, body: { id, ...(acting() ? { codeChannel: 'admin_authenticator' } : {}) } };
  });
  if (sendCode && !result.replayed) textCode(userId, sendCode);
  return result;
}

/** 42a */
export async function confirmAddress(userId: string, id: string, code: string) {
  await assertNotFrozen(userId);
  const a = await prisma.withdrawalAddress.findFirst({ where: { id, userId, deletedAt: null } });
  if (!a) throw notMine();
  if (a.confirmedAt) {
    if (a.codeHash && codeMatches(a.codeHash, id, code)) return toAddress(a); // abar pathano ek-i answer
    throw otpExpired();
  }
  if (!a.codeHash || !a.codeExpiresAt || a.codeExpiresAt <= new Date()) throw otpExpired();
  const counted = await prisma.withdrawalAddress.updateMany({
    where: { id, confirmedAt: null, codeAttempts: { lt: CODE_MAX_ATTEMPTS } },
    data: { codeAttempts: { increment: 1 } },
  });
  if (counted.count !== 1) throw otpExpired();
  if (!codeMatches(a.codeHash, id, code)) {
    const { codeAttempts } = await prisma.withdrawalAddress.findUniqueOrThrow({ where: { id } });
    throw wrongCode(codeAttempts);
  }
  const { addressCoolingOffHours } = await getRules();
  return prisma.$transaction(async (tx) => {
    // Ek user-er confirm ek-ek kore, tai ek-i address dubar save hoy na
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`wallet:address:${userId}`}))`;
    await assertNotSaved(tx, userId, a.asset, a.network, a.address);
    await assertAddressGap(tx, userId);
    const confirmedAt = new Date();
    await tx.withdrawalAddress.updateMany({
      where: { id, confirmedAt: null },
      data: { confirmedAt, readyAt: new Date(confirmedAt.getTime() + addressCoolingOffHours * 3_600_000) },
    });
    return toAddress(await tx.withdrawalAddress.findUniqueOrThrow({ where: { id } }));
  });
}

/** 43. Cholte thaka withdraw nijer snapshot-e jay */
export async function removeAddress(userId: string, id: string) {
  const removed = await prisma.withdrawalAddress.updateMany({ where: { id, ...saved(userId) }, data: { deletedAt: new Date() } });
  if (removed.count !== 1) throw notMine();
}
