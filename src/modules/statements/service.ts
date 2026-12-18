/**
 * Statement (doc 08: 54, 55; doc 09 section 7). Kothao save hoy na: wallet history theke chawar somoy banano.
 * Mash/bochor shesh howar 6 ghonta por ready. Shob period UTC.
 */
import type { WalletTransaction } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { usd } from '../investor-wallet/chain';
import { iso } from '../vestora/core/format';
import { renderPdf, type Block } from './pdf';

const READY_AFTER_MS = 6 * 3_600_000;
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

type Investment = { id: string; amountCents: bigint; createdAt: Date; paidOutAt: Date | null; cancelledAt: Date | null };

/**
 * `t` muhurte: available (khoroch kora jay), invested (running investment), waiting (cheyeche kintu jay ni).
 * Confirm na howa deposit gona hoy na.
 */
export function balancesAt(t: Date, transactions: WalletTransaction[], investments: Investment[]) {
  let available = 0n;
  let waiting = 0n;
  for (const x of transactions) {
    const done = x.completedAt !== null && x.completedAt < t;
    if (x.type === 'deposit') {
      if (x.status === 'completed' && done) available += x.amountCents;
    } else if (x.createdAt < t) {
      if (WITHDRAWAL_TYPES.has(x.type)) {
        if (!done) {
          available += x.amountCents; // taka kete rakha, ekhono pathano hoyni
          waiting -= x.amountCents;
        } else if (x.status === 'completed') available += x.amountCents;
      } else if (x.status === 'completed') available += x.amountCents;
    }
  }
  const invested = investments
    .filter((i) => i.createdAt < t && !(i.paidOutAt && i.paidOutAt < t) && !(i.cancelledAt && i.cancelledAt < t))
    .reduce((n, i) => n + i.amountCents, 0n);
  return { available, invested, waiting, total: available + invested + waiting };
}

const COINS: Record<string, string> = { TRC20: 'Tron (TRC-20)', ERC20: 'Ethereum (ERC-20)', BEP20: 'BNB Smart Chain (BEP-20)' };
const day = (d: Date) => `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]!.slice(0, 3)} ${d.getUTCFullYear()}`;
const longDay = (d: Date) => `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;

export const periodTitle = (p: Period) =>
  `Vestora statement, ${p.kind === 'monthly' ? `${MONTHS[p.start.getUTCMonth()]} ${p.start.getUTCFullYear()}` : p.period}`;
export const fileName = (p: Period) => `vestora-statement-${p.period}.pdf`;

export async function buildStatement(userId: string, p: Period): Promise<Buffer> {
  const [user, transactions, investments] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { publicId: true, username: true, kycCheck: { select: { fullName: true } } } }),
    prisma.walletTransaction.findMany({ where: { userId, createdAt: { lt: p.end } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
    prisma.listedInvestment.findMany({
      where: { userId, createdAt: { lt: p.end } },
      select: { id: true, amountCents: true, createdAt: true, paidOutAt: true, cancelledAt: true, product: { select: { name: true } } },
    }),
  ]);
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

  const opening = balancesAt(p.start, transactions, investments);
  const closing = balancesAt(p.end, transactions, investments);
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
