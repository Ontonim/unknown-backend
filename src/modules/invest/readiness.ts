/**
 * Payout-er jonno data puro ache kina (admin docs 07, niyom 1-2). Pure function, database chhuye na.
 * Lagbe `createdAt`-er por theke `maturesAt` porjonto SESH howa prottek period:
 * row ache, ar flag kora (ba per-period limit-e kata) hole admin chhere diyeche. Kichu andaj kora hoy na.
 */
import { valueAt, type Series } from '../../lib/unitValue';

export type PeriodRow = { period: Date; flag: string | null; releasedAt: Date | null };
export type FormulaAt = { effectiveFrom: Date; type: 'profit_based' | 'revenue_based' | 'manual' };

export type Window = {
  startUnitValue: number;
  endUnitValue: number;
  periods: { start: number; end: number }[];
  /** Sales row (manual formula hole candle) nai: period shuru */
  missing: number[];
  /** Admin release-er opekkhay: period shuru */
  flagged: number[];
};

export function assessWindow(input: {
  series: Series;
  rows: PeriodRow[];
  formulas: FormulaAt[];
  /** `manual` formula-r je period-er value deya ache (period shuru) */
  manual: Set<number>;
  createdAt: number;
  maturesAt: number;
}): Window {
  const { series, createdAt, maturesAt } = input;
  const formulas = [...input.formulas].sort((a, b) => a.effectiveFrom.getTime() - b.effectiveFrom.getTime());
  const formulaAt = (t: number) => [...formulas].reverse().find((f) => f.effectiveFrom.getTime() <= t) ?? formulas[0];

  const periods = series.periods.filter((p) => p.end > createdAt && p.end <= maturesAt);
  const rows = [...input.rows].sort((a, b) => a.period.getTime() - b.period.getTime());
  const missing: number[] = [];
  const flagged: number[] = [];
  let next = 0;

  for (const [i, p] of periods.entries()) {
    while (next < rows.length && rows[next]!.period.getTime() < p.start) next++;
    const inside: PeriodRow[] = [];
    for (let j = next; j < rows.length && rows[j]!.period.getTime() < p.end; j++) inside.push(rows[j]!);

    if (formulaAt(p.start)?.type === 'manual') {
      // Manual: shudhu shesh candle thaka lagbe
      if (i === periods.length - 1 && !input.manual.has(p.start)) missing.push(p.start);
      continue;
    }
    if (!inside.length) {
      missing.push(p.start);
      continue;
    }
    const waiting = inside.some((r) => !r.releasedAt && (r.flag !== null || p.capped));
    if (waiting) flagged.push(p.start);
  }

  return {
    startUnitValue: valueAt(series, createdAt),
    endUnitValue: valueAt(series, maturesAt),
    periods: periods.map(({ start, end }) => ({ start, end })),
    missing,
    flagged,
  };
}
