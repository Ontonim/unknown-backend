/** Investment (admin docs 07: A97, A98, A102). A99-A101 `invest/admin.ts`-e. */
import { Router } from 'express';
import { z } from 'zod';
import type { ListedInvestment, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { clockNow } from '../../lib/clock';
import { centsToNumber } from '../../lib/cents';
import { grossCentsOf } from '../../lib/payout';
import { floorTo, intervalMs, type Interval } from '../../lib/unitValue';
import { statusAt, toInvestments } from '../invest/dto';
import { loadProduct, windowOf, type LoadedProduct } from '../invest/payout';
import { investmentNotFound, setAutoRenew } from '../invest/service';
import { parse } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { offsetOf, page, permit, reasonField, record, tableQuery } from './core';
import { formulaAt } from './sales-rows';
import { mapLimit } from '../../lib/concurrency';

const STUCK_AFTER_MS = 2 * 3_600_000;
const system = { kind: 'system', id: 'payout', name: 'System', onBehalfOf: null };

/** `InvestmentAdmin` list */
export async function investmentRows(rows: ListedInvestment[], now: Date) {
  const base = await toInvestments(rows, now);
  const [users, products, invested, staff] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: rows.map((r) => r.userId) } }, select: { id: true, username: true, kycCheck: { select: { fullName: true } } } }),
    prisma.listedProduct.findMany({ where: { id: { in: rows.map((r) => r.productId) } }, select: { id: true, companyId: true } }),
    prisma.listedInvestmentEvent.findMany({ where: { investmentId: { in: rows.map((r) => r.id) }, type: 'invested' } }),
    prisma.staffUser.findMany({ select: { id: true, name: true }, where: { kind: 'admin' } }),
  ]);
  const isStuckRow = (r: ListedInvestment) => (r.status === 'active' || r.status === 'calculating') && r.maturesAt.getTime() < now.getTime() - STUCK_AFTER_MS;
  // Calculation-e jei product lage, shudhu segulo, ek shathe
  const needed = [...new Set(rows.filter((r) => r.status === 'paid_out' || isStuckRow(r)).map((r) => r.productId))];
  const loaded = new Map<string, LoadedProduct>(await mapLimit(needed, 3, async (id) => [id, await loadProduct(id, now)] as const));
  // Join Map diye: O(n) (ager loop-e `.find`, O(n²))
  const userOf = new Map(users.map((u) => [u.id, u]));
  const companyOf = new Map(products.map((p) => [p.id, p.companyId]));
  const staffName = new Map(staff.map((s) => [s.id, s.name]));
  const actorOfInvestment = new Map(invested.map((e) => [e.investmentId, e.actorId])); // (investmentId, type) unique

  const result = [];
  for (const [i, r] of rows.entries()) {
    const user = userOf.get(r.userId)!;
    const investor = { id: r.userId, name: user.kycCheck?.fullName ?? user.username };
    const adminId = actorOfInvestment.get(r.id);
    const paid = r.status === 'paid_out';
    const isStuck = isStuckRow(r);

    const p = paid || isStuck ? loaded.get(r.productId)! : null;
    const window = p?.series ? windowOf({ ...p, series: p.series }, r) : null;
    const floorApplied = paid && r.plan === 'low_risk' && grossCentsOf(r.amountCents, r.startUnitValue, r.endUnitValue!) < r.amountCents;
    const formula = p ? formulaAt(p.product.formulas, r.maturesAt.getTime()) : undefined;
    const periods = window?.periods ?? [];

    result.push({
      ...base[i]!,
      status: statusAt(r, now),
      investor,
      productId: r.productId,
      companyId: companyOf.get(r.productId)!,
      transactionFeePercent: r.feePercent,
      createdBy: adminId
        ? { kind: 'admin', id: adminId, name: staffName.get(adminId) ?? 'Admin', onBehalfOf: { kind: 'investor', ...investor } }
        : { kind: 'investor', ...investor, onBehalfOf: null },
      calculation: {
        startUnitValue: r.startUnitValue,
        endUnitValue: paid ? r.endUnitValue : null,
        grossCents: paid ? centsToNumber(grossCentsOf(r.amountCents, r.startUnitValue, r.endUnitValue!)) : null,
        profitCents: paid ? centsToNumber(r.profitCents!) : null,
        lowRiskFloorApplied: floorApplied,
        transactionFeeCents: paid ? centsToNumber(r.transactionFeeCents!) : null,
        payoutCents: paid ? centsToNumber(r.payoutCents!) : null,
        periodsUsed:
          paid && periods.length
            ? { from: iso(new Date(periods[0]!.start)), to: iso(new Date(periods.at(-1)!.end)), count: periods.length }
            : null,
        formulaType: paid ? (formula?.type ?? null) : null,
        settlements: (r.settlements as Prisma.JsonArray | null) ?? [],
      },
      stuck: isStuck
        ? {
            since: iso(new Date(floorTo(r.maturesAt.getTime(), intervalMs((formula?.interval ?? '1h') as Interval)))),
            reason: window?.missing.length ? 'data_missing' : window?.flagged.length ? 'data_flagged' : 'error',
            missingPeriods: (window?.missing ?? []).map((t) => iso(new Date(t))),
          }
        : null,
    });
  }
  return result;
}

export const adminInvestmentsRouter = Router(); // /api/admin/investments

const listQuery = tableQuery.extend({
  status: z.enum(['active', 'calculating', 'paid_out', 'cancelled']).optional(),
  plan: z.enum(['high_risk', 'low_risk']).optional(),
  productId: z.string().max(100).optional(),
  companyId: z.string().max(100).optional(),
  investorId: z.string().max(64).optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
});

// A97
adminInvestmentsRouter.get('/', permit('investment.read'), async (req, res) => {
  const q = parse(listQuery, req.query);
  const now = await clockNow();
  const byStatus: Prisma.ListedInvestmentWhereInput =
    q.status === 'active'
      ? { status: 'active', maturesAt: { gt: now } }
      : q.status === 'calculating'
        ? { OR: [{ status: 'calculating' }, { status: 'active', maturesAt: { lte: now } }] }
        : q.status
          ? { status: q.status }
          : {};
  const where: Prisma.ListedInvestmentWhereInput = {
    AND: [byStatus],
    ...(q.plan ? { plan: q.plan } : {}),
    ...(q.productId ? { productId: q.productId } : {}),
    ...(q.companyId ? { product: { companyId: q.companyId } } : {}),
    ...(q.investorId ? { userId: q.investorId } : {}),
    ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {}),
  };
  const field = q.sort?.replace(/^-/, '');
  const dir = q.sort?.startsWith('-') ? ('desc' as const) : ('asc' as const);
  const orderBy: Prisma.ListedInvestmentOrderByWithRelationInput =
    field === 'amountCents' || field === 'maturesAt' || field === 'createdAt' ? { [field]: dir } : { createdAt: 'desc' };
  const [rows, total] = await Promise.all([
    prisma.listedInvestment.findMany({ where, orderBy: [orderBy, { id: 'asc' }], skip: offsetOf(q.cursor), take: q.limit }),
    prisma.listedInvestment.count({ where }),
  ]);
  res.json(page(await investmentRows(rows, now), q, total));
});

const idParam = z.object({ id: z.string().min(1).max(64) });
async function find(id: string) {
  const row = await prisma.listedInvestment.findUnique({ where: { id } });
  if (!row) throw investmentNotFound();
  return row;
}

// A98
adminInvestmentsRouter.get('/:id', permit('investment.read'), async (req, res) => {
  const row = await find(parse(idParam, req.params).id);
  const [view] = await investmentRows([row], await clockNow());
  const [events, staff] = await Promise.all([
    prisma.listedInvestmentEvent.findMany({ where: { investmentId: row.id }, orderBy: { at: 'asc' } }),
    prisma.staffUser.findMany({ where: { kind: 'admin' }, select: { id: true, name: true } }),
  ]);
  res.json({
    ...view!,
    events: events.map((e) => ({
      type: e.type,
      at: iso(e.at),
      actor: e.actorId
        ? { kind: 'admin', id: e.actorId, name: staff.find((s) => s.id === e.actorId)?.name ?? 'Admin', onBehalfOf: null }
        : e.type === 'invested' || e.type === 'cancelled'
          ? { kind: 'investor', ...view!.investor, onBehalfOf: null }
          : system,
    })),
  });
});

// A102
adminInvestmentsRouter.patch('/:id', permit('investment.cancel'), async (req, res) => {
  const { id } = parse(idParam, req.params);
  const input = parse(z.object({ autoRenew: z.boolean({ error: 'Choose on or off.' }), reason: reasonField }), req.body);
  const row = await find(id);
  await prisma.$transaction(async (tx) => {
    await setAutoRenew(row.userId, id, input.autoRenew, tx);
    await record(tx, req, {
      action: 'investment.auto_renew', entity: 'ListedInvestment', entityId: id, reason: input.reason,
      changes: [{ field: 'autoRenew', before: row.autoRenew, after: input.autoRenew }],
    });
  });
  const [view] = await investmentRows([await find(id)], await clockNow());
  res.json(view);
});

