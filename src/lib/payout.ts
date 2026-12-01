/**
 * Payout-er niyom (docs/admin/backend-docs/07-investments-payouts.md, "How a payout is worked out").
 * Estimate (Phase 4, 6) ar asol payout (Phase 7) ek-i function use kore.
 */
import { percentOfCents } from './cents';

export const PAYOUT_FEE_PERCENT = 2.5;

export type Plan = 'high_risk' | 'low_risk';

/** Unit value 6 decimal porjonto (rule 12), tai integer micro-te nikhut hisab */
const micro = (unitValue: number) => BigInt(Math.round(unitValue * 1_000_000));

/** Fee ar low risk floor-er age: amount x end / start, niche round */
export function grossCentsOf(amountCents: bigint, startUnitValue: number, endUnitValue: number): bigint {
  const start = micro(startUnitValue);
  if (amountCents < 0n || start <= 0n || !(endUnitValue >= 0)) throw new RangeError('invalid payout input');
  return (amountCents * micro(endUnitValue)) / start;
}

export function payoutOf(p: {
  amountCents: bigint;
  startUnitValue: number;
  endUnitValue: number;
  plan: Plan;
  feePercent?: number;
}) {
  let profitCents = grossCentsOf(p.amountCents, p.startUnitValue, p.endUnitValue) - p.amountCents;
  // Low risk: deya taka surokkhito
  if (p.plan === 'low_risk' && profitCents < 0n) profitCents = 0n;
  const transactionFeeCents = profitCents > 0n ? percentOfCents(profitCents, p.feePercent ?? PAYOUT_FEE_PERCENT) : 0n;
  return { profitCents, transactionFeeCents, payoutCents: p.amountCents + profitCents - transactionFeeCents };
}
