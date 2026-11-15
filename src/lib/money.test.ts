import { test } from 'node:test';
import assert from 'node:assert/strict';
import { amountField, poishaToTaka, profitOf, splitInstallments, takaToPoisha } from './money';

test('taka <-> poisha', () => {
  assert.equal(takaToPoisha(100.5), 10050n);
  assert.equal(takaToPoisha(0.29), 29n); // float trap: 0.29*100 = 28.999...
  assert.equal(poishaToTaka(10050n), 100.5);
});

test('amountField: validation', () => {
  const f = amountField(100);
  assert.equal(f.parse(150.25), 15025n);
  assert.throws(() => f.parse(99.99)); // minimum
  assert.throws(() => f.parse(100.123)); // 3 decimal
  assert.throws(() => f.parse(NaN));
  assert.throws(() => f.parse(1e12)); // maximum
  assert.throws(() => f.parse('100')); // string na
});

test('splitInstallments: 1050 tk / 7 din = 150 tk/din', () => {
  const parts = splitInstallments(105_000n, 7);
  assert.equal(parts.length, 7);
  assert.ok(parts.every((p) => p === 15_000n));
});

test('splitInstallments: baki poisha shesh dine, jog-fol thik total', () => {
  const total = 103_000n; // 1030 tk / 7
  const parts = splitInstallments(total, 7);
  assert.equal(parts.reduce((a, b) => a + b, 0n), total);
  assert.equal(parts[0], 14_714n);
  assert.equal(parts[6], 14_716n);
  for (const days of [1, 2, 3, 7, 10, 30, 365]) {
    for (const t of [1n, 99n, 100_000n, 123_457n, 99_999_999n]) {
      assert.equal(splitInstallments(t, days).reduce((a, b) => a + b, 0n), t);
    }
  }
});

test('profitOf: 1000 tk @ 5% = 50 tk', () => {
  assert.equal(profitOf(100_000n, 5), 5_000n);
  assert.equal(profitOf(100_000n, 5.25), 5_250n);
  assert.equal(profitOf(333n, 5), 17n); // 16.65 -> round half up
});

import { accrualAt, DAY_MS } from './accrual';

test('accrualAt: 1050 tk / 7 din = protidin 150', () => {
  const startedAt = new Date('2026-11-14T00:00:00Z');
  const inv = { payableAmount: 105_000n, durationDays: 7, startedAt, status: 'ACTIVE' as const };
  assert.equal(accrualAt(inv, startedAt).accrued, 0n);
  assert.equal(accrualAt(inv, new Date(startedAt.getTime() + DAY_MS - 1)).accrued, 0n);
  assert.equal(accrualAt(inv, new Date(startedAt.getTime() + DAY_MS)).accrued, 15_000n);
  const d3 = accrualAt(inv, new Date(startedAt.getTime() + 3.5 * DAY_MS));
  assert.equal(d3.accrued, 45_000n);
  assert.equal(d3.remaining, 60_000n);
  assert.equal(d3.dayIndex, 3);
  assert.equal(accrualAt(inv, new Date(startedAt.getTime() + 30 * DAY_MS)).accrued, 105_000n); // cap
  assert.equal(accrualAt({ ...inv, status: 'PAID' }, startedAt).accrued, 105_000n);
  assert.equal(accrualAt({ ...inv, status: 'REFUNDED' }, startedAt).accrued, 0n);
});

test('accrualAt: shesh din-e jog-fol thik payable', () => {
  const startedAt = new Date('2026-11-14T00:00:00Z');
  const inv = { payableAmount: 103_000n, durationDays: 7, startedAt, status: 'ACTIVE' as const };
  assert.equal(accrualAt(inv, new Date(startedAt.getTime() + 7 * DAY_MS)).accrued, 103_000n);
  assert.equal(accrualAt(inv, new Date(startedAt.getTime() + 6 * DAY_MS)).accrued, 103_000n - 14_716n);
});
