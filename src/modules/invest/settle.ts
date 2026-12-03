/**
 * "Settling a correction" (admin docs 07). Pay howa investment abar hisab:
 * kom peyechile reserve theke jog; beshi peyechile Available-e ja ache tototuku fera, baki platform bohon kore.
 * Balance kokhono negative hoy na, notification jay na.
 */
import type { Prisma } from '@prisma/client';
import { CURRENCY, centsToNumber } from '../../lib/cents';
import { audit } from '../../lib/audit';
import { iso } from '../vestora/core/format';
import { newReference, type Tx } from '../investor-wallet/core';
import { AVAILABLE, post, RESERVE } from './ledger';
import { figuresOf, moveUnwithdrawnProfit, type Figures } from './payout';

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
  // Lock order: investment, tarpor wallet
  await tx.$queryRaw`SELECT id FROM listed_investments WHERE id = ${id} FOR UPDATE`;
  const current = await tx.listedInvestment.findUniqueOrThrow({ where: { id } });
  await tx.$queryRaw`SELECT "userId" FROM investor_wallets WHERE "userId" = ${current.userId} FOR UPDATE`;
  const wallet = await tx.investorWallet.findUnique({ where: { userId: current.userId } });
  const figures = figuresOf(current, startUnitValue ?? current.startUnitValue, endUnitValue);
  const s = settlementOf(current, figures, wallet?.availableCents ?? 0n);

  await tx.listedInvestment.update({
    where: { id },
    data: { startUnitValue: figures.startUnitValue, endUnitValue: figures.endUnitValue },
  });
  if (s.differenceCents === 0n) return s;

  const change = s.differenceCents > 0n ? s.differenceCents : -s.takenCents;
  const entry = {
    ...settlementSummary(s),
    at: iso(by.now),
    by: by.actor as Prisma.InputJsonObject,
    cause: 'correction',
    reason: by.reason,
    requestId: by.requestId ?? null,
  };
  const history = (current.settlements as Prisma.JsonArray | null) ?? [];
  await tx.listedInvestment.update({
    where: { id },
    data: {
      profitCents: figures.profitCents,
      transactionFeeCents: figures.transactionFeeCents,
      payoutCents: figures.payoutCents,
      settlements: [...history, entry],
    },
  });
  if (change !== 0n) {
    await tx.investorWallet.update({ where: { userId: current.userId }, data: { availableCents: { increment: change } } });
    await moveUnwithdrawnProfit(tx, current.userId, change);
    await tx.walletTransaction.create({
      data: {
        userId: current.userId,
        type: 'payout_adjustment',
        status: 'completed',
        amountCents: change,
        reference: newReference('ADJ'),
        investmentId: id,
        createdAt: by.now,
        completedAt: by.now,
      },
    });
  }
  await post(tx, { userId: current.userId, investmentId: id, productId: current.productId, at: by.now, actorId: by.actor.id }, [
    change > 0n
      ? { type: 'settlement', from: RESERVE, to: AVAILABLE, amountCents: change }
      : { type: 'settlement', from: AVAILABLE, to: RESERVE, amountCents: -change },
    ...(s.notRecoveredCents > 0n
      ? [
          {
            type: 'not_recovered' as const,
            from: RESERVE,
            to: AVAILABLE,
            amountCents: 0n,
            memoCents: s.notRecoveredCents,
            note: 'Overpayment that could not be taken back',
          },
        ]
      : []),
  ]);
  await audit(tx, { actorId: by.actor.id, actorKind: 'admin', actorName: by.actor.name, action: 'payout.adjust', entity: 'ListedInvestment', entityId: id, meta: entry, reason: by.reason, ip: by.ip });
  return s;
}
