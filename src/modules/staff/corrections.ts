/** A55, A56: locked sales period-er correction. Request-er maddhome (requests.ts) */
import type { Request } from 'express';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { clockNow } from '../../lib/clock';
import { notFoundError, parse, validationError } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { actorOf, record } from './core';
import { valuesOf, writeRows, type RowValues } from './sales-rows';
import { applyChange, transact } from './unit-values';

const money = z.number().int().min(-1_000_000_000_000).max(1_000_000_000_000);
const schema = z.object({
  period: z.iso.datetime({ offset: true, error: 'Use the period start.' }),
  unitsSold: z.number().int().min(0).optional(),
  revenueCents: money.min(0).optional(),
  profitCents: money.optional(),
  stockInMarket: z.number().int().min(0).nullable().optional(),
});
export type Correction = z.output<typeof schema>;

async function lockedRow(db: Prisma.TransactionClient | typeof prisma, productId: string, period: string) {
  const row = await db.salesRow.findUnique({ where: { productId_period: { productId, period: new Date(period) } } });
  if (!row) throw notFoundError('There is no sales row for that period.');
  if (!row.lockedAt) throw validationError({ 'changes.period': 'No payout has used this period yet. Edit it directly.' });
  return row;
}

/** Request-er `changes` ar `current` */
export async function checkCorrection(productId: string, input: unknown) {
  const changes = parse(schema, input);
  const row = await lockedRow(prisma, productId, changes.period);
  const old = valuesOf(row);
  const keys = (['unitsSold', 'revenueCents', 'profitCents', 'stockInMarket'] as const).filter((k) => changes[k] !== undefined);
  if (!keys.length) throw validationError({ changes: 'Give at least one new number.' });
  return {
    changes: { ...changes, period: iso(row.period) },
    current: { period: iso(row.period), ...Object.fromEntries(keys.map((k) => [k, old[k]])) },
  };
}

export async function runCorrection(
  tx: Prisma.TransactionClient,
  req: Request,
  product: { id: string; name: string; companyId: string },
  changes: Correction,
  reason: string,
  now: Date,
  requestId?: string,
) {
  const row = await lockedRow(tx, product.id, changes.period);
  const old = valuesOf(row);
  const next: RowValues = {
    unitsSold: changes.unitsSold ?? old.unitsSold,
    revenueCents: changes.revenueCents ?? old.revenueCents,
    profitCents: changes.profitCents ?? old.profitCents,
    stockInMarket: changes.stockInMarket !== undefined ? changes.stockInMarket : old.stockInMarket,
  };
  const actor = actorOf(req);
  const result = await applyChange(
    tx,
    product.id,
    async () => {
      await writeRows(tx, product.id, [{ ...next, period: row.period, interval: row.interval as '1h' | '1d' }], actor);
      // Admin dekhe approve korlo, tai flag chhara hoye gelo
      await tx.salesRow.update({
        where: { productId_period: { productId: product.id, period: row.period } },
        data: { releasedAt: new Date(), releasedById: actor.id, releasedBy: actor },
      });
    },
    { settle: true, by: { actor, reason, now, requestId, ip: req.ip } },
  );
  await record(tx, req, {
    action: 'sales.correct',
    entity: 'SalesRow',
    entityId: `${product.id}|${changes.period}`,
    label: product.name,
    companyId: product.companyId,
    changes: [{ field: changes.period, before: old, after: next }],
    reason,
  });
  return result.settlement;
}

export async function previewCorrection(req: Request, product: { id: string; name: string; companyId: string }, changes: Correction) {
  const now = await clockNow();
  return transact(true, (tx) => runCorrection(tx, req, product, changes, 'preview', now));
}
