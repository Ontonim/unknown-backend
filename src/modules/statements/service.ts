/**
 * Statement (doc 08: 54, 55; doc 09 section 7). Kothao save hoy na: wallet history theke chawar somoy banano.
 * Mash/bochor shesh howar 6 ghonta por ready. Shob period UTC.
 */
import type { WalletTransaction } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { cacheGetOrSet } from '../../lib/cache';
import { usd } from '../investor-wallet/chain';
import { iso } from '../vestora/core/format';
import { renderPdf, type Block } from './pdf';

const READY_AFTER_MS = 6 * 3_600_000;
const STATEMENT_CACHE_SEC = 600;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export type Period = { id: string; period: string; kind: 'monthly' | 'yearly'; start: Date; end: Date; readyAt: Date };

const monthly = (year: number, month: number): Period => {
  const end = new Date(Date.UTC(year, month + 1, 1));
  const start = new Date(Date.UTC(year, month, 1));
  const mm = String(start.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = start.getUTCFullYear();
  return { id: `st_${yyyy}_${mm}`, period: `${yyyy}-${mm}`, kind: 'monthly', start, end, readyAt: new Date(end.getTime() + READY_AFTER_MS) };
};

const yearly = (year: number): Period => {
  const end = new Date(Date.UTC(year + 1, 0, 1));
  return { id: `st_${year}`, period: String(year), kind: 'yearly', start: new Date(Date.UTC(year, 0, 1)), end, readyAt: new Date(end.getTime() + READY_AFTER_MS) };
};

/** Prothom taka-r kaj theke shesh ready period porjonto, notun age */
export async function listPeriods(userId: string, now: Date): Promise<Period[]> {
  const first = await prisma.walletTransaction.findFirst({
    where: { userId, status: { not: 'failed' } },
    orderBy: { createdAt: 'asc' },
    select: { createdAt: true },
  });
  if (!first) return [];
  const year = first.createdAt.getUTCFullYear();
  const periods: Period[] = [];
  for (let m = first.createdAt.getUTCMonth(); monthly(year, m).readyAt <= now; m++) periods.push(monthly(year, m));
  for (let y = year; yearly(y).readyAt <= now; y++) periods.push(yearly(y));
  return periods.sort((a, b) => b.readyAt.getTime() - a.readyAt.getTime() || (a.kind === 'monthly' ? -1 : 1));
}

/* --------------------------------- hisab ----------------------------------- */

const WITHDRAWAL_TYPES = new Set(['withdrawal', 'withdrawal_fee', 'network_fee']);

/**
 * `t` muhurte: available (khoroch kora jay), invested (running investment), waiting (cheyeche kintu jay ni).
 * Confirm na howa deposit gona hoy na. Shudhu jog-fol DB-te (shuru theke shob row app-e ane na):
 * deposit `completedAt`-e gona; withdraw-er row pathano na hole available-e ferot ar waiting-e; baki completed hole.
 * Row transfer O(1); DB-te (userId, createdAt) index-er range.
 */
export async function balancesAt(userId: string, t: Date) {
  const at = t.toISOString();
  const [[money], invested] = await Promise.all([
    prisma.$queryRaw<{ available: bigint; waiting: bigint }[]>`
      SELECT
        COALESCE(SUM(CASE
          WHEN type = 'deposit' THEN CASE WHEN status = 'completed' AND "completedAt" < ${at}::timestamp THEN "amountCents" ELSE 0 END
          WHEN type IN ('withdrawal', 'withdrawal_fee', 'network_fee') THEN
            CASE WHEN "completedAt" IS NULL OR "completedAt" >= ${at}::timestamp OR status = 'completed' THEN "amountCents" ELSE 0 END
          WHEN status = 'completed' THEN "amountCents"
          ELSE 0 END), 0)::bigint AS available,
        COALESCE(SUM(CASE
          WHEN type IN ('withdrawal', 'withdrawal_fee', 'network_fee') AND ("completedAt" IS NULL OR "completedAt" >= ${at}::timestamp)
          THEN -"amountCents" ELSE 0 END), 0)::bigint AS waiting
      FROM wallet_transactions
      WHERE "userId" = ${userId} AND "createdAt" < ${at}::timestamp`,
    prisma.listedInvestment.aggregate({
      where: {
        userId,
        createdAt: { lt: t },
        AND: [{ OR: [{ paidOutAt: null }, { paidOutAt: { gte: t } }] }, { OR: [{ cancelledAt: null }, { cancelledAt: { gte: t } }] }],
      },
      _sum: { amountCents: true },
    }),
  ]);
  const available = money?.available ?? 0n;
  const waiting = money?.waiting ?? 0n;
  const running = invested._sum.amountCents ?? 0n;
  return { available, invested: running, waiting, total: available + running + waiting };
}

const COINS: Record<string, string> = { TRC20: 'Tron (TRC-20)', ERC20: 'Ethereum (ERC-20)', BEP20: 'BNB Smart Chain (BEP-20)' };
const day = (d: Date) => `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]!.slice(0, 3)} ${d.getUTCFullYear()}`;
const longDay = (d: Date) => `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;

export const periodTitle = (p: Period) =>
  `Vestora statement, ${p.kind === 'monthly' ? `${MONTHS[p.start.getUTCMonth()]} ${p.start.getUTCFullYear()}` : p.period}`;
export const fileName = (p: Period) => `vestora-statement-${p.period}.pdf`;

/**
 * Shudhu ready (shesh hoye jawa) period-er statement ashe, tai 10 min cache: ek link barbar khulle (PDF viewer, reload)
 * abar 4-5 query + PDF banano hoy na. Cache JSON, tai Buffer base64 hoye thake.
 */
export async function buildStatement(userId: string, p: Period): Promise<Buffer> {
  const { data } = await cacheGetOrSet(`statement:${userId}:${p.id}`, STATEMENT_CACHE_SEC, async () =>
    (await renderStatement(userId, p)).toString('base64'),
  );
  return Buffer.from(data, 'base64');
}

/**
 * Opening/closing balance DB-r jog-fol theke, activity shudhu ei period-er row (deposit `completedAt`, baki `createdAt` dhore).
 * Age shuru theke shob row (O(H)) ana hoto; ekhon O(period-er row).
 */
async function renderStatement(userId: string, p: Period): Promise<Buffer> {
  const [user, transactions, opening, closing] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { publicId: true, username: true, kycCheck: { select: { fullName: true } } } }),
    prisma.walletTransaction.findMany({
      where: {
        userId,
        OR: [
          { type: 'deposit', completedAt: { gte: p.start, lt: p.end } },
          { type: { not: 'deposit' }, createdAt: { gte: p.start, lt: p.end } },
        ],
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    balancesAt(userId, p.start),
    balancesAt(userId, p.end),
  ]);
  // Ei period-er row-e je investment-er naam/poriman lage, shudhu segulo (ek query)
  const investmentIds = [...new Set(transactions.flatMap((x) => (x.investmentId ? [x.investmentId] : [])))];
  const investments = investmentIds.length
    ? await prisma.listedInvestment.findMany({
        where: { id: { in: investmentIds }, userId },
        select: { id: true, amountCents: true, product: { select: { name: true } } },
      })
    : [];
  const byId = new Map(investments.map((i) => [i.id, i]));

  const describe = (x: WalletTransaction) => {
    const investment = x.investmentId ? byId.get(x.investmentId) : undefined;
    const product = investment ? `: ${investment.product.name}` : '';
    const coin = x.asset && x.network ? ` (${x.asset} on ${COINS[x.network] ?? x.network})` : '';
    const sent = x.completedAt && x.completedAt < p.end ? '' : ', not sent yet';
    switch (x.type) {
      case 'deposit':
        return `Deposit${coin}`;
      case 'withdrawal':
        return `Withdrawal${coin}${sent}`;
      case 'withdrawal_fee':
        return `Withdrawal fee${sent}`;
      case 'network_fee':
        return `Network fee${sent}`;
      case 'invest':
        return `Investment${product}`;
      case 'invest_cancel':
        return `Investment cancelled${product}`;
      case 'payout': {
        if (!investment) return 'Payout';
        const result = x.amountCents - investment.amountCents;
        const words = result > 0n ? `Profit ${usd(result)}` : result < 0n ? `Loss ${usd(-result)}` : 'No profit or loss';
        return `Payout${product}. ${words}`;
      }
      case 'transaction_fee':
        return `Transaction fee${product}`;
      case 'payout_adjustment':
        return `Payout correction${product}`;
      case 'team_reward':
        return 'Team reward';
      case 'team_commission':
        return 'Team commission';
      default:
        return 'Balance adjustment';
    }
  };

  const lines = transactions
    .map((x) => ({ x, at: x.type === 'deposit' ? x.completedAt : x.createdAt }))
    .filter(
      (l): l is { x: WalletTransaction; at: Date } =>
        l.at !== null && l.at >= p.start && l.at < p.end && (l.x.status === 'completed' || (WITHDRAWAL_TYPES.has(l.x.type) && l.x.status === 'pending')),
    )
    // Ek muhurter row: mul ta age, tar fee pore
    .sort((a, b) => a.at.getTime() - b.at.getTime() || Number(a.x.type.endsWith('_fee')) - Number(b.x.type.endsWith('_fee')));

  const name = user.kycCheck?.fullName ?? user.username;
  const money = (key: keyof typeof opening) => [usd(opening[key]), usd(closing[key])];

  const blocks: Block[] = [
    { type: 'h1', text: periodTitle(p) },
    { type: 'p', text: `${name}, account ${user.publicId}` },
    { type: 'p', text: `${longDay(p.start)} to ${longDay(new Date(p.end.getTime() - 1))} (UTC). All amounts are in US dollars.` },
    { type: 'h2', text: 'Balance' },
    {
      type: 'table',
      header: ['Part', 'Opening', 'Closing'],
      widths: [255, 120, 120],
      align: ['left', 'right', 'right'],
      rows: [
        ['Available', ...money('available')],
        ['Invested', ...money('invested')],
        ['Withdrawals not sent yet', ...money('waiting')],
        ['Total', ...money('total')],
      ],
    },
    { type: 'h2', text: 'Activity' },
    lines.length
      ? {
          type: 'table',
          header: ['Date', 'Description', 'Amount'],
          widths: [80, 315, 100],
          align: ['left', 'left', 'right'],
          rows: lines.map(({ x, at }) => [day(at), describe(x), usd(x.amountCents)]),
        }
      : { type: 'p', text: 'No activity in this period.' },
    { type: 'p', text: `Amounts with a minus sign left your Available balance. Statement made ${iso(new Date()).slice(0, 10)}.` },
  ];
  return renderPdf(periodTitle(p), blocks);
}
