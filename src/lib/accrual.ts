import { splitInstallments } from './money';

export const DAY_MS = 86_400_000;

type Inv = { payableAmount: bigint; durationDays: number; startedAt: Date; status: 'ACTIVE' | 'PAID' | 'REFUNDED' };

/**
 * Investment-er "ekhon porjonto koto jomeche" (poisha). Pura payable amount durationDays-e bhag kora
 * (1050 / 7 = 150 protidin). Protidin = invest-er shomoy theke 24 ghonta kore. Shesh dine baki poisha jog hoy.
 */
export function accrualAt(inv: Inv, now: Date) {
  const days = inv.durationDays;
  const parts = splitInstallments(inv.payableAmount, days);
  const done =
    inv.status === 'PAID'
      ? days
      : inv.status === 'REFUNDED'
        ? 0
        : Math.max(0, Math.min(days, Math.floor((now.getTime() - inv.startedAt.getTime()) / DAY_MS)));
  let accrued = 0n;
  for (let i = 0; i < done; i++) accrued += parts[i];
  const running = inv.status === 'ACTIVE';
  return {
    dayIndex: done,
    totalDays: days,
    dailyAmount: parts[0],
    accrued,
    remaining: inv.status === 'REFUNDED' ? 0n : inv.payableAmount - accrued,
    next: running && done < days ? { amount: parts[done], at: new Date(inv.startedAt.getTime() + (done + 1) * DAY_MS) } : null,
    progressPercent: Math.round((done / days) * 100),
    parts,
  };
}
