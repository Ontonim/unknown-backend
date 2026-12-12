import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addressBlockedUntil, waitText } from './gap';

const H = 3_600_000;
const t0 = Date.UTC(2026, 11, 11, 10, 0);

test('no earlier address: can add now', () => {
  assert.equal(addressBlockedUntil(null, 4, t0), null);
});

test('inside 4 hours: blocked until 4 hours after the last one', () => {
  const until = addressBlockedUntil(new Date(t0 - H), 4, t0);
  assert.equal(until?.getTime(), t0 + 3 * H);
});

test('after 4 hours: can add', () => {
  assert.equal(addressBlockedUntil(new Date(t0 - 4 * H), 4, t0), null);
});

test('0 hours turns the rule off', () => {
  assert.equal(addressBlockedUntil(new Date(t0 - 1), 0, t0), null);
});

test('wait text', () => {
  assert.equal(waitText(new Date(t0 + 3 * H + 12 * 60_000), t0), '3 h 12 min');
  assert.equal(waitText(new Date(t0 + 4 * H), t0), '4 h');
  assert.equal(waitText(new Date(t0 + 45 * 60_000), t0), '45 min');
  assert.equal(waitText(new Date(t0 + 1000), t0), '1 min');
});
