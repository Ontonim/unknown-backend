import type { Investment } from '@prisma/client';
import { accrualAt } from '../../lib/accrual';
import { poishaToTaka as t } from '../../lib/money';

type WithProduct = Investment & {
  product: { id: string; title: string; images: string[]; company?: { name: string } | null };
};

/**
 * User-er investment-er pura chhobi. `now` = business clock (demo-te egiye jete pare).
 *  accruedSoFar = ekhon porjonto "jomeche" (payable / durationDays protidin). Cash-out kora jay na, maturity-te Available-e jay.
 */
export function toInvestmentDto(i: WithProduct, now: Date) {
  const a = accrualAt(i, now);
  const msLeft = i.status === 'ACTIVE' ? Math.max(0, i.maturesAt.getTime() - now.getTime()) : 0;
  return {
    id: i.id,
    product: { id: i.product.id, title: i.product.title, image: i.product.images[0] ?? null, company: i.product.company?.name ?? null },
    amount: t(i.amount),
    profitAmount: t(i.profitAmount),
    payableAmount: t(i.payableAmount),
    profitPercent: i.profitBp / 100,
    durationDays: i.durationDays,
    status: i.status,
    startedAt: i.startedAt,
    maturesAt: i.maturesAt,
    paidAt: i.paidAt,
    dayIndex: a.dayIndex,
    progressPercent: a.progressPercent,
    dailyAmount: t(a.dailyAmount),
    accruedSoFar: t(a.accrued),
    remaining: t(a.remaining),
    next: a.next ? { amount: t(a.next.amount), at: a.next.at } : null,
    secondsToMaturity: Math.ceil(msLeft / 1000),
  };
}

export function toScheduleDto(i: Investment, now: Date) {
  const a = accrualAt(i, now);
  let running = 0n;
  return a.parts.map((amount, idx) => {
    running += amount;
    return {
      day: idx + 1,
      amount: t(amount),
      cumulative: t(running),
      dueAt: new Date(i.startedAt.getTime() + (idx + 1) * 86_400_000),
      earned: idx < a.dayIndex,
    };
  });
}
