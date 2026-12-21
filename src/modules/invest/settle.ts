/**
 * "Settling a correction" (admin docs 07). Pay howa investment abar hisab:
 * kom peyechile reserve theke jog; beshi peyechile Available-e ja ache tototuku fera, baki platform bohon kore.
 * Balance kokhono negative hoy na, notification jay na.
 */
import type { Prisma } from '@prisma/client';
import { CURRENCY, centsToNumber } from '../../lib/cents';
import { auditMany, type AuditInput } from '../../lib/audit';
import { iso } from '../vestora/core/format';
import { newReference, type Tx } from '../investor-wallet/core';
import { AVAILABLE, postMany, RESERVE } from './ledger';
import { figuresOf, type Figures } from './payout';

export type Settled = { differenceCents: bigint; takenCents: bigint; notRecoveredCents: bigint; oldPayoutCents: bigint; figures: Figures };

export type SettleBy = {
  actor: { kind: string; id: string; name: string; onBehalfOf: unknown };
  reason: string;
  now: Date;
  requestId?: string;
  ip?: string;
};

/** Ki hobe (kichu lekhe na). `available` = investor-er ekhonkar taka */
export function settlementOf(current: { payoutCents: bigint | null }, figures: Figures, available: bigint): Settled {
  const oldPayoutCents = current.payoutCents!;
  const differenceCents = figures.payoutCents - oldPayoutCents;
  const owed = differenceCents < 0n ? -differenceCents : 0n;
  const takenCents = owed < available ? owed : available;
  return { differenceCents, takenCents, notRecoveredCents: owed - takenCents, oldPayoutCents, figures };
}

export const settlementSummary = (s: Settled) => ({
  currency: CURRENCY,
  oldPayoutCents: centsToNumber(s.oldPayoutCents),
  newPayoutCents: centsToNumber(s.figures.payoutCents),
  differenceCents: centsToNumber(s.differenceCents),
  takenCents: centsToNumber(s.takenCents),
  notRecoveredCents: centsToNumber(s.notRecoveredCents),
});

/** `tx`-er bhitore ek investment. Difference 0 hole kichu lekha hoy na */
export async function settleDifference(tx: Tx, id: string, endUnitValue: number, startUnitValue: number | null, by: SettleBy): Promise<Settled> {
  const [s] = await settleDifferences(tx, [{ id, endUnitValue, startUnitValue }], by);
  return s!;
}

export type Difference = { id: string; endUnitValue: number; startUnitValue: number | null };

const cents = (xs: bigint[]) => xs.map(String);

/**
 * Onek investment ek-i `tx`-e, ekta ekta kore korle jemon hoto hubohu temon (list-er krome):
 * lock order investment (shob, id krome) tarpor wallet (shob, userId krome); ek investor-er Available ar
 * "withdraw na kora profit" (0-r niche na) protita-r por memory-te bodlay. Query ~10, investment joto-i hok
 * (ager investment proti ~8). O(N log N) (lock-er sort).
 */
export async function settleDifferences(tx: Tx, items: Difference[], by: SettleBy): Promise<Settled[]> {
  if (!items.length) return [];
  const ids = items.map((x) => x.id);
  await tx.$queryRaw`SELECT id FROM listed_investments WHERE id = ANY(${ids}::text[]) ORDER BY id FOR UPDATE`;
  const rows = new Map((await tx.listedInvestment.findMany({ where: { id: { in: ids } } })).map((r) => [r.id, r]));
  const missing = ids.find((id) => !rows.has(id));
  if (missing) throw new Error(`investment ${missing} not found`);
  const userIds = [...new Set([...rows.values()].map((r) => r.userId))].sort();
  await tx.$queryRaw`SELECT "userId" FROM investor_wallets WHERE "userId" = ANY(${userIds}::text[]) ORDER BY "userId" FOR UPDATE`;
  const wallets = new Map(
    (await tx.investorWallet.findMany({ where: { userId: { in: userIds } }, select: { userId: true, availableCents: true, unwithdrawnProfitCents: true } }))
      .map((w) => [w.userId, { available: w.availableCents, unwithdrawn: w.unwithdrawnProfitCents, touched: false }]),
  );

  const results: Settled[] = [];
  const units: { id: string; start: number; end: number }[] = [];
  const paid: { id: string; profit: bigint; fee: bigint; payout: bigint; settlements: string }[] = [];
  const history: Prisma.WalletTransactionCreateManyInput[] = [];
  const ledger: Parameters<typeof postMany>[1] = [];
  const audits: AuditInput[] = [];
  for (const x of items) {
    const current = rows.get(x.id)!;
    const wallet = wallets.get(current.userId);
    const figures = figuresOf(current, x.startUnitValue ?? current.startUnitValue, x.endUnitValue);
    const s = settlementOf(current, figures, wallet?.available ?? 0n);
    results.push(s);
    units.push({ id: x.id, start: figures.startUnitValue, end: figures.endUnitValue });
    if (s.differenceCents === 0n) continue;

    const change = s.differenceCents > 0n ? s.differenceCents : -s.takenCents;
    const entry = {
      ...settlementSummary(s),
      at: iso(by.now),
      by: by.actor as Prisma.InputJsonObject,
      cause: 'correction',
      reason: by.reason,
      requestId: by.requestId ?? null,
    };
    const before = (current.settlements as Prisma.JsonArray | null) ?? [];
    paid.push({ id: x.id, profit: figures.profitCents, fee: figures.transactionFeeCents, payout: figures.payoutCents, settlements: JSON.stringify([...before, entry]) });
    if (change !== 0n) {
      if (!wallet) throw new Error(`investment ${x.id}: investor wallet not found`);
      wallet.available += change;
      wallet.unwithdrawn = wallet.unwithdrawn + change > 0n ? wallet.unwithdrawn + change : 0n; // moveUnwithdrawnProfit-er moto
      wallet.touched = true;
      history.push({
        userId: current.userId, type: 'payout_adjustment', status: 'completed', amountCents: change,
        reference: newReference('ADJ'), investmentId: x.id, createdAt: by.now, completedAt: by.now,
      });
    }
    ledger.push({
      about: { userId: current.userId, investmentId: x.id, productId: current.productId, at: by.now, actorId: by.actor.id },
      entries: [
        change > 0n
          ? { type: 'settlement', from: RESERVE, to: AVAILABLE, amountCents: change }
          : { type: 'settlement', from: AVAILABLE, to: RESERVE, amountCents: -change },
        ...(s.notRecoveredCents > 0n
          ? [{ type: 'not_recovered' as const, from: RESERVE, to: AVAILABLE, amountCents: 0n, memoCents: s.notRecoveredCents, note: 'Overpayment that could not be taken back' }]
          : []),
      ],
    });
    audits.push({ actorId: by.actor.id, actorKind: 'admin', actorName: by.actor.name, action: 'payout.adjust', entity: 'ListedInvestment', entityId: x.id, meta: entry, reason: by.reason, ip: by.ip });
  }

  await tx.$executeRaw`UPDATE listed_investments i SET "startUnitValue" = d.s, "endUnitValue" = d.e
    FROM unnest(${units.map((u) => u.id)}::text[], ${units.map((u) => u.start)}::float8[], ${units.map((u) => u.end)}::float8[]) AS d(id, s, e)
    WHERE i.id = d.id`;
  if (paid.length) {
    await tx.$executeRaw`UPDATE listed_investments i
      SET "profitCents" = d.p, "transactionFeeCents" = d.f, "payoutCents" = d.o, settlements = d.j::jsonb
      FROM unnest(${paid.map((p) => p.id)}::text[], ${cents(paid.map((p) => p.profit))}::text[]::bigint[], ${cents(paid.map((p) => p.fee))}::text[]::bigint[],
                  ${cents(paid.map((p) => p.payout))}::text[]::bigint[], ${paid.map((p) => p.settlements)}::text[]) AS d(id, p, f, o, j)
      WHERE i.id = d.id`;
  }
  const touched = [...wallets].filter(([, w]) => w.touched);
  if (touched.length) {
    // Lock kora wallet-e notun man (shob change jog kore, ar 0-te atkano memory-te kora)
    await tx.$executeRaw`UPDATE investor_wallets w
      SET "availableCents" = d.a, "unwithdrawnProfitCents" = d.u, "updatedAt" = (now() AT TIME ZONE 'utc')
      FROM unnest(${touched.map(([u]) => u)}::text[], ${cents(touched.map(([, w]) => w.available))}::text[]::bigint[], ${cents(touched.map(([, w]) => w.unwithdrawn))}::text[]::bigint[]) AS d("userId", a, u)
      WHERE w."userId" = d."userId"`;
  }
  if (history.length) await tx.walletTransaction.createMany({ data: history });
  await postMany(tx, ledger);
  await auditMany(tx, audits);
  return results;
}
