/** Sales data, CSV import, unit value formula, candle: admin docs 04, A50-A53, A57-A62, A106 */
import { getRules } from '../../lib/settings';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { Prisma, type UnitValueFormula } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { clockNow } from '../../lib/clock';
import { DAY_MS, floorTo, intervalMs, valueAt, type Interval } from '../../lib/unitValue';
import { invalidateCatalog } from '../browse/catalog';
import { seriesInclude, seriesOf } from '../browse/series';
import { RUNNING } from '../invest/dto';
import { ApiError, notFoundError, parse, validationError } from '../vestora/core/errors';
import { iso, newId } from '../vestora/core/format';
import { readMultipart } from '../vestora/core/upload';
import { actorOf, assertStepUp, offsetOf, page, permit, reasonField, record, stepUp, tableQuery } from './core';
import { findProduct, productOf } from './products';
import { intervalAt, salesRowDto, sameValues, unusualCheck, valuesOf, writeRows, type RowValues, type RowWrite } from './sales-rows';
import { applyChange, transact } from './unit-values';

type Product = Awaited<ReturnType<typeof findProduct>>;
const formulasOf = (productId: string) => prisma.unitValueFormula.findMany({ where: { productId }, orderBy: { effectiveFrom: 'asc' } });

/* ---------------------------------- status -------------------------------- */

export type SalesStatus = { lastPeriod: string | null; expectedBy: string | null; late: boolean };

/**
 * Late: porer period shesh howar ek interval por-o row nai (admin docs 04). Onek product ek shathe: shesh row
 * `DISTINCT ON`, formula ar prothom campaign `IN` diye, mot 4 query (product proti 3 + rules-er bodole), Map join.
 */
export async function salesStatuses(productIds: string[], now: Date): Promise<Map<string, SalesStatus>> {
  const ids = [...new Set(productIds)];
  if (!ids.length) return new Map();
  const [lasts, formulas, campaigns, { dataLateAfterMinutes }] = await Promise.all([
    prisma.$queryRaw<{ productId: string; period: Date; interval: string }[]>`
      SELECT DISTINCT ON ("productId") "productId", period, "interval" FROM sales_rows
      WHERE "productId" IN (${Prisma.join(ids)}) ORDER BY "productId", period DESC`,
    prisma.unitValueFormula.findMany({ where: { productId: { in: ids } }, orderBy: { effectiveFrom: 'asc' } }),
    prisma.campaign.findMany({ where: { productId: { in: ids } }, orderBy: [{ productId: 'asc' }, { round: 'asc' }], distinct: ['productId'], select: { productId: true, startsAt: true } }),
    getRules(),
  ]);
  const lastOf = new Map(lasts.map((r) => [r.productId, r]));
  const startOf = new Map(campaigns.map((c) => [c.productId, c.startsAt]));
  const formulasOfProduct = new Map<string, UnitValueFormula[]>();
  for (const f of formulas) {
    const list = formulasOfProduct.get(f.productId);
    if (list) list.push(f);
    else formulasOfProduct.set(f.productId, [f]);
  }
  return new Map(
    ids.map((id): [string, SalesStatus] => {
      const last = lastOf.get(id);
      const startsAt = startOf.get(id);
      const width = intervalMs((last?.interval as Interval) ?? intervalAt(formulasOfProduct.get(id) ?? [], now.getTime()));
      const lastPeriod = last?.period.getTime() ?? (startsAt ? floorTo(startsAt.getTime(), width) - width : null);
      if (lastPeriod === null) return [id, { lastPeriod: null, expectedBy: null, late: false }];
      const expectedBy = lastPeriod + 2 * width;
      return [id, {
        lastPeriod: last ? iso(last.period) : null,
        expectedBy: iso(new Date(expectedBy)),
        late: now.getTime() > expectedBy + dataLateAfterMinutes * 60_000,
      }];
    }),
  );
}

export const salesStatus = async (productId: string, now: Date) => (await salesStatuses([productId], now)).get(productId)!;

/* ---------------------------------- A50, A51 ------------------------------ */

const rangeQuery = z.object({ from: z.iso.datetime({ offset: true }).optional(), to: z.iso.datetime({ offset: true }).optional() });

export const salesRouter = Router(); // /api/company/products

salesRouter.get('/:id/sales', async (req, res) => {
  const q = parse(tableQuery.extend(rangeQuery.shape).extend({ limit: z.coerce.number().int().min(1).max(100).default(100) }), req.query);
  const p = await productOf(req);
  const where: Prisma.SalesRowWhereInput = {
    productId: p.id,
    period: { gte: q.from ? new Date(q.from) : undefined, lte: q.to ? new Date(q.to) : undefined },
  };
  const [rows, total, status] = await Promise.all([
    prisma.salesRow.findMany({ where, orderBy: { period: 'desc' }, skip: offsetOf(q.cursor), take: q.limit }),
    prisma.salesRow.count({ where }),
    salesStatus(p.id, await clockNow()),
  ]);
  res.json({ ...page(rows.map(salesRowDto), q, total), status });
});

/** Boundary ar "shesh hoyeche" check; error code doc moto */
function periodProblem(period: Date, interval: Interval, now: Date) {
  const width = intervalMs(interval);
  if (period.getTime() % width !== 0) return { code: 'period_not_aligned', message: `Use the start of a ${interval === '1h' ? 'full hour' : 'UTC day'}.` };
  if (period.getTime() + width > now.getTime()) return { code: 'period_in_future', message: "This period hasn't ended yet." };
  return null;
}

const LOCKED = 'Paid out already. Ask for a correction.';
const count = z.number({ error: 'Enter a whole number.' }).int('Enter a whole number.').min(0, 'Not below 0.').max(1_000_000_000);
const rowBody = z.object({
  unitsSold: count,
  revenueCents: z.number({ error: 'Enter the revenue.' }).int().min(0, 'Not below 0.').max(1_000_000_000_000),
  profitCents: z.number({ error: 'Enter the profit.' }).int().min(-1_000_000_000_000).max(1_000_000_000_000),
  stockInMarket: count.nullable().default(null),
});

salesRouter.put('/:id/sales/:period', permit('sales.write'), async (req, res) => {
  const body = parse(rowBody, req.body);
  const { period: raw } = parse(z.object({ period: z.iso.datetime({ offset: true, error: 'Use the period start, like 2026-12-01T14:00:00Z.' }) }), req.params);
  const p = await productOf(req);
  const period = new Date(raw);
  const interval = intervalAt(await formulasOf(p.id), period.getTime());
  const problem = periodProblem(period, interval, await clockNow());
  if (problem) throw new ApiError(422, problem.code, problem.message);

  const row = await prisma.$transaction(async (tx) => {
    const old = await tx.salesRow.findUnique({ where: { productId_period: { productId: p.id, period } } });
    if (old?.lockedAt) throw new ApiError(409, 'period_locked', LOCKED);
    const [saved] = await writeRows(tx, p.id, [{ ...body, period, interval }], actorOf(req));
    await record(tx, req, {
      action: 'sales.write', entity: 'SalesRow', entityId: `${p.id}|${iso(period)}`, label: p.name, companyId: p.companyId,
      changes: [{ field: iso(period), before: old ? valuesOf(old) : null, after: body }],
    });
    return saved!;
  });
  invalidateCatalog(p.id);
  res.json(salesRowDto(row));
});

/* ---------------------------------- A52, A53 ------------------------------ */

const HEADER = 'period,unitsSold,revenue,profit,stockInMarket';
const MAX_ROWS = 10_000;
const MAX_CSV = 5 * 1024 * 1024;

type ImportRow = {
  row: number;
  period: string | null;
  action: 'new' | 'change' | 'unchanged' | 'error';
  message: string | null;
  before: Partial<RowValues> | null;
  after: RowValues | null;
};

const cellsOf = (line: string) => line.split(',').map((c) => c.trim().replace(/^"(.*)"$/, '$1'));

/** "1405.00" -> 140500. Ana-r por 2 ghor porjonto */
function toCents(value: string, name: string): number | string {
  const m = /^(-)?(\d{1,10})(?:\.(\d{1,2}))?$/.exec(value);
  if (!m) return `${name} "${value}" isn't a number`;
  const cents = Number(m[2]) * 100 + Number((m[3] ?? '').padEnd(2, '0'));
  return m[1] ? -cents : cents;
}
const toCount = (value: string, name: string): number | string => (/^\d{1,9}$/.test(value) ? Number(value) : `${name} "${value}" isn't a whole number`);

function parseLine(line: string, interval: (at: number) => Interval, now: Date): { period: Date | null; values?: RowValues; interval?: Interval; error?: string } {
  const [periodText = '', units = '', revenue = '', profit = '', stock = '', ...extra] = cellsOf(line);
  const m = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2})(?::00)?Z?)?$/.exec(periodText);
  const period = m ? new Date(`${m[1]}T${m[2] ?? '00:00'}:00Z`) : null;
  if (!period || Number.isNaN(period.getTime())) return { period: null, error: `period "${periodText}" isn't a date` };
  const width = interval(period.getTime());
  const problem = periodProblem(period, width, now);
  if (problem) return { period, error: problem.message };
  if (extra.length) return { period, error: 'Too many columns.' };
  const parsed = [toCount(units, 'unitsSold'), toCents(revenue, 'revenue'), toCents(profit, 'profit'), stock === '' ? null : toCount(stock, 'stockInMarket')];
  const error = parsed.find((v): v is string => typeof v === 'string');
  if (error) return { period, error };
  const [unitsSold, revenueCents, profitCents, stockInMarket] = parsed as [number, number, number, number | null];
  if (revenueCents < 0) return { period, error: 'revenue cannot be negative' };
  return { period, interval: width, values: { unitsSold, revenueCents, profitCents, stockInMarket } };
}

async function previewCsv(p: Product, text: string): Promise<ImportRow[]> {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  if (lines[0]?.replace(/\s|"/g, '') !== HEADER) throw validationError({ file: `The first line must be: ${HEADER}` });
  const data = lines.map((line, i) => ({ line, row: i + 1 })).slice(1).filter((l) => l.line.trim());
  if (!data.length) throw validationError({ file: 'The file has no rows.' });
  if (data.length > MAX_ROWS) throw validationError({ file: 'Up to 10,000 rows.' });

  const [formulas, existing, now] = [await formulasOf(p.id), await prisma.salesRow.findMany({ where: { productId: p.id }, orderBy: { period: 'asc' } }), await clockNow()];
  const byPeriod = new Map(existing.map((r) => [r.period.getTime(), r]));
  const parsed = data.map((l) => ({ row: l.row, ...parseLine(l.line, (at) => intervalAt(formulas, at), now) }));
  const seen = new Map<number, number>();
  for (const x of parsed) if (x.period) seen.set(x.period.getTime(), (seen.get(x.period.getTime()) ?? 0) + 1);

  // Warning-er average-e file-er row-o dhora hoy
  const history = new Map<number, { period: Date; revenueCents: bigint; profitCents: bigint }>(byPeriod);
  for (const x of parsed) {
    if (x.values) history.set(x.period!.getTime(), { period: x.period!, revenueCents: BigInt(x.values.revenueCents), profitCents: BigInt(x.values.profitCents) });
  }
  const isUnusual = unusualCheck([...history.values()]);
  const { unusualValueFactor } = await getRules();

  return parsed.map((x): ImportRow => {
    const period = x.period ? iso(x.period) : null;
    const old = x.period ? byPeriod.get(x.period.getTime()) : undefined;
    const fail = (message: string): ImportRow => ({ row: x.row, period, action: 'error', message, before: null, after: null });
    if (x.error) return fail(x.error);
    if (seen.get(x.period!.getTime())! > 1) return fail('This period is in the file twice.');
    const values = x.values!;
    if (old && sameValues(valuesOf(old), values)) return { row: x.row, period, action: 'unchanged', message: null, before: null, after: values };
    if (old?.lockedAt) return fail(LOCKED);
    return {
      row: x.row,
      period,
      action: old ? 'change' : 'new',
      message: isUnusual({ period: x.period!, ...values }, unusualValueFactor),
      before: old ? valuesOf(old) : null,
      after: values,
    };
  });
}

const summaryOf = (rows: ImportRow[]) => ({
  rows: rows.length,
  new: rows.filter((r) => r.action === 'new').length,
  changed: rows.filter((r) => r.action === 'change').length,
  unchanged: rows.filter((r) => r.action === 'unchanged').length,
  errors: rows.filter((r) => r.action === 'error').length,
  warnings: rows.filter((r) => r.action !== 'error' && r.message).length,
});

const importDto = (i: { id: string; expiresAt: Date; summary: Prisma.JsonValue; rows: Prisma.JsonValue; committedAt: Date | null }) => ({
  importId: i.id,
  expiresAt: iso(i.expiresAt),
  summary: i.summary,
  rows: i.rows,
  committedAt: i.committedAt && iso(i.committedAt),
});

salesRouter.post('/:id/sales/import', permit('sales.write'), async (req, res) => {
  const p = await productOf(req);
  const tooLarge = () => new ApiError(413, 'file_too_large', 'The file is too large. The limit is 5 MB.');
  const form = await readMultipart(req, { field: 'file', maxBodyBytes: MAX_CSV + 64 * 1024, tooLarge });
  const file = form.get('file');
  if (!file || typeof file === 'string') throw validationError({ file: 'Choose a CSV file.' });
  if (file.size > MAX_CSV) throw tooLarge();
  const rows = await previewCsv(p, await file.text());
  const created = await prisma.salesImport.create({
    data: { id: newId('imp'), productId: p.id, rows: rows as unknown as Prisma.InputJsonValue, summary: summaryOf(rows), expiresAt: new Date(Date.now() + 3_600_000) },
  });
  res.status(201).json(importDto(created));
});

salesRouter.post('/:id/sales/import/:importId/commit', permit('sales.write'), async (req, res) => {
  const p = await productOf(req);
  const found = await prisma.salesImport.findFirst({ where: { id: String(req.params.importId), productId: p.id } });
  if (!found) throw notFoundError('This import does not exist.');
  if (found.committedAt) {
    res.json(importDto(found));
    return;
  }
  if (found.expiresAt <= new Date()) throw new ApiError(410, 'import_expired', 'This preview has expired. Upload the file again.');
  const formulas = await formulasOf(p.id);

  const committed = await prisma.$transaction(
    async (tx) => {
      const claimed = await tx.salesImport.updateMany({ where: { id: found.id, committedAt: null }, data: { committedAt: new Date() } });
      if (claimed.count !== 1) return tx.salesImport.findUniqueOrThrow({ where: { id: found.id } });
      // Preview-er por kono period lock hoye thakle seta error
      const locked = new Set((await tx.salesRow.findMany({ where: { productId: p.id, lockedAt: { not: null } }, select: { period: true } })).map((r) => r.period.getTime()));
      const rows = (found.rows as unknown as ImportRow[]).map((r) =>
        r.action === 'change' && locked.has(Date.parse(r.period!)) ? { ...r, action: 'error' as const, message: LOCKED } : r,
      );
      const writes: RowWrite[] = rows
        .filter((r) => r.action === 'new' || r.action === 'change')
        .map((r) => {
          const period = new Date(r.period!);
          return { ...r.after!, period, interval: intervalAt(formulas, period.getTime()) };
        });
      await writeRows(tx, p.id, writes, actorOf(req));
      // Audit-e prothom 200: age kete tarpor Map lookup (ager protita write-e rows.find, O(N²))
      const before = new Map(rows.map((r) => [r.period, r.before]));
      await record(tx, req, {
        action: 'sales.write', entity: 'SalesImport', entityId: found.id, label: p.name, companyId: p.companyId,
        changes: writes.slice(0, 200).map((w) => ({ field: iso(w.period), before: before.get(iso(w.period)) ?? null, after: w.revenueCents })),
      });
      return tx.salesImport.update({ where: { id: found.id }, data: { rows: rows as unknown as Prisma.InputJsonValue, summary: summaryOf(rows) } });
    },
    { maxWait: 10_000, timeout: 120_000 },
  );
  invalidateCatalog(p.id);
  res.json(importDto(committed));
});

/* ---------------------------------- formula ------------------------------- */

const formulaDto = (formulas: UnitValueFormula[], now: Date) => {
  const current = [...formulas].reverse().find((f) => f.effectiveFrom <= now) ?? formulas[0];
  const one = (f: UnitValueFormula) => ({
    type: f.type,
    startUnitValue: f.startUnitValue,
    interval: f.interval,
    maxChangePercent: f.maxChangePercent,
    effectiveFrom: iso(f.effectiveFrom),
    setBy: f.setBy,
    reason: f.reason,
  });
  return current
    ? { type: current.type, startUnitValue: current.startUnitValue, interval: current.interval, maxChangePercent: current.maxChangePercent, effectiveFrom: iso(current.effectiveFrom), history: formulas.map(one) }
    : { type: 'profit_based', startUnitValue: 100, interval: '1h', maxChangePercent: 2, effectiveFrom: null, history: [] };
};

// A57
salesRouter.get('/:id/unit-value-formula', async (req, res) => {
  const p = await productOf(req);
  res.json(formulaDto(await formulasOf(p.id), await clockNow()));
});

/* ---------------------------------- candles ------------------------------- */

async function adminCandles(productId: string, from: Date, to: Date, now: Date, db: Prisma.TransactionClient | typeof prisma = prisma) {
  const product = await db.listedProduct.findUniqueOrThrow({ where: { id: productId }, include: seriesInclude });
  const series = seriesOf(product, now.getTime());
  if (!series) return [];
  // Shudhu range-er candle-e lage emon paid investment: shuru/shesh [from, to + 2 din) (period shesh + width porjonto, width <= 1 din)
  const near = { gte: from, lt: new Date(to.getTime() + 2 * DAY_MS) };
  const paid = await db.listedInvestment.findMany({
    where: { productId, status: 'paid_out', OR: [{ createdAt: near }, { maturesAt: near }] },
    select: { createdAt: true, maturesAt: true },
  });
  // width -> paid investment-er shuru/shesh-er period boundary: candle proti O(1) (ager protita candle-e shob investment)
  const usedAt = new Map<number, Set<number>>();
  const usedBoundaries = (width: number) => {
    let set = usedAt.get(width);
    if (!set) usedAt.set(width, (set = new Set(paid.flatMap((i) => [floorTo(i.createdAt.getTime(), width), floorTo(i.maturesAt.getTime(), width)]))));
    return set;
  };
  const edits = new Map(product.overrides.map((o) => [o.t.getTime(), o]));
  const manual = new Set(product.manual.map((m) => m.period.getTime()));
  let previous = series.startValue;
  const out = [];
  for (const period of series.periods) {
    const open = period.edited?.o ?? previous;
    previous = period.close;
    if (period.start < from.getTime() || period.start > to.getTime()) continue;
    const width = period.end - period.start;
    const edit = edits.get(period.start);
    out.push({
      t: iso(new Date(period.start)),
      o: open,
      h: period.edited?.h ?? Math.max(open, period.close),
      l: period.edited?.l ?? Math.min(open, period.close),
      c: period.close,
      source: edit || manual.has(period.start) ? 'manual' : 'formula',
      editedBy: edit?.editedBy ?? null,
      // Paid-out investment ei period-er sesh value diye shuru ba sesh hoyeche
      usedInPayouts: usedBoundaries(width).has(period.end),
    });
  }
  return out;
}

// A60
salesRouter.get('/:id/candles', async (req, res) => {
  const q = parse(rangeQuery, req.query);
  const p = await productOf(req);
  const now = await clockNow();
  const to = q.to ? new Date(q.to) : now;
  const from = q.from ? new Date(q.from) : new Date(to.getTime() - 7 * DAY_MS);
  res.json((await adminCandles(p.id, from, to, now)).slice(-1000));
});

/* ----------------------------------- admin -------------------------------- */

export const adminUnitValueRouter = Router(); // /api/admin/products
const anyProduct = (req: Request) => findProduct(prisma, String(req.params.id));

const formulaBody = z.object({
  type: z.enum(['profit_based', 'revenue_based', 'manual']),
  startUnitValue: z.number().positive().max(1_000_000_000).default(100),
  interval: z.enum(['1h', '1d']),
  maxChangePercent: z.number().positive().max(100).optional(),
  effectiveFrom: z.iso.datetime({ offset: true }).optional(),
});

const defaultChange = (interval: Interval) => (interval === '1h' ? 2 : 10);

function assertFormula(p: Product, type: string) {
  if (type === 'revenue_based' && p.marginPercent === null) throw validationError({ type: 'Set the margin first' });
  if (!p.campaigns.length) throw new ApiError(409, 'invalid_campaign_status', 'Approve the product first.');
}

const runningCount = (productId: string) => prisma.listedInvestment.count({ where: { productId, status: { in: [...RUNNING] } } });

// A58: shesh 30 din dui bhabe aka
adminUnitValueRouter.post('/:id/unit-value-formula/preview', permit('unit_value.edit'), async (req, res) => {
  const body = parse(formulaBody, req.body);
  const p = await anyProduct(req);
  assertFormula(p, body.type);
  const now = await clockNow();
  const product = await prisma.listedProduct.findUniqueOrThrow({ where: { id: p.id }, include: seriesInclude });
  const width = intervalMs(body.interval);
  const from = floorTo(now.getTime() - 30 * DAY_MS, width);
  const start = product.campaigns[0]!.startsAt.getTime();
  const effectiveFrom = new Date(Math.max(from, floorTo(start, width)));
  const proposed = {
    productId: p.id,
    effectiveFrom,
    type: body.type,
    startUnitValue: body.startUnitValue,
    interval: body.interval,
    maxChangePercent: body.maxChangePercent ?? defaultChange(body.interval),
    setBy: null,
    reason: null,
  };
  const draw = (formulas: typeof product.formulas) => {
    const series = seriesOf({ ...product, formulas }, now.getTime());
    if (!series) return [];
    let previous = valueAt(series, from);
    return series.periods
      .filter((x) => x.start >= from)
      .map((x) => {
        const o = previous;
        previous = x.close;
        return { t: iso(new Date(x.start)), o, h: Math.max(o, x.close), l: Math.min(o, x.close), c: x.close };
      });
  };
  res.json({
    current: draw(product.formulas),
    proposed: draw([...product.formulas.filter((f) => f.effectiveFrom < effectiveFrom), proposed]),
    runningInvestmentsAffected: await runningCount(p.id),
  });
});

// A59
adminUnitValueRouter.put('/:id/unit-value-formula', permit('unit_value.edit'), stepUp, async (req, res) => {
  const body = parse(formulaBody.extend({ reason: reasonField }), req.body);
  const p = await anyProduct(req);
  assertFormula(p, body.type);
  const now = await clockNow();
  const width = intervalMs(body.interval);
  const start = p.campaigns[0]!.startsAt;
  const notStarted = start > now;
  const wanted = body.effectiveFrom ? Date.parse(body.effectiveFrom) : now.getTime();
  if (!notStarted && body.effectiveFrom && wanted < floorTo(now.getTime(), width)) {
    throw validationError({ effectiveFrom: "This can't be in the past." });
  }
  // Boundary-te: majhkhane dile porer boundary
  const effectiveFrom = new Date(notStarted ? floorTo(start.getTime(), width) : Math.ceil(wanted / width) * width);
  const values = {
    type: body.type,
    startUnitValue: body.startUnitValue,
    interval: body.interval,
    maxChangePercent: body.maxChangePercent ?? defaultChange(body.interval),
    setBy: actorOf(req),
    reason: body.reason,
  };
  await prisma.$transaction(async (tx) => {
    const old = await tx.unitValueFormula.findMany({ where: { productId: p.id }, orderBy: { effectiveFrom: 'asc' } });
    // Shuru na hole purono shob bad; na hole shudhu porer (ekhono cholu hoy nai) gulo
    await tx.unitValueFormula.deleteMany({ where: { productId: p.id, ...(notStarted ? {} : { effectiveFrom: { gte: effectiveFrom } }) } });
    await tx.unitValueFormula.create({ data: { productId: p.id, effectiveFrom, ...values } });
    const last = old.at(-1);
    await record(tx, req, {
      action: 'unit_value.formula', entity: 'ListedProduct', entityId: p.id, label: p.name, companyId: p.companyId, reason: body.reason,
      changes: [{
        field: 'formula',
        before: last ? { type: last.type, interval: last.interval, maxChangePercent: last.maxChangePercent } : null,
        after: { type: values.type, interval: values.interval, maxChangePercent: values.maxChangePercent, effectiveFrom: iso(effectiveFrom) },
      }],
    });
  });
  invalidateCatalog(p.id);
  res.json(formulaDto(await formulasOf(p.id), now));
});

const settleFields = { settlePayouts: z.boolean().optional(), dryRun: z.boolean().default(false), reason: reasonField };
const needSettleChoice = () => validationError({ settlePayouts: 'Paid-out investments used this. Choose whether to settle them.' });

/** A61, A62-er ek-i kaj: bodlao, hisab koro, dryRun hole ferot */
async function editSeries(req: Request, p: Product, body: { settlePayouts?: boolean; dryRun: boolean; reason: string }, used: boolean, mutate: (tx: Prisma.TransactionClient) => Promise<unknown>) {
  if (!body.dryRun) await assertStepUp(req);
  const now = await clockNow();
  const by = { actor: actorOf(req), reason: body.reason, now, ip: req.ip };
  const result = await transact(body.dryRun, async (tx) => {
    const result = await applyChange(tx, p.id, () => mutate(tx), { settle: body.settlePayouts === true, by });
    if (!body.dryRun && body.settlePayouts === undefined && (used || result.settlement.investmentsAffected > 0)) throw needSettleChoice();
    return result;
  });
  if (!body.dryRun) invalidateCatalog(p.id);
  return result;
}

// A61
adminUnitValueRouter.put('/:id/candles/:t', permit('unit_value.edit'), async (req, res) => {
  const value = z.number().positive('Above 0.').max(1_000_000_000);
  const body = parse(
    z.object({ o: value, h: value, l: value, c: value, ...settleFields })
      .refine((v) => v.l <= v.o && v.o <= v.h, { path: ['o'], message: 'Between low and high.' })
      .refine((v) => v.l <= v.c && v.c <= v.h, { path: ['c'], message: 'Between low and high.' }),
    req.body,
  );
  const p = await anyProduct(req);
  const now = await clockNow();
  const t = new Date(String(req.params.t));
  const [candle] = Number.isNaN(t.getTime()) ? [] : await adminCandles(p.id, t, t, now);
  if (!candle) throw notFoundError('There is no finished candle at that time.');
  const edit = { o: body.o, h: body.h, l: body.l, c: body.c };

  const result = await editSeries(req, p, body, candle.usedInPayouts, async (tx) => {
    await tx.candleOverride.upsert({
      where: { productId_t: { productId: p.id, t } },
      create: { productId: p.id, t, ...edit, editedBy: actorOf(req) },
      update: { ...edit, editedBy: actorOf(req), editedAt: new Date() },
    });
    if (!body.dryRun) {
      await record(tx, req, {
        action: 'unit_value.edit', entity: 'Candle', entityId: `${p.id}|${iso(t)}`, label: p.name, companyId: p.companyId, reason: body.reason,
        changes: [{ field: iso(t), before: { o: candle.o, h: candle.h, l: candle.l, c: candle.c }, after: edit }],
      });
    }
  });
  if (body.dryRun) {
    res.json({ ...result.settlement, candles: result.candles });
    return;
  }
  res.json((await adminCandles(p.id, t, t, now))[0]);
});

// A62
adminUnitValueRouter.post('/:id/unit-value/recalculate', permit('unit_value.edit'), async (req, res) => {
  const body = parse(z.object({ from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }), ...settleFields }), req.body);
  const [from, to] = [new Date(body.from), new Date(body.to)];
  if (to < from) throw validationError({ to: 'After the start.' });
  const p = await anyProduct(req);
  const used = (await adminCandles(p.id, from, to, await clockNow())).some((c) => c.source === 'manual' && c.usedInPayouts);
  const result = await editSeries(req, p, body, used, async (tx) => {
    await tx.candleOverride.deleteMany({ where: { productId: p.id, t: { gte: from, lte: to } } });
    if (!body.dryRun) {
      await record(tx, req, {
        action: 'unit_value.recalculate', entity: 'ListedProduct', entityId: p.id, label: p.name, companyId: p.companyId, reason: body.reason,
        changes: [{ field: 'range', before: null, after: { from: body.from, to: body.to } }],
      });
    }
  });
  res.json({ ...result.settlement, candles: result.candles });
});

/* ------------------------------------ A106 -------------------------------- */

export const testSalesRouter = Router(); // /api/admin/test/products

testSalesRouter.post('/:id/generate-sales', async (req, res) => {
  const body = parse(z.object({ days: z.number().int().min(1).max(90), averageRevenueCents: z.number().int().min(1).max(1_000_000_000) }), req.body);
  const p = await anyProduct(req);
  const now = await clockNow();
  const formulas = await formulasOf(p.id);
  const interval = intervalAt(formulas, now.getTime());
  const width = intervalMs(interval);
  const end = floorTo(now.getTime(), width);
  const started = p.campaigns[0]?.startsAt.getTime() ?? 0;
  const from = Math.max(end - body.days * DAY_MS, floorTo(started, width));
  const have = new Set((await prisma.salesRow.findMany({ where: { productId: p.id, period: { gte: new Date(from) } }, select: { period: true } })).map((r) => r.period.getTime()));
  const margin = (p.marginPercent ?? 18) / 100;
  const rows: RowWrite[] = [];
  for (let t = from; t < end && rows.length < MAX_ROWS; t += width) {
    if (have.has(t)) continue;
    const revenueCents = Math.round(body.averageRevenueCents * (0.8 + Math.random() * 0.4));
    rows.push({
      period: new Date(t),
      interval,
      unitsSold: Math.max(1, Math.round(revenueCents / Number(p.priceCents ?? 500n))),
      revenueCents,
      profitCents: Math.round(revenueCents * margin),
      stockInMarket: p.stockInMarket,
    });
  }
  await prisma.$transaction(async (tx) => {
    await writeRows(tx, p.id, rows, actorOf(req));
    await record(tx, req, { action: 'test.generate_sales', entity: 'ListedProduct', entityId: p.id, label: p.name, companyId: p.companyId });
  }, { maxWait: 10_000, timeout: 120_000 });
  invalidateCatalog(p.id);
  res.json({ created: rows.length });
});
