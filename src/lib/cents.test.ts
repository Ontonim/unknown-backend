import test from 'node:test';
import assert from 'node:assert/strict';
import { centsToNumber, percentOfCents } from './cents';

test('percentOfCents: niche round (doc 00 rule 15)', () => {
  assert.equal(percentOfCents(1990n, 2.5), 49n); // $19.90 -> $0.49
  assert.equal(percentOfCents(2000n, 2.5), 50n);
  assert.equal(percentOfCents(39n, 2.5), 0n);
  assert.equal(percentOfCents(100_00n, 100), 100_00n);
  assert.equal(percentOfCents(100_00n, 0), 0n);
});

test('percentOfCents: bhul input', () => {
  assert.throws(() => percentOfCents(-1n, 2.5), RangeError);
  assert.throws(() => percentOfCents(100n, -1), RangeError);
  assert.throws(() => percentOfCents(100n, 2.555), RangeError);
  assert.throws(() => percentOfCents(100n, Number.NaN), RangeError);
});

test('centsToNumber: safe integer-er baire error', () => {
  assert.equal(centsToNumber(65_000n), 65000);
  assert.equal(centsToNumber(-101_990n), -101990);
  assert.throws(() => centsToNumber(2n ** 60n), RangeError);
});
