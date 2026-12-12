/**
 * Money flow (admin docs 09: A115-A124). Shob balance `platform_ledger` theke: account-er net = ashlo - gelo.
 * Hand-e kora entry-i shudhu ulto entry diye thik hoy; kichu mucha hoy na.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { Prisma, type PlatformLedgerEntry } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { clockNow } from '../../lib/clock';
import { centsToNumber, CURRENCY } from '../../lib/cents';
import { runIdempotent } from '../../lib/idempotency';
import { cacheGetOrSet } from '../../lib/cache';
import { liveVersion } from '../../lib/live';
import { getRules } from '../../lib/settings';
import { DAY_MS, intervalMs, type Interval } from '../../lib/unitValue';
import { RUNNING } from '../invest/dto';
import { AVAILABLE, companyAccount, EXPENSES, OUTSIDE, PENDING, poolAccount, RESERVE, REVENUE } from '../invest/ledger';
import { ApiError, notFoundError, parse, validationError } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { mailAdmins, offsetOf, page, permit, reasonField, reasonOf, record, stepUp, tableQuery } from './core';
import { mapLimit } from '../../lib/concurrency';
import { companyLedgers, companyRounds, roundExposureCents } from './rounds';
import { chainOn } from '../chain';
import { CHAIN_NETWORKS } from '../chain/types';
import { claimReserveTx, markReserveUnmatched, verifyReserveTx } from '../chain/reserve';

type Db = Prisma.TransactionClient | typeof prisma;

const MANUAL = ['reserve_top_up', 'reserve_withdrawal', 'revenue_transfer', 'company_sent', 'company_received', 'expense'];

/* ---------------------------------- balance -------------------------------- */

export async function accountNets(db: Db = prisma) {
  const rows = await db.$queryRaw<{ account: string; cents: bigint }[]>`
    SELECT account, SUM(cents)::bigint AS cents FROM (
      SELECT "toAccount" AS account, "amountCents" AS cents FROM platform_ledger
      UNION ALL SELECT "fromAccount", -"amountCents" FROM platform_ledger
    ) m GROUP BY account`;
  return new Map(rows.map((r) => [r.account, r.cents]));
}

/** Doc 09 "Matches": prottek account jar sathe mila uchit */
export async function checkLedger() {
  // Ek snapshot-e porte hobe, na hole majher payment parthokko dekhabe
  const [nets, wallets, pools] = await prisma.$transaction(
    async (tx) => [
      await accountNets(tx),
      await tx.investorWallet.aggregate({ _sum: { availableCents: true, pendingCents: true } }),
      await tx.listedInvestment.groupBy({ by: ['productId'], where: { status: { in: [...RUNNING] } }, _sum: { amountCents: true } }),
    ] as const,
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
  const expected = new Map<string, bigint>([
    [AVAILABLE, wallets._sum.availableCents ?? 0n],
    [PENDING, wallets._sum.pendingCents ?? 0n],
    ...pools.map((p): [string, bigint] => [poolAccount(p.productId), p._sum.amountCents ?? 0n]),
  ]);
  for (const account of nets.keys()) if (account.startsWith('product_pool:') && !expected.has(account)) expected.set(account, 0n);
  const differences = [...expected]
    .map(([account, cents]) => ({ account, differenceCents: (nets.get(account) ?? 0n) - cents }))
    .filter((d) => d.differenceCents !== 0n);
  const total = differences.reduce((n, d) => n + (d.differenceCents < 0n ? -d.differenceCents : d.differenceCents), 0n);
  return { nets, differences, balanced: !differences.length, differenceCents: centsToNumber(total), checkedAt: iso(new Date()) };
}

/* -------------------------------- entry dto -------------------------------- */

async function entryDtos(rows: PlatformLedgerEntry[]) {
  const staff = await prisma.staffUser.findMany({ where: { id: { in: rows.flatMap((r) => r.actorId ?? []) } }, select: { id: true, name: true } });
  return rows.map((r) => {
    const name = staff.find((s) => s.id === r.actorId)?.name;
    return {
      id: r.id,
      at: iso(r.at),
      type: r.type,
      from: r.fromAccount,
      to: r.toAccount,
      amountCents: centsToNumber(r.amountCents),
      investorId: r.userId,
      investmentId: r.investmentId,
      productId: r.productId,
      companyId: r.companyId,
      reference: r.reference,
      note: r.note,
      by: name ? { kind: 'admin', id: r.actorId, name, onBehalfOf: null } : { kind: 'system', id: r.type, name: 'System', onBehalfOf: null },
      reversesId: r.reversesId,
      details: r.meta,
    };
  });
}

/* ----------------------------- company funding ----------------------------- */

/** Due period-er investor share (browse/company.ts-er "paidToInvestorsCents" niyom) */
export async function companyFunding(companyId: string, now: Date) {
  // Shob query ek shathe (protita Supabase query ~150 ms). Sales row ekhon porjonto ana hoy; due na hoya gulo niche bad jay
  const [{ companyPaymentDueDays }, products, entries, rows, rounds] = await Promise.all([
    getRules(),
    prisma.listedProduct.findMany({ where: { companyId }, select: { id: true, name: true, investorSharePercent: true }, orderBy: { createdAt: 'asc' } }),
    prisma.platformLedgerEntry.findMany({ where: { companyId }, orderBy: [{ at: 'desc' }, { id: 'desc' }] }),
    prisma.salesRow.findMany({
      where: { product: { companyId }, period: { lte: now } },
      orderBy: { period: 'asc' },
      select: { productId: true, period: true, interval: true, profitCents: true },
    }),
    companyRounds(companyId),
  ]);
  const due = companyPaymentDueDays * DAY_MS;
  const reversed = new Set(entries.flatMap((e) => e.reversesId ?? []));
  const live = entries.filter((e) => !reversed.has(e.id) && (e.type === 'company_sent' || e.type === 'company_received'));
  const sum = (type: string, productId?: string) =>
    live.reduce((n, e) => (e.type === type && (productId === undefined || e.productId === productId) ? n + e.amountCents : n), 0n);

  const periods: { end: number; share: bigint }[] = [];
  const byProduct = products.map((p) => {
    const share = BigInt(Math.round(p.investorSharePercent * 10_000));
    let owed = 0n;
    let through: number | null = null;
    for (const r of rows.filter((x) => x.productId === p.id)) {
      const end = r.period.getTime() + intervalMs(r.interval as Interval);
      if (end > now.getTime() - due) continue;
      const cents = r.profitCents > 0n ? (r.profitCents * share) / 1_000_000n : 0n;
      owed += cents;
      through = Math.max(through ?? 0, end);
      periods.push({ end, share: cents });
    }
    const sent = sum('company_sent', p.id);
    const received = sum('company_received', p.id);
    return {
      productId: p.id,
      name: p.name,
      sentCents: centsToNumber(sent),
      profitShareDueCents: centsToNumber(owed),
      receivedCents: centsToNumber(received),
      outstandingCents: centsToNumber(owed > received ? owed - received : 0n),
      dueThrough: through === null ? null : iso(new Date(through)),
    };
  });
  const totalDue = periods.reduce((n, p) => n + p.share, 0n);
  const received = sum('company_received');
  // Shobcheye purono je period-er taka ekhono ashe ni
  let running = 0n;
  const oldest = periods.sort((a, b) => a.end - b.end).find((p) => (running += p.share) > received);
  return {
    currency: CURRENCY,
    companyId,
    sentCents: centsToNumber(sum('company_sent')),
    profitShareDueCents: centsToNumber(totalDue),
    receivedCents: centsToNumber(received),
    outstandingCents: centsToNumber(totalDue > received ? totalDue - received : 0n),
    oldestDueAt: oldest ? iso(new Date(oldest.end + due)) : null,
    byProduct,
    // Funding round (admin docs 09, "Round money"): pathano, ferot, baki ar reserve-er dena
    rounds,
    roundDebtCents: rounds.reduce((n, r) => n + r.debtCents, 0),
    // Shob round mile: positive = admin company-ke debe, negative = company admin-ke debe (0016)
    balanceCents: rounds.reduce((n, r) => n + r.balanceCents, 0),
    entries: await entryDtos(entries.filter((e) => ROUND_ENTRY_TYPES.includes(e.type))),
  };
}

const ROUND_ENTRY_TYPES = ['company_sent', 'company_received', 'round_release', 'round_repayment', 'round_debt_repaid'];

export async function companiesBehind(now: Date) {
  const companies = await prisma.listedCompany.findMany({ select: { id: true, name: true } });
  const fundings = await mapLimit(companies, 3, async (c) => ({ c, f: await companyFunding(c.id, now) }));
  return fundings
    .filter(({ f }) => f.outstandingCents > 0 || f.roundDebtCents > 0)
    .map(({ c, f }) => ({ companyId: c.id, name: c.name, outstandingCents: f.outstandingCents + f.roundDebtCents, oldestDueAt: f.oldestDueAt }));
}

/** Protiti company-r hisab bhari (company prati ~5 query): live change porjonto ek-i uttor */
export async function cachedCompaniesBehind(now: Date) {
  return (await cacheGetOrSet(`companies:behind:${liveVersion()}`, 30, () => companiesBehind(now))).data;
}

/* --------------------------------- treasury -------------------------------- */

export const adminTreasuryRouter = Router(); // /api/admin/treasury

// A115
adminTreasuryRouter.get('/', permit('treasury.read'), async (_req, res) => {
  const [now, check] = await Promise.all([clockNow(), checkLedger()]);
  const net = (account: string) => check.nets.get(account) ?? 0n;
  const group = (prefix: string) => [...check.nets].filter(([a]) => a.startsWith(prefix));
  const total = (list: [string, bigint][]) => list.reduce((n, [, c]) => n + c, 0n);
  const pools = group('product_pool:').filter(([, c]) => c !== 0n);
  const [products, costs, rules, behind, exposure, ledgers, flows, paidOut] = await Promise.all([
    prisma.listedProduct.findMany({ where: { id: { in: pools.map(([a]) => a.slice('product_pool:'.length)) } }, select: { id: true, name: true, company: { select: { name: true } } } }),
    prisma.platformLedgerEntry.groupBy({ by: ['type', 'fromAccount'], where: { type: { in: ['low_risk_protection', 'not_recovered', 'settlement'] } }, _sum: { memoCents: true, amountCents: true } }),
    getRules(),
    cachedCompaniesBehind(now),
    roundExposureCents(),
    companyLedgers(),
    prisma.platformLedgerEntry.groupBy({ by: ['type'], where: { type: { in: ['invest', 'invest_cancel', 'round_release', 'round_repayment', 'company_sent', 'company_received'] } }, _sum: { amountCents: true } }),
    prisma.listedInvestment.aggregate({ where: { status: 'paid_out' }, _sum: { payoutCents: true } }),
  ]);
  const flow = (type: string) => flows.find((f) => f.type === type)?._sum.amountCents ?? 0n;
  const cost = (type: string, pick: 'memoCents' | 'amountCents', from?: string) =>
    centsToNumber(costs.filter((c) => c.type === type && (!from || c.fromAccount === from)).reduce((n, c) => n + (c._sum[pick] ?? 0n), 0n));
  res.json({
    currency: CURRENCY,
    balances: {
      reserveFundCents: centsToNumber(net(RESERVE)),
      platformRevenueCents: centsToNumber(net(REVENUE)),
      investorAvailableCents: centsToNumber(net(AVAILABLE)),
      investorPendingCents: centsToNumber(net(PENDING)),
      frozenInProductsCents: centsToNumber(total(pools)),
      netSentToCompaniesCents: centsToNumber(total(group('company:'))),
    },
    // Admin-er wallet alada alada bhage (0016): kon taka kothay
    adminWallet: {
      fundingRaisedCents: centsToNumber(flow('invest') - flow('invest_cancel')),
      paidToInvestorsCents: centsToNumber(paidOut._sum.payoutCents ?? 0n),
      paidToCompaniesCents: centsToNumber(flow('round_release') + flow('company_sent')),
      receivedFromCompaniesCents: centsToNumber(flow('round_repayment') + flow('company_received')),
      reserveFundCents: centsToNumber(net(RESERVE)),
      investorWalletsCents: centsToNumber(net(AVAILABLE) + net(PENDING)),
      runningInvestmentsCents: centsToNumber(total(pools)),
      platformRevenueCents: centsToNumber(net(REVENUE)),
      companiesOweCents: ledgers.reduce((n, c) => n + (c.balanceCents < 0 ? -c.balanceCents : 0), 0),
      adminOwesCompaniesCents: ledgers.reduce((n, c) => n + (c.balanceCents > 0 ? c.balanceCents : 0), 0),
      debtToReserveCents: ledgers.reduce((n, c) => n + c.debtCents, 0),
    },
    companies: ledgers,
    products: products.map((p) => ({ productId: p.id, name: p.name, companyName: p.company.name, frozenCents: centsToNumber(net(poolAccount(p.id))) })),
    platformCosts: {
      lowRiskProtectionCents: cost('low_risk_protection', 'memoCents'),
      notRecoveredCents: cost('not_recovered', 'memoCents'),
      underpaidSettlementsCents: cost('settlement', 'amountCents', RESERVE),
    },
    companiesBehind: behind,
    reserveLow: net(RESERVE) < BigInt(rules.reserveAlertBelowCents),
    // Company ar kichu na dile chalu round-e reserve-ke koto dite hobe
    roundExposureCents: centsToNumber(exposure),
    reserveShort: net(RESERVE) < exposure,
    // Crypto chalu: reserve-e jog shudhu TXID diye (chain-e dekha)
    reserveByTx: chainOn(),
    checks: { balanced: check.balanced, differenceCents: check.differenceCents, checkedAt: check.checkedAt },
  });
});

const ledgerQuery = tableQuery.extend({
  account: z.string().max(100).optional(),
  companyId: z.string().max(100).optional(),
  productId: z.string().max(100).optional(),
  type: z.string().max(40).optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
});

// A116
adminTreasuryRouter.get('/ledger', permit('treasury.read'), async (req, res) => {
  const q = parse(ledgerQuery, req.query);
  const where: Prisma.PlatformLedgerEntryWhereInput = {
    ...(q.account ? { OR: [{ fromAccount: q.account }, { toAccount: q.account }] } : {}),
    ...(q.companyId ? { companyId: q.companyId } : {}),
    ...(q.productId ? { productId: q.productId } : {}),
    ...(q.type ? { type: q.type } : {}),
    ...(q.from || q.to ? { at: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.platformLedgerEntry.findMany({ where, orderBy: [{ at: 'desc' }, { id: 'desc' }], skip: offsetOf(q.cursor), take: q.limit }),
    prisma.platformLedgerEntry.count({ where }),
  ]);
  res.json(page(await entryDtos(rows), q, total));
});

/* ------------------------------ manual entries ----------------------------- */

type Manual = { type: string; from: string; to: string; amountCents: bigint; reference?: string | null; companyId?: string; productId?: string | null; meta?: Prisma.InputJsonObject; reversesId?: string };

/** Platform-er account (reserve, revenue) kokhono shunno-r niche jay na. Lock: ek shathe duto khoroch atke */
export async function writeManual(tx: Prisma.TransactionClient, req: Request, e: Manual, reason: string | null) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('treasury'))`;
  if (e.from === RESERVE || e.from === REVENUE) {
    const balance = (await accountNets(tx)).get(e.from) ?? 0n;
    if (balance < e.amountCents) throw new ApiError(422, 'insufficient_balance', 'There is not enough money in that account.');
  }
  const row = await tx.platformLedgerEntry.create({
    data: {
      type: e.type, fromAccount: e.from, toAccount: e.to, amountCents: e.amountCents, at: new Date(), actorId: req.staff!.id,
      reference: e.reference ?? null, companyId: e.companyId, productId: e.productId ?? null, meta: e.meta, reversesId: e.reversesId, note: reason,
    },
  });
  await record(tx, req, {
    action: `treasury.${e.type}`, entity: 'PlatformLedgerEntry', entityId: row.id, companyId: e.companyId ?? null, reason,
    changes: [{ field: 'amountCents', before: null, after: centsToNumber(e.amountCents) }],
  });
  return row;
}

async function sendEntry(req: Request, make: (tx: Prisma.TransactionClient) => Promise<PlatformLedgerEntry>) {
  const result = await runIdempotent(req, async (tx) => {
    const row = await make(tx);
    return { status: 201, body: (await entryDtos([row]))[0] };
  });
  return result;
}

const amount = z.number({ error: 'Enter an amount in cents.' }).int().positive('Enter an amount.').max(1_000_000_000_000);
const moveBody = z.object({ amountCents: amount, reference: z.string().trim().min(1, 'Add a reference.').max(200), reason: reasonField });

/**
 * A117: reserve-e jog. Crypto chalu thakle TXID lagbe: amader treasury
 * address-e ashole USDT eseche kina chain-e dekhe, poriman-o chain theke.
 * Tai reserve wallet-er taka chara bare na. Crypto bondho (dev): ager moto
 * shudhu ledger.
 */
const topUpBody = z.object({
  network: z.enum(CHAIN_NETWORKS, { error: 'Choose TRON or BEP-20.' }),
  txHash: z.string().trim().min(1, 'Paste the transaction ID.').max(100),
  reason: reasonField,
});

adminTreasuryRouter.post('/reserve/top-up', permit('treasury.manage'), stepUp, async (req, res) => {
  if (!chainOn()) {
    const input = parse(moveBody, req.body);
    const result = await sendEntry(req, (tx) =>
      writeManual(tx, req, { type: 'reserve_top_up', from: OUTSIDE, to: RESERVE, amountCents: BigInt(input.amountCents), reference: input.reference }, input.reason),
    );
    res.status(result.status).json(result.body);
    return;
  }
  const input = parse(topUpBody, req.body);
  // Chain-e dekha transaction-er baire (network call)
  const found = await verifyReserveTx(prisma, input.network, input.txHash);
  const result = await sendEntry(req, async (tx) => {
    await claimReserveTx(tx, found);
    const row = await writeManual(
      tx,
      req,
      {
        type: 'reserve_top_up',
        from: OUTSIDE,
        to: RESERVE,
        amountCents: found.cents,
        reference: found.chainKey,
        meta: { network: found.network, txHash: found.txHash, from: found.from, to: found.to, wallet: found.walletLabel },
      },
      input.reason,
    );
    await markReserveUnmatched(tx, found.chainKey, row.id);
    return row;
  });
  res.status(result.status).json(result.body);
});

// A118
adminTreasuryRouter.post('/reserve/withdraw', permit('treasury.manage'), stepUp, async (req, res) => {
  const input = parse(moveBody, req.body);
  const result = await sendEntry(req, (tx) =>
    writeManual(tx, req, { type: 'reserve_withdrawal', from: RESERVE, to: OUTSIDE, amountCents: BigInt(input.amountCents), reference: input.reference }, input.reason),
  );
  res.status(result.status).json(result.body);
});

adminTreasuryRouter.post('/revenue/transfer', permit('treasury.manage'), stepUp, async (req, res) => {
  const input = parse(moveBody.extend({ to: z.enum(['reserve_fund', 'outside'], { error: 'Choose reserve_fund or outside.' }) }), req.body);
  const result = await sendEntry(req, (tx) =>
    writeManual(tx, req, { type: 'revenue_transfer', from: REVENUE, to: input.to, amountCents: BigInt(input.amountCents), reference: input.reference }, input.reason),
  );
  res.status(result.status).json(result.body);
});

/* --------------------------------- expenses -------------------------------- */

export const EXPENSE_CATEGORIES = ['servers', 'salaries', 'marketing', 'legal', 'bank_and_network_fees', 'office', 'other'] as const;

const expenseBody = z.object({
  amountCents: amount,
  category: z.enum(EXPENSE_CATEGORIES, { error: 'Choose a category.' }),
  paidFrom: z.enum([REVENUE, RESERVE], { error: 'Choose where the money came from.' }).default(REVENUE),
  spentAt: z.iso.datetime({ error: 'Enter the date it was paid.' }),
  reference: z.string().trim().max(200).nullish(),
  reason: reasonField,
});

/** Khoroch: platform-er aay (ba reserve) theke "expenses" account-e. Ulto kora jay (A123) */
adminTreasuryRouter.post('/expenses', permit('treasury.manage'), stepUp, async (req, res) => {
  const input = parse(expenseBody, req.body);
  if (Date.parse(input.spentAt) > Date.now() + 60_000) throw validationError({ spentAt: 'The date cannot be in the future.' });
  const result = await sendEntry(req, (tx) =>
    writeManual(
      tx, req,
      {
        type: 'expense', from: input.paidFrom, to: EXPENSES, amountCents: BigInt(input.amountCents), reference: input.reference ?? null,
        meta: { category: input.category, spentAt: input.spentAt },
      },
      input.reason,
    ),
  );
  res.status(result.status).json(result.body);
});

adminTreasuryRouter.get('/expenses', permit('treasury.read'), async (req, res) => {
  const q = parse(tableQuery.extend({ from: z.iso.datetime().optional(), to: z.iso.datetime().optional() }), req.query);
  const where: Prisma.PlatformLedgerEntryWhereInput = {
    type: 'expense',
    ...(q.from || q.to ? { at: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {}),
  };
  const [rows, total, reversals] = await Promise.all([
    prisma.platformLedgerEntry.findMany({ where, orderBy: [{ at: 'desc' }, { id: 'desc' }], skip: offsetOf(q.cursor), take: q.limit }),
    prisma.platformLedgerEntry.count({ where }),
    prisma.platformLedgerEntry.findMany({ where: { type: 'reversal', fromAccount: EXPENSES }, select: { reversesId: true } }),
  ]);
  const reversed = new Set(reversals.flatMap((r) => r.reversesId ?? []));
  const all = await prisma.platformLedgerEntry.findMany({ where, select: { id: true, amountCents: true, meta: true } });
  const byCategory = new Map<string, bigint>();
  for (const e of all) {
    if (reversed.has(e.id)) continue;
    const category = String((e.meta as { category?: string } | null)?.category ?? 'other');
    byCategory.set(category, (byCategory.get(category) ?? 0n) + e.amountCents);
  }
  const body = page(
    (await entryDtos(rows)).map((e) => ({ ...e, reversed: reversed.has(e.id) })),
    q,
    total,
  );
  res.json({
    ...body,
    categories: EXPENSE_CATEGORIES,
    byCategory: [...byCategory].map(([category, cents]) => ({ category, cents: centsToNumber(cents) })).sort((a, b) => b.cents - a.cents),
    totalCents: centsToNumber([...byCategory.values()].reduce((n, c) => n + c, 0n)),
  });
});

// A123
adminTreasuryRouter.post('/entries/:id/reverse', permit('treasury.manage'), stepUp, async (req, res) => {
  const { id } = parse(z.object({ id: z.string().min(1).max(64) }), req.params);
  const reason = reasonOf(req);
  const result = await sendEntry(req, async (tx) => {
    const row = await tx.platformLedgerEntry.findUnique({ where: { id } });
    if (!row) throw notFoundError('That entry does not exist.');
    if (!MANUAL.includes(row.type)) throw new ApiError(409, 'not_reversible', 'Only entries made by hand can be reversed.');
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('treasury'))`;
    if (await tx.platformLedgerEntry.findUnique({ where: { reversesId: id } })) {
      throw new ApiError(409, 'already_reversed', 'This entry was already reversed.');
    }
    return writeManual(
      tx, req,
      { type: 'reversal', from: row.toAccount, to: row.fromAccount, amountCents: row.amountCents, companyId: row.companyId ?? undefined, productId: row.productId, reversesId: id },
      reason,
    );
  });
  res.status(result.status).json(result.body);
});

/* ------------------------------- A120 - A122 ------------------------------- */

export const adminFundingRouter = Router(); // /api/admin/companies

async function companyOf(id: unknown) {
  const company = await prisma.listedCompany.findUnique({ where: { id: String(id) }, select: { id: true } });
  if (!company) throw notFoundError('We could not find that company.');
  return company.id;
}
async function productOfCompany(companyId: string, productId: string | null) {
  if (!productId) return null;
  const p = await prisma.listedProduct.findFirst({ where: { id: productId, companyId }, select: { id: true } });
  if (!p) throw validationError({ productId: 'Choose a product of this company.' });
  return p.id;
}

adminFundingRouter.get('/:id/funding', permit('treasury.read'), async (req, res) => {
  res.json(await companyFunding(await companyOf(req.params.id), await clockNow()));
});

const optionalText = z.string().trim().min(1).max(200).nullish();
const transfer = {
  productId: z.string().max(100).nullable().default(null),
  amountCents: amount,
  asset: optionalText,
  network: optionalText,
  txHash: optionalText,
};

adminFundingRouter.post('/:id/funding/sent', permit('company.funding'), stepUp, async (req, res) => {
  const input = parse(z.object({ ...transfer, address: optionalText, sentAt: z.iso.datetime(), reason: reasonField }), req.body);
  const companyId = await companyOf(req.params.id);
  const productId = await productOfCompany(companyId, input.productId);
  const result = await sendEntry(req, (tx) =>
    writeManual(
      tx, req,
      {
        type: 'company_sent', from: RESERVE, to: companyAccount(companyId), amountCents: BigInt(input.amountCents), companyId, productId,
        reference: input.txHash ?? null,
        meta: { asset: input.asset ?? null, network: input.network ?? null, address: input.address ?? null, txHash: input.txHash ?? null, sentAt: input.sentAt },
      },
      input.reason,
    ),
  );
  res.status(result.status).json(result.body);
});

adminFundingRouter.post('/:id/funding/received', permit('company.funding'), stepUp, async (req, res) => {
  const input = parse(
    z.object({ ...transfer, reference: optionalText, periodFrom: z.iso.datetime(), periodTo: z.iso.datetime(), receivedAt: z.iso.datetime(), reason: reasonField.nullish() }),
    req.body,
  );
  if (!input.txHash && !input.reference) throw validationError({ reference: 'Add a reference when there is no transaction hash.' });
  const companyId = await companyOf(req.params.id);
  const productId = await productOfCompany(companyId, input.productId);
  const result = await sendEntry(req, (tx) =>
    writeManual(
      tx, req,
      {
        type: 'company_received', from: companyAccount(companyId), to: RESERVE, amountCents: BigInt(input.amountCents), companyId, productId,
        reference: input.reference ?? input.txHash,
        meta: { asset: input.asset ?? null, network: input.network ?? null, txHash: input.txHash ?? null, periodFrom: input.periodFrom, periodTo: input.periodTo, receivedAt: input.receivedAt },
      },
      input.reason ?? null,
    ),
  );
  res.status(result.status).json(result.body);
});

/* ----------------------------------- A124 ---------------------------------- */

export const companyFundingRouter = Router(); // /api/company/funding
companyFundingRouter.get('/', permit('company.funding.read'), async (req, res) => {
  const funding = await companyFunding(req.company!.id, await clockNow());
  // Company admin-er note ba investor id dekhe na
  res.json({ ...funding, entries: funding.entries.map((e) => ({ ...e, note: null, by: null })) });
});

/* ----------------------------------- job ----------------------------------- */

const KEY = 'ledger_check';
export type LedgerCheck = { balanced: boolean; differenceCents: number; reserveLow: boolean; reserveShort?: boolean; checkedAt: string };

export async function lastLedgerCheck(): Promise<LedgerCheck | null> {
  const row = await prisma.appSetting.findUnique({ where: { key: KEY } });
  return row ? (JSON.parse(row.value) as LedgerCheck) : null;
}

/** Ghonta-y ekbar: na mille ba reserve kome gele (notun kore) shob admin-ke email */
export async function runLedgerCheckTick(force = false) {
  const last = await lastLedgerCheck();
  if (!force && last && Date.now() - Date.parse(last.checkedAt) < 3_600_000) return null;
  const check = await checkLedger();
  const { reserveAlertBelowCents } = await getRules();
  const reserve = check.nets.get(RESERVE) ?? 0n;
  const exposure = await roundExposureCents();
  const result: LedgerCheck = {
    balanced: check.balanced,
    differenceCents: check.differenceCents,
    reserveLow: reserve < BigInt(reserveAlertBelowCents),
    reserveShort: reserve < exposure,
    checkedAt: check.checkedAt,
  };
  const value = JSON.stringify(result);
  await prisma.appSetting.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
  if (!check.balanced) {
    const lines = check.differences.slice(0, 20).map((d) => `${d.account}: ${d.differenceCents} cents`);
    await mailAdmins('The ledger check found a difference', lines.join('\n'));
  }
  if (result.reserveShort && !last?.reserveShort) {
    await mailAdmins('The reserve fund cannot cover the open rounds', `Reserve ${reserve} cents. If companies pay nothing more, open funding rounds need ${exposure} cents.`);
  }
  if (result.reserveLow && !last?.reserveLow) {
    await mailAdmins('The reserve fund is low', `Balance ${reserve} cents, limit ${reserveAlertBelowCents} cents.`);
  }
  return result;
}

