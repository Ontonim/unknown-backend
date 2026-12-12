/**
 * Pichoner data bodlale (correction A55, candle edit A61, recalculate A62): unit value abar hisab,
 * ar chaile pay howa investment settle. `dryRun` = shob kore transaction rollback.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { CURRENCY } from '../../lib/cents';
import { valueAt, type Series } from '../../lib/unitValue';
import { seriesInclude, seriesOf } from '../browse/series';
import { RUNNING } from '../invest/dto';
import { settleDifference, settlementOf, type SettleBy } from '../invest/settle';
import { figuresOf } from '../invest/payout';
import { iso } from '../vestora/core/format';

type Tx = Prisma.TransactionClient;
export const longTransaction = { maxWait: 10_000, timeout: 60_000 };

export async function loadSeries(tx: Tx | typeof prisma, productId: string, now: Date): Promise<Series | null> {
  const product = await tx.listedProduct.findUniqueOrThrow({ where: { id: productId }, include: seriesInclude });
  return seriesOf(product, now.getTime());
}

export type CandleChange = { t: string; before: number; after: number };

function changedCandles(before: Series | null, after: Series | null): CandleChange[] {
  const old = new Map(before?.periods.map((p) => [p.start, p.close]));
  return (after?.periods ?? [])
    .filter((p) => old.get(p.start) !== p.close)
    .map((p) => ({ t: iso(new Date(p.start)), before: old.get(p.start) ?? before?.startValue ?? 0, after: p.close }));
}

export type SettlementPreview = {
  currency: string;
  investmentsAffected: number;
  underpaid: { count: number; totalCents: number };
  overpaid: { count: number; totalCents: number; recoverableNowCents: number; notRecoverableCents: number; investorsShortCount: number };
  candlesChanged: number;
  runningInvestmentsAffected: number;
};

/**
 * `mutate` diye data bodlao, tarpor purono ar notun series milao. Shudhu je investment-er unit value bodlalo
 * shegulo (test payout-er nijer end value thake). `settle` false = chart-i shudhu.
 */
export async function applyChange(
  tx: Tx,
  productId: string,
  mutate: () => Promise<unknown>,
  options: { settle: boolean; by: SettleBy },
): Promise<{ settlement: SettlementPreview; candles: CandleChange[] }> {
  const { settle, by } = options;
  const before = await loadSeries(tx, productId, by.now);
  await mutate();
  const after = await loadSeries(tx, productId, by.now);
  const candles = changedCandles(before, after);
  const preview: SettlementPreview = {
    currency: CURRENCY,
    investmentsAffected: 0,
    underpaid: { count: 0, totalCents: 0 },
    overpaid: { count: 0, totalCents: 0, recoverableNowCents: 0, notRecoverableCents: 0, investorsShortCount: 0 },
    candlesChanged: candles.length,
    runningInvestmentsAffected: 0,
  };
  if (!before || !after || !candles.length) return { settlement: preview, candles };

  // Funding round-er investment unit value mane na (lock kora %)
  const running = await tx.listedInvestment.findMany({ where: { productId, status: { in: [...RUNNING] }, returnPercent: null } });
  for (const i of running) {
    const start = valueAt(after, i.createdAt.getTime());
    if (valueAt(before, i.createdAt.getTime()) === start) continue;
    preview.runningInvestmentsAffected++;
    await tx.listedInvestment.update({ where: { id: i.id }, data: { startUnitValue: start } });
  }

  const paid = await tx.listedInvestment.findMany({
    where: { productId, status: 'paid_out', returnPercent: null },
    orderBy: [{ userId: 'asc' }, { paidOutAt: 'asc' }, { id: 'asc' }],
  });
  const wallets = new Map<string, bigint>(); // ek investor-er kayekta investment thakle taka komte thake
  const short = new Set<string>();
  for (const i of paid) {
    const [from, to] = [i.createdAt.getTime(), i.maturesAt.getTime()];
    const start = valueAt(after, from);
    const end = valueAt(after, to);
    if (valueAt(before, from) === start && valueAt(before, to) === end) continue;
    let available = wallets.get(i.userId);
    if (available === undefined) available = (await tx.investorWallet.findUnique({ where: { userId: i.userId } }))?.availableCents ?? 0n;
    const s = settlementOf(i, figuresOf(i, start, end), available);
    if (s.differenceCents === 0n) continue;
    preview.investmentsAffected++;
    if (s.differenceCents > 0n) {
      preview.underpaid.count++;
      preview.underpaid.totalCents += Number(s.differenceCents);
      wallets.set(i.userId, available + s.differenceCents);
    } else {
      preview.overpaid.count++;
      preview.overpaid.totalCents += Number(-s.differenceCents);
      preview.overpaid.recoverableNowCents += Number(s.takenCents);
      preview.overpaid.notRecoverableCents += Number(s.notRecoveredCents);
      if (s.notRecoveredCents > 0n) short.add(i.userId);
      wallets.set(i.userId, available - s.takenCents);
    }
    if (settle) await settleDifference(tx, i.id, end, start, by);
  }
  preview.overpaid.investorsShortCount = short.size;
  return { settlement: preview, candles };
}

class Rollback {
  constructor(readonly value: unknown) {}
}

/** `dryRun` hole `work`-er fol niye shob rollback */
export async function transact<T>(dryRun: boolean, work: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    return await prisma.$transaction(async (tx) => {
      const value = await work(tx);
      if (dryRun) throw new Rollback(value);
      return value;
    }, longTransaction);
  } catch (err) {
    if (err instanceof Rollback) return err.value as T;
    throw err;
  }
}
