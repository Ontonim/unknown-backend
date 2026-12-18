import { audience, withLive } from '../lib/live';
import { prisma } from '../lib/prisma';
import { logger } from '../lib/logger';
import { clockNow } from '../lib/clock';
import { taka, toMarket, toStaff, toUser } from '../lib/events';
import { env } from '../config/env';
import { DAY_MS } from '../lib/accrual';
import { AppError } from '../middleware/errors';
import { moveFunds } from '../modules/wallet/service';
import { runPayoutTick } from '../modules/invest/payout';
import { sendClosingSoon } from '../modules/notifications/jobs';
import { sendPendingEmails } from '../modules/notifications/email';
import { runLifecycleTick } from '../modules/staff/requests';
import { runDataLateTick } from '../modules/staff/content';
import { runLedgerCheckTick } from '../modules/staff/treasury';
import { runCompanyNotificationTick } from '../modules/notifications/company';
import { runTeamTick } from '../modules/teams/cycles';

const BATCH = 200;

export type TickResult = { closedProducts: number; paid: number; shortfall: number; settledProducts: number; atRisk: number };

/**
 * Maturity auto payout. Protibar:
 *  1. Funding deadline por hole OPEN product CLOSED.
 *  2. maturesAt <= ekhon, ACTIVE investment-gulo payout: product escrow -> user Available (principal + profit).
 *     - Idempotent: ACTIVE->PAID claim ekbar-i jete dey, tai dui server/dui bar chalaleo double payout hoy na.
 *     - Escrow-te taka na thakle ei investment-ta skip hoy (product AT_RISK), taka ashle porer tick-e auto pay.
 *     - Frozen product-er payout hoy na.
 *     - Server bondho thakle chalu howar por (catch-up) overdue shob ekshathe pay hoy.
 *  3. AT_RISK flag: matured/24 ghontar moddhe matured hobe emon obligations > escrow.
 *  4. Shob investment shesh hole bakī escrow company-ke ferot, product SETTLED.
 */
export async function runSettlementTick(): Promise<TickResult> {
  const now = await clockNow();
  const result: TickResult = { closedProducts: 0, paid: 0, shortfall: 0, settledProducts: 0, atRisk: 0 };

  // 1) Funding deadline
  const closed = await prisma.product.updateMany({
    where: { status: 'OPEN', fundingEndsAt: { lte: now } },
    data: { status: 'CLOSED', closedAt: now },
  });
  result.closedProducts = closed.count;

  // 2) Payouts (batch-e batch-e, overdue shob shesh na hoa porjonto)
  const skipped = new Set<string>();
  for (let guard = 0; guard < 500; guard++) {
    const due = await prisma.investment.findMany({
      where: { status: 'ACTIVE', maturesAt: { lte: now }, id: { notIn: [...skipped] }, product: { frozen: false } },
      orderBy: { maturesAt: 'asc' },
      take: BATCH,
      select: { id: true },
    });
    if (due.length === 0) break;
    for (const { id } of due) {
      const r = await payoutInvestment(id, now);
      if (r === 'paid') result.paid++;
      else if (r === 'shortfall') {
        result.shortfall++;
        skipped.add(id);
      } else skipped.add(id);
    }
  }

  // 3) AT_RISK flag
  const horizon = new Date(now.getTime() + DAY_MS);
  const dueSoon = await prisma.investment.groupBy({
    by: ['productId'],
    where: { status: 'ACTIVE', maturesAt: { lte: horizon } },
    _sum: { payableAmount: true },
  });
  const riskyIds: string[] = [];
  if (dueSoon.length) {
    const prods = await prisma.product.findMany({ where: { id: { in: dueSoon.map((d) => d.productId) } }, select: { id: true, escrow: true } });
    const escrowOf = new Map(prods.map((p) => [p.id, p.escrow]));
    for (const d of dueSoon) if ((d._sum.payableAmount ?? 0n) > (escrowOf.get(d.productId) ?? 0n)) riskyIds.push(d.productId);
  }
  const cleared = await prisma.product.updateMany({ where: { atRisk: true, id: { notIn: riskyIds } }, data: { atRisk: false } });
  const flagged = riskyIds.length ? await prisma.product.updateMany({ where: { id: { in: riskyIds }, atRisk: false }, data: { atRisk: true } }) : { count: 0 };
  result.atRisk = riskyIds.length;

  // 4) Settle: shob investment shesh
  const candidates = await prisma.product.findMany({
    where: { status: { in: ['FUNDED', 'CLOSED'] }, frozen: false, investments: { none: { status: 'ACTIVE' } } },
    select: { id: true },
    take: 100,
  });
  for (const { id } of candidates) if (await settleProduct(id)) result.settledProducts++;

  if (result.paid || result.shortfall || result.closedProducts || result.settledProducts) logger.info(result, 'settlement tick');
  if (flagged.count > 0 || result.shortfall > 0) toStaff('product:risk', `${flagged.count || result.shortfall} product(s) need repayment funds before payouts can continue`, 'warning');
  else if (result.paid || result.closedProducts || result.settledProducts || cleared.count) toStaff('settlement:tick');
  if (result.closedProducts || result.settledProducts) toMarket('product:status');
  return result;
}

async function payoutInvestment(id: string, now: Date): Promise<'paid' | 'shortfall' | 'skipped'> {
  try {
    const inv = await prisma.$transaction(async (tx) => {
      const claimed = await tx.investment.updateMany({
        where: { id, status: 'ACTIVE', maturesAt: { lte: now } },
        data: { status: 'PAID', paidAt: now },
      });
      if (claimed.count === 0) return null; // onno kew agei pay korse
      const i = await tx.investment.findUniqueOrThrow({ where: { id }, include: { product: { select: { title: true } } } });
      await moveFunds(tx, {
        userId: i.userId,
        from: 'ESCROW',
        to: 'AVAILABLE',
        amount: i.payableAmount,
        type: 'INVEST_PAYOUT',
        productId: i.productId,
        refType: 'Investment',
        refId: i.id,
        memo: 'Investment matured: principal + profit',
        createdBy: 'system',
      });
      return i;
    });
    if (!inv) return 'skipped';
    toUser(inv.userId, 'invest:paid', `"${inv.product.title}" matured: ${taka(inv.payableAmount)} was added to your wallet.`, 'success', inv.productId);
    return 'paid';
  } catch (e) {
    if (e instanceof AppError && e.code === 'ESCROW_INSUFFICIENT') {
      // Transaction rollback hoyeche (investment ACTIVE-i ache). Product-ke at-risk dhorbo.
      await prisma.investment
        .findUnique({ where: { id }, select: { productId: true } })
        .then((i) => i && prisma.product.update({ where: { id: i.productId }, data: { atRisk: true } }));
      return 'shortfall';
    }
    logger.error({ err: e, investmentId: id }, 'payout failed');
    return 'skipped';
  }
}

/** Shob investment PAID/REFUNDED hole: escrow-e jeta baki ache company-ke ferot, product SETTLED */
export async function settleProduct(productId: string): Promise<boolean> {
  let notice: { userId: string; title: string } | null = null;
  const ok = await prisma.$transaction(async (tx) => {
    const claimed = await tx.product.updateMany({
      where: { id: productId, status: { in: ['FUNDED', 'CLOSED'] }, frozen: false },
      data: { status: 'SETTLED', atRisk: false },
    });
    if (claimed.count === 0) return false;
    const active = await tx.investment.count({ where: { productId, status: 'ACTIVE' } });
    if (active > 0) throw new AppError(409, 'HAS_ACTIVE', 'Product still has active investments'); // rollback
    const p = await tx.product.findUniqueOrThrow({ where: { id: productId }, include: { company: { select: { userId: true } } } });
    notice = { userId: p.company.userId, title: p.title };
    if (p.escrow > 0n) {
      await moveFunds(tx, {
        userId: p.company.userId,
        from: 'ESCROW',
        to: 'AVAILABLE',
        amount: p.escrow,
        type: 'ESCROW_RETURN',
        productId,
        refType: 'Product',
        refId: productId,
        memo: 'Settled: remaining escrow returned',
        createdBy: 'system',
      });
    }
    return true;
  }).catch((e) => {
    if (e instanceof AppError && e.code === 'HAS_ACTIVE') return false;
    throw e;
  });
  const n = notice as { userId: string; title: string } | null;
  if (ok && n) toUser(n.userId, 'product:settled', `"${n.title}" is settled. Remaining escrow was returned to your wallet.`, 'success', productId);
  return ok;
}

/* ------------------------------- scheduler loop ------------------------------- */

let timer: NodeJS.Timeout | null = null;
let running = false;

async function safeTick() {
  if (running) return; // ager tick ekhono cholche
  running = true;
  // Duto alada: ekta fail korleo onno-ta chole
  await runSettlementTick().catch((err) => logger.error({ err }, 'settlement tick failed')); // purono BDT marketplace
  // Live: kichu bodlale admin, company (market shune) ar chhoya investor-ra shathe shathe dekhe
  await withLive('campaigns', [audience.staff, audience.market], runLifecycleTick, (r) => r.changed > 0).catch((err) => logger.error({ err }, 'lifecycle tick failed')); // campaign status, request (admin doc 03)
  await withLive('investments', [audience.staff, audience.market], runPayoutTick, (r) => r.paid + r.completed + r.calculating > 0).catch((err) => logger.error({ err }, 'payout tick failed')); // investor investment (doc 07)
  await runTeamTick().catch((err) => logger.error({ err }, 'team tick failed')); // investor team cycle (0021)
  await sendClosingSoon().catch((err) => logger.error({ err }, 'closing soon job failed')); // doc 08
  await runCompanyNotificationTick().catch((err) => logger.error({ err }, 'company notification job failed')); // 0016: daily summary, payout soon
  await runDataLateTick().catch((err) => logger.error({ err }, 'data late job failed')); // admin doc 04
  await withLive('treasury', [audience.staff], runLedgerCheckTick, (r) => r !== null).catch((err) => logger.error({ err }, 'ledger check failed')); // admin doc 09, ghonta-y
  await sendPendingEmails().catch((err) => logger.error({ err }, 'email job failed')); // demo: console
  running = false;
}

/** Server chalu hole ekbar sathe sathe (catch-up) ar tarpor protibar SCHEDULER_INTERVAL_SEC-e */
export function startScheduler() {
  if (env.SCHEDULER_ENABLED !== 'true' || timer) return;
  void safeTick();
  timer = setInterval(() => void safeTick(), env.SCHEDULER_INTERVAL_SEC * 1000);
  timer.unref();
  logger.info(`settlement scheduler started (every ${env.SCHEDULER_INTERVAL_SEC}s)`);
}

export function stopScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}
