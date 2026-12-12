import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TeamRole } from '@prisma/client';
import { canRemove, isReservedSlug, moderatorLimit, moderatorsToDemote, pickSuccessor, SLUG, visibleMembers, type RankedMember } from './rules';

const day = (n: number) => new Date(Date.UTC(2026, 0, n));
const m = (userId: string, role: TeamRole, joined: number, promoted?: number): RankedMember => ({
  userId, role, joinedAt: day(joined), promotedAt: promoted ? day(promoted) : null,
});

test('teams: 1 moderator up to 25 members, 2 above, 3 from 50', () => {
  assert.deepEqual([1, 25, 26, 49, 50, 500].map(moderatorLimit), [1, 1, 2, 2, 3, 3]);
});

test('teams: the longest-serving moderator takes over, even over an older member', () => {
  assert.equal(pickSuccessor([m('old', 'member', 1), m('mod2', 'moderator', 2, 9), m('mod1', 'moderator', 3, 8)])?.userId, 'mod1');
});

test('teams: with no moderator the oldest member takes over; nobody left is null', () => {
  assert.equal(pickSuccessor([m('b', 'member', 5), m('a', 'member', 4)])?.userId, 'a');
  assert.equal(pickSuccessor([m('l', 'leader', 1)]), null);
});

test('teams: the newest moderators step down when the team shrinks', () => {
  const team = [m('l', 'leader', 1), m('m1', 'moderator', 2, 3), m('m2', 'moderator', 2, 9)];
  assert.deepEqual(moderatorsToDemote(team).map((x) => x.userId), ['m2']);
  assert.deepEqual(moderatorsToDemote(team.slice(0, 2)), []);
});

test('teams: who can remove whom', () => {
  assert.equal(canRemove('leader', 'moderator'), true);
  assert.equal(canRemove('moderator', 'member'), true);
  assert.equal(canRemove('moderator', 'moderator'), false);
  assert.equal(canRemove('moderator', 'leader'), false);
  assert.equal(canRemove('member', 'member'), false);
  assert.equal(canRemove(null, 'member'), false);
});

test('teams: member list privacy', () => {
  const list = [m('l', 'leader', 1), m('mod', 'moderator', 2), m('a', 'member', 3), m('b', 'member', 4)];
  const seen = (userId: string, role: TeamRole | null, v: 'public' | 'members' | 'private') =>
    visibleMembers(list, { userId, role }, v)?.map((x) => x.userId) ?? null;
  assert.equal(seen('x', null, 'public')?.length, 4);
  assert.equal(seen('x', null, 'members'), null);
  assert.equal(seen('x', null, 'private'), null);
  assert.equal(seen('a', 'member', 'members')?.length, 4);
  assert.deepEqual(seen('a', 'member', 'private'), ['l', 'a']);
  assert.equal(seen('mod', 'moderator', 'private')?.length, 4);
});

test('teams: usernames', () => {
  for (const ok of ['abc', 'tigers_01', 'a-b']) assert.ok(SLUG.test(ok), ok);
  for (const bad of ['ab', 'Tigers', '-abc', 'abc_', 'a b c', 'a.b.c', 'x'.repeat(31)]) assert.ok(!SLUG.test(bad), bad);
  assert.ok(isReservedSlug('join-requests'));
});
