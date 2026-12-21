import type { LedgerType, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { poishaToTaka } from '../../lib/money';
import { AppError } from '../../middleware/errors';

export type Tx = Prisma.TransactionClient;
/** ESCROW = product-er escrow (productId lagbe). Baki gulo user-er wallet (userId). */
type Bucket = 'EXTERNAL' | 'AVAILABLE' | 'LOCKED' | 'ESCROW';

const account = (userId: string, b: Bucket, productId?: string) =>
  b === 'EXTERNAL' ? 'ext' : b === 'ESCROW' ? `esc:${productId}` : `u:${userId}:${b === 'AVAILABLE' ? 'avail' : 'lock'}`;

export async function ensureWallet(tx: Tx, userId: string) {
  await tx.wallet.upsert({ where: { userId }, create: { userId }, update: {} });
}

/**
 * Taka-r EKMATRO move korar jaygay. Shob taka move eikhan diye jay.
 *  - ekhi transaction-e wallet balance + ledger entry duto-i hoy (tx dite hobe)
 *  - balance-er check `UPDATE ... WHERE balance >= amount` diye, tai ek shathe 100 ta request ashleo balance negative hoy na
 *  - from/to EXTERNAL mane system-er baire (deposit-e ashe, cash-out-e jay)
 *  - from/to ESCROW mane product-er escrow (invest, payout, release...). Tokhon `productId` dite hobe.
 *    `userId` shobsomoy user/company-er dike (je-ke taka dilo ba je dilo).
 */
export async function moveFunds(
  tx: Tx,
  p: {
    userId: string;
    from: Bucket;
    to: Bucket;
    amount: bigint;
    type: LedgerType;
    productId?: string;
    refType?: string;
    refId?: string;
    memo?: string;
    createdBy?: string;
  },
) {
  if (p.amount <= 0n) throw new AppError(400, 'INVALID_AMOUNT', 'Amount must be positive');
  if (p.from === p.to) throw new Error('moveFunds: from and to are same');
  if ((p.from === 'ESCROW' || p.to === 'ESCROW') && !p.productId) throw new Error('moveFunds: productId required for ESCROW');
  // Age alada `ensureWallet` nai (+1 round trip): wallet na thakle komano 0 row = jotheshto nai, barano upsert-e toiri

  if (p.from === 'ESCROW') {
    const r = await tx.product.updateMany({
      where: { id: p.productId, escrow: { gte: p.amount } },
      data: { escrow: { decrement: p.amount } },
    });
    if (r.count === 0) throw new AppError(400, 'ESCROW_INSUFFICIENT', 'Not enough money in product escrow');
  } else if (p.from !== 'EXTERNAL') {
    const col = p.from === 'AVAILABLE' ? 'available' : 'locked';
    const r = await tx.wallet.updateMany({
      where: { userId: p.userId, [col]: { gte: p.amount } },
      data: { [col]: { decrement: p.amount } },
    });
    if (r.count === 0) throw new AppError(400, 'INSUFFICIENT_FUNDS', 'Insufficient balance');
  }
  if (p.to === 'ESCROW') {
    await tx.product.update({ where: { id: p.productId }, data: { escrow: { increment: p.amount } } });
  } else if (p.to !== 'EXTERNAL') {
    const col = p.to === 'AVAILABLE' ? 'available' : 'locked';
    await tx.wallet.upsert({
      where: { userId: p.userId },
      create: { userId: p.userId, available: col === 'available' ? p.amount : 0n, locked: col === 'locked' ? p.amount : 0n },
      update: { [col]: { increment: p.amount } },
    });
  }

  await tx.ledgerEntry.create({
    data: {
      userId: p.userId,
      type: p.type,
      amount: p.amount,
      productId: p.productId,
      fromAccount: account(p.userId, p.from, p.productId),
      toAccount: account(p.userId, p.to, p.productId),
      refType: p.refType,
      refId: p.refId,
      memo: p.memo,
      createdBy: p.createdBy,
    },
  });
}

/** Wallet er shamanya summary (taka-te) */
export async function getWalletSummary(userId: string) {
  const w = await prisma.wallet.findUnique({ where: { userId } });
  const available = w?.available ?? 0n;
  const locked = w?.locked ?? 0n;
  return {
    available: poishaToTaka(available), // ekhon khoroch / cash-out korar moto taka
    pendingCashOut: poishaToTaka(locked), // cash-out request-e atka
    total: poishaToTaka(available + locked),
    currency: 'BDT',
  };
}

const bucketName = (a: string) =>
  a.endsWith(':avail') ? 'AVAILABLE' : a.endsWith(':lock') ? 'PENDING_CASH_OUT' : a.startsWith('esc:') ? 'ESCROW' : 'EXTERNAL';

export const toLedgerDto = (l: {
  id: string;
  productId: string | null;
  type: LedgerType;
  amount: bigint;
  fromAccount: string;
  toAccount: string;
  refType: string | null;
  refId: string | null;
  memo: string | null;
  createdAt: Date;
}) => ({
  id: l.id,
  type: l.type,
  amount: poishaToTaka(l.amount),
  from: bucketName(l.fromAccount),
  to: bucketName(l.toAccount),
  productId: l.productId,
  refType: l.refType,
  refId: l.refId,
  memo: l.memo,
  createdAt: l.createdAt,
});

export async function listLedger(userId: string, limit: number, cursor?: string) {
  const rows = await prisma.ledgerEntry.findMany({
    where: { userId },
    take: limit + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const hasMore = rows.length > limit;
  const items = (hasMore ? rows.slice(0, limit) : rows).map(toLedgerDto);
  return { items, nextCursor: hasMore ? items[items.length - 1].id : null };
}
