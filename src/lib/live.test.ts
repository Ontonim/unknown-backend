import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { audience, liveVersion, markInvestor, publish, subscribe, withLive, type LiveEvent } from './live';

const listen = (rooms: string[]) => {
  const got: LiveEvent[] = [];
  const stop = subscribe(rooms, (e) => got.push(e));
  return { got, stop };
};

test('live: each room hears only its own events, once', () => {
  const a = listen([audience.investor('a'), audience.market]);
  const b = listen([audience.investor('b')]);
  publish([audience.investor('a'), audience.investor('a'), audience.staff], 'wallet');
  assert.equal(a.got.length, 1);
  assert.equal(a.got[0]!.type, 'wallet');
  assert.equal(b.got.length, 0, "another investor never hears it");

  publish([audience.market], 'products', 'prd_1');
  assert.equal(a.got.at(-1)!.productId, 'prd_1');
  a.stop();
  publish([audience.market], 'products');
  assert.equal(a.got.length, 2, 'nothing after stop');
  b.stop();
});

test('live: a background job signals the investors it touched, after it finishes', async () => {
  const one = listen([audience.investor('u1')]);
  const staff = listen([audience.staff]);
  const result = await withLive('investments', [audience.staff], async () => {
    markInvestor('u1');
    assert.equal(one.got.length, 0, 'not before the work is done');
    return 7;
  });
  assert.equal(result, 7);
  assert.equal(one.got.length, 1);
  assert.equal(staff.got.length, 1);

  // Nothing touched and nothing changed: no signal
  await withLive('investments', [audience.staff], async () => 0, (n) => n > 0);
  assert.equal(staff.got.length, 1);
  // Changed without an investor: only the rooms
  await withLive('campaigns', [audience.staff], async () => 1, (n) => n > 0);
  assert.equal(staff.got.length, 2);
  // Outside a job, marking does nothing
  markInvestor('u1');
  one.stop();
  staff.stop();
});

test('live: a burst of the same change reaches a screen once now and once at the end of the window', async () => {
  const room = audience.investor('burst');
  const l = listen([room]);
  const before = liveVersion();
  for (let i = 0; i < 5; i++) publish([room], 'products', 'prd_burst');
  assert.equal(l.got.length, 1, 'first one goes at once');
  assert.equal(liveVersion(), before + 5, 'version moves on every change, so cached answers refresh');
  await sleep(1_100);
  assert.equal(l.got.length, 2, 'the rest arrive as one trailing event');
  assert.equal(l.got[1]!.id, before + 5, 'the trailing event carries the latest version');
  l.stop();
});
