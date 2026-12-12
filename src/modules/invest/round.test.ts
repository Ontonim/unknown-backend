import test from 'node:test';
import assert from 'node:assert/strict';
import { roundFigures, roundProfitCents, roundTermsAt, slotRatesOf, percentInX } from './round';
import { roundProblems } from '../staff/products';

test('round: low risk 6.5% on $1,000 = $1,065, no fee', () => {
  const f = roundFigures({ amountCents: 100_000n, returnPercent: 6.5 });
  assert.equal(f.profitCents, 6_500n);
  assert.equal(f.payoutCents, 106_500n);
  assert.equal(f.transactionFeeCents, 0n);
  // Puro $30,000 uthle company ferot dey $31,950
  assert.equal(roundFigures({ amountCents: 3_000_000n, returnPercent: 6.5 }).payoutCents, 3_195_000n);
  // Target puron na hole joto uthlo tar upor: $12,000 -> $12,780
  assert.equal(roundFigures({ amountCents: 1_200_000n, returnPercent: 6.5 }).payoutCents, 1_278_000n);
});

test('round: high risk profit, loss and total loss', () => {
  assert.equal(roundFigures({ amountCents: 50_000n, returnPercent: 5 }).payoutCents, 52_500n);
  assert.equal(roundFigures({ amountCents: 50_000n, returnPercent: -20 }).payoutCents, 40_000n);
  const gone = roundFigures({ amountCents: 50_000n, returnPercent: -100 });
  assert.equal(gone.payoutCents, 0n);
  assert.equal(gone.profitCents, -50_000n);
});

test('round: rounding never favours the platform on a loss or overpays a profit', () => {
  assert.equal(roundProfitCents(999n, 6.5), 64n); // 64.935 -> 64
  assert.equal(roundProfitCents(999n, -6.5), -64n); // loss 64.935 -> 64
});

test('round: a loss never goes past what was put in', () => {
  for (const p of [-100, -101, -25454, Number.NEGATIVE_INFINITY, Number.NaN]) {
    assert.equal(roundProfitCents(10_000n, p), -10_000n);
    assert.equal(roundFigures({ amountCents: 10_000n, returnPercent: p }).payoutCents, 0n);
  }
  assert.equal(roundFigures({ amountCents: 10_000n, returnPercent: -99.99 }).payoutCents, 1n);
});

test('round: slot rates read only known slots', () => {
  assert.deepEqual(slotRatesOf({ '4': 5, '8': -20, '5': 3, '12': 'x' }), { 4: 5, 8: -20 });
  assert.deepEqual(slotRatesOf(null), {});
  assert.deepEqual(slotRatesOf([1, 2]), {});
});

test('round: terms lock at invest time', () => {
  const now = new Date('2026-12-08T15:00:00Z');
  const payoutAt = new Date('2026-12-31T00:00:00Z');
  const low = roundTermsAt({ plans: ['low_risk'], slotHours: [], slotRates: null, slotTerms: null, fixedReturnPercent: 6.5 }, { payoutAt }, 'low_risk', null, now);
  assert.equal(low.maturesAt.getTime(), payoutAt.getTime());
  assert.equal(low.returnPercent, 6.5);

  const p = { plans: ['high_risk'], slotHours: [4, 8], slotRates: { '4': 5, '8': -20 }, slotTerms: { '8': { minX: 0, maxX: 2, reason: 'Prices fell.' } }, fixedReturnPercent: null };
  const high = roundTermsAt(p, { payoutAt: null }, 'high_risk', 8, now);
  assert.equal(high.maturesAt.toISOString(), '2026-12-08T23:00:00.000Z'); // 3pm + 8h = 11pm
  assert.equal(high.returnPercent, -20);
  assert.equal(high.resultReason, 'Prices fell.');
  assert.throws(() => roundTermsAt(p, { payoutAt: null }, 'high_risk', 12, now));
});

test('round: review rules', () => {
  const now = new Date('2026-12-01T00:00:00Z');
  const base = { fixedReturnPercent: 6.5, returnMinPercent: 5, returnMaxPercent: 8, slotHours: [], workEndsAt: '2026-12-30T00:00:00Z', payoutAt: '2026-12-31T00:00:00Z' };
  assert.deepEqual(roundProblems({ ...base, plans: ['low_risk'] }, '2026-12-15T23:59:00Z', now, {}), {});
  assert.ok(roundProblems({ ...base, plans: ['low_risk', 'high_risk'] }, null, now, {}).plans);
  assert.ok(roundProblems({ ...base, plans: ['low_risk'], workEndsAt: '2026-12-10T00:00:00Z' }, '2026-12-15T00:00:00Z', now, {})['round.workEndsAt']);
  assert.ok(roundProblems({ ...base, plans: ['low_risk'], payoutAt: '2026-12-20T00:00:00Z' }, '2026-12-15T00:00:00Z', now, {})['round.payoutAt']);
  assert.ok(roundProblems({ ...base, plans: ['high_risk'], slotHours: [] }, null, now, {})['round.slotHours']);
  assert.ok(roundProblems({ ...base, plans: ['high_risk'], slotHours: [4, 8] }, null, now, { 4: 5 })['round.slotRates']);
  // High risk: prottek slot-er range lage, ar % tar moddhe (+5% = 1.05x)
  assert.ok(roundProblems({ ...base, plans: ['high_risk'], slotHours: [4] }, null, now, { 4: 5 })['round.slotTerms']);
  assert.deepEqual(roundProblems({ ...base, plans: ['high_risk'], slotHours: [4] }, null, now, { 4: 5 }, { 4: { minX: 0, maxX: 2 } }), {});
  assert.ok(roundProblems({ ...base, plans: ['high_risk'], slotHours: [4] }, null, now, { 4: 300 }, { 4: { minX: 0, maxX: 2 } })['round.slotTerms']);
});

test('round: low risk return must sit inside the shown range', () => {
  const now = new Date('2026-12-01T00:00:00Z');
  const base = { plans: ['low_risk'], slotHours: [], workEndsAt: '2026-12-30T00:00:00Z', payoutAt: '2026-12-31T00:00:00Z' };
  assert.ok(roundProblems({ ...base, fixedReturnPercent: 8, returnMinPercent: null, returnMaxPercent: null }, null, now, {})['round.returnMinPercent']);
  assert.ok(roundProblems({ ...base, fixedReturnPercent: 12, returnMinPercent: 7, returnMaxPercent: 10 }, null, now, {})['round.fixedReturnPercent']);
  assert.ok(roundProblems({ ...base, fixedReturnPercent: 8, returnMinPercent: 10, returnMaxPercent: 7 }, null, now, {})['round.returnMinPercent']);
  assert.deepEqual(roundProblems({ ...base, fixedReturnPercent: 8, returnMinPercent: 7, returnMaxPercent: 10 }, null, now, {}), {});
});

test('round: estimate in x', () => {
  assert.equal(percentInX(300, { minX: 0, maxX: 4 }), true); // $100 -> $400
  assert.equal(percentInX(-100, { minX: 0, maxX: 4 }), true);
  assert.equal(percentInX(301, { minX: 0, maxX: 4 }), false);
  assert.equal(percentInX(-20, { minX: 1, maxX: 2 }), false);
});
