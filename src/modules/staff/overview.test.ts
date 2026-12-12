import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bdMidnight, bucketStep, MAX_BUCKETS, windowOf } from './overview';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// 2026-12-10 15:30 UTC = 21:30 in Bangladesh
const NOW = Date.UTC(2026, 11, 10, 15, 30);

test('overview: today starts at midnight in Bangladesh', () => {
  assert.equal(new Date(bdMidnight(NOW)).toISOString(), '2026-12-09T18:00:00.000Z');
  // 19:00 UTC is already the next day in Bangladesh
  assert.equal(new Date(bdMidnight(Date.UTC(2026, 11, 10, 19))).toISOString(), '2026-12-10T18:00:00.000Z');
  const w = windowOf('today', NOW, null);
  assert.equal(w.from, bdMidnight(NOW));
  assert.deepEqual(w.previous, { from: w.from - w.span, to: w.from });
});

test('overview: fixed ranges go back from now and compare with the period before', () => {
  const w = windowOf('7d', NOW, null);
  assert.equal(w.to - w.from, 7 * DAY);
  assert.equal(w.previous!.to, w.from);
  assert.equal(w.previous!.from, w.from - 7 * DAY);
  assert.equal(windowOf('6m', NOW, null).span, 180 * DAY);
});

test('overview: "all" starts at the first activity and has nothing to compare with', () => {
  const first = NOW - 40 * DAY;
  const w = windowOf('all', NOW, first);
  assert.equal(w.from, first);
  assert.equal(w.previous, null);
  // No activity yet: the last day
  assert.equal(windowOf('all', NOW, null).from, NOW - DAY);
});

test('overview: charts never have more than the maximum buckets', () => {
  for (const span of [HOUR, 4 * HOUR, 12 * HOUR, DAY, 3 * DAY, 7 * DAY, 15 * DAY, 30 * DAY, 180 * DAY]) {
    const step = bucketStep(span);
    assert.ok(span / step <= MAX_BUCKETS, `${span} / ${step}`);
  }
  assert.equal(bucketStep(4 * HOUR), 10 * 60_000);
  assert.equal(bucketStep(7 * DAY), 6 * HOUR);
  // Daily and longer buckets start at midnight in Bangladesh
  const w = windowOf('3m', NOW, null);
  assert.ok(w.step >= DAY);
  assert.equal(w.origin, bdMidnight(w.from));
});
