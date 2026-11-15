import { z } from 'zod';

/**
 * Taka helper. DB-te shob taka POISHA (BigInt, 100 poisha = 1 taka).
 * API-te taka (number, max 2 decimal) niye ar taka-i ferot dey.
 */

export const MAX_AMOUNT_TAKA = 10_000_000;
export const MIN_DEPOSIT_TAKA = 1;
export const MIN_WITHDRAW_TAKA = 100;

export const takaToPoisha = (taka: number): bigint => BigInt(Math.round(taka * 100));
export const poishaToTaka = (poisha: bigint): number => Number(poisha) / 100;

/** zod: taka amount (max 2 decimal) -> poisha (bigint) */
export const amountField = (minTaka = 1) =>
  z
    .number({ error: 'Amount must be a number' })
    .refine((v) => Number.isFinite(v), 'Invalid amount')
    .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'Maximum 2 decimal places allowed')
    .refine((v) => v >= minTaka, `Minimum amount is ${minTaka} Taka`)
    .refine((v) => v <= MAX_AMOUNT_TAKA, `Maximum amount is ${MAX_AMOUNT_TAKA} Taka`)
    .transform(takaToPoisha);

/**
 * Total payable-ke `days` din-e bhag kore. Baki poisha shesh dine jog hoy,
 * tai jog-fol thik `total` hoy (poisha harabe na). Phase 5/6-e investment schedule-e lagbe.
 *   splitInstallments(105000n, 7) -> [15000n x 7]
 */
export function splitInstallments(total: bigint, days: number): bigint[] {
  if (!Number.isInteger(days) || days < 1) throw new RangeError('days must be a positive integer');
  if (total < 0n) throw new RangeError('total must not be negative');
  const n = BigInt(days);
  const base = total / n;
  const remainder = total - base * n;
  return Array.from({ length: days }, (_, i) => (i === days - 1 ? base + remainder : base));
}

/** principal + profit% (poisha-te, round half up) */
export function profitOf(principal: bigint, percent: number): bigint {
  if (percent < 0) throw new RangeError('percent must not be negative');
  const bp = BigInt(Math.round(percent * 100)); // 5.25% -> 525 basis points
  return (principal * bp + 5_000n) / 10_000n;
}
