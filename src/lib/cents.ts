/**
 * Investor API-r taka (docs/backend-docs/00-rules.md, rule 1, 2, 15):
 * integer US cents, field-er naam `...Cents`, shob hisab NICHE round (investor-er theke kokhono beshi kata hoy na).
 * DB-te BigInt, JSON-e integer number.
 * Purono /api-r taka (BDT poisha) helper `money.ts`-e ache; Phase 5-7-e shorabe.
 */
export const CURRENCY = 'USD';

/** BigInt cents -> JSON integer. Number-e nikhut-bhabe na dhorle error (chupchap bhul taka jabe na). */
export function centsToNumber(cents: bigint): number {
  const n = Number(cents);
  if (!Number.isSafeInteger(n)) throw new RangeError(`cents out of safe integer range: ${cents}`);
  return n;
}

/**
 * cents-er `percent` ongsho, niche round. 2 decimal porjonto percent.
 *   percentOfCents(1990n, 2.5) -> 49n   ($19.90-er 2.5% = $0.49)
 */
export function percentOfCents(cents: bigint, percent: number): bigint {
  if (cents < 0n) throw new RangeError('cents must not be negative');
  const basisPoints = Math.round(percent * 100);
  if (!(percent >= 0) || Math.abs(percent * 100 - basisPoints) > 1e-6) {
    throw new RangeError('percent must be 0 or more, with at most 2 decimal places');
  }
  return (cents * BigInt(basisPoints)) / 10_000n;
}
