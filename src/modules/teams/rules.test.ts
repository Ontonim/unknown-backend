import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TeamRole } from '@prisma/client';
import {
  benefitLevel, benefitsFor, canRemove, rewardAmount, rewardRate, splitReward, cycleState, stayedInTeam, cycleTerms, isReservedSlug, moderatorLimit, moderatorsToDemote, needPercent, percentOf, pickSuccessor, SLUG, teamCredit, tierValue, topChanges, commissionsFor, commissionAmount,
  visibleMembers, type RankedMember,
} from './rules';

const day = (n: number) => new Date(Date.UTC(2026, 0, n));
const m = (userId: string, role: TeamRole, joined: number, promoted?: number): RankedMember => ({
  userId, role, joinedAt: day(joined), promotedAt: promoted ? day(promoted) : null,
});

test('teams: 1 moderator up to 25 members, 2 above, 3 from 50', () => {
  assert.deepEqual([1, 25, 26, 49, 50, 500].map((n) => moderatorLimit(n)), [1, 1, 2, 2, 3, 3]);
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

/* ------------------------------ cycle (dhap 2) ------------------------------ */

const H = 3_600_000;

test('teams: counted contribution is weighted by lock time, full at 720 hours (plan §7.2)', () => {
  assert.equal(teamCredit(100_000n, 4 * H, 720), 555n); // $1,000 for 4 hours = $5.55
  assert.equal(teamCredit(100_000n, 24 * H, 720), 3_333n); // 24 hours = $33.33
  assert.equal(teamCredit(100_000n, 15 * 24 * H, 720), 50_000n); // 15 days = half
  assert.equal(teamCredit(100_000n, 30 * 24 * H, 720), 100_000n);
  assert.equal(teamCredit(100_000n, 90 * 24 * H, 720), 100_000n, 'never more than the amount');
  assert.equal(teamCredit(100_000n, 0, 720), 0n);
  assert.equal(teamCredit(0n, 24 * H, 720), 0n);
  // Ekhonkar default: 14 din (336 ghonta) = puro
  assert.deepEqual([4, 24, 7 * 24, 14 * 24, 15 * 24].map((h) => teamCredit(100_000n, h * H, 336)), [1_190n, 7_142n, 50_000n, 100_000n, 100_000n]);
});

test('teams: target is members x $1,000 and the minimum is half of an equal share (plan §6.2)', () => {
  assert.deepEqual(cycleTerms(10, { perMemberTargetCents: 100_000, minShareRatio: 0.5 }), { targetCents: 1_000_000n, minimumCents: 50_000n });
  assert.deepEqual(cycleTerms(5, { perMemberTargetCents: 100_000, minShareRatio: 0.5 }), { targetCents: 500_000n, minimumCents: 50_000n });
});

test('teams: percent of target rounds down, what is still needed rounds up', () => {
  assert.equal(percentOf(50_000n, 1_000_000n), 5);
  assert.equal(percentOf(1n, 3n), 33.33);
  assert.equal(percentOf(0n, 1_000_000n), 0);
  assert.equal(percentOf(5n, 0n), 0);
  assert.equal(needPercent(30_000n, 50_000n, 1_000_000n), 2);
  assert.equal(needPercent(1n, 50_000n, 1_000_000n), 5);
  assert.equal(needPercent(60_000n, 50_000n, 1_000_000n), 0);
  assert.equal(needPercent(0n, 1n, 3n), 33.34);
});

const seat = (userId: string, required: boolean, contributedCents: bigint, left = false) => ({ userId, required, contributedCents, leftAt: left ? day(2) : null });
const terms = { targetCents: 500_000n, minimumCents: 50_000n };

test('teams: a cycle completes only when the total and every starting member minimum are met (plan §8.1)', () => {
  const full = [seat('a', true, 300_000n), seat('b', true, 50_000n), seat('c', true, 50_000n), seat('d', true, 50_000n), seat('e', true, 50_000n)];
  assert.equal(cycleState({ ...terms, totalCents: 500_000n }, full, 5, 5).complete, true);

  const lagging = full.map((s) => (s.userId === 'e' ? { ...s, contributedCents: 10_000n } : s));
  const s = cycleState({ ...terms, totalCents: 460_000n + 50_000n }, lagging, 5, 5);
  assert.equal(s.reached, true);
  assert.equal(s.complete, false, 'one member behind holds the cycle');
  assert.deepEqual(s.behind.map((x) => x.userId), ['e']);
});

test('teams: mid-cycle joiners and leavers need no minimum; under 5 members the cycle pauses', () => {
  const seats = [seat('a', true, 400_000n), seat('b', true, 50_000n), seat('c', true, 50_000n), seat('d', true, 50_000n), seat('gone', true, 0n, true), seat('new', false, 0n)];
  assert.equal(cycleState({ ...terms, totalCents: 550_000n }, seats, 5, 5).complete, true);
  const paused = cycleState({ ...terms, totalCents: 550_000n }, seats, 4, 5);
  assert.equal(paused.running, false);
  assert.equal(paused.complete, false);
});

test('teams: top list changes', () => {
  assert.deepEqual(topChanges(['a', 'b', 'c'], ['b', 'c', 'd']), { entered: ['d'], left: ['a'] });
  assert.deepEqual(topChanges(['a'], ['a']), { entered: [], left: [] });
});

test('teams: new fixed addresses cannot be team usernames', () => {
  for (const s of ['leaderboard', 'credit-preview', 'rewards', 'recruits', 'benefits']) assert.equal(isReservedSlug(s), true);
});

/* ---------------------------- shubidha (dhap 3) ---------------------------- */

test('teams: 10 active members waive the withdrawal fee, fewer get nothing', () => {
  const r = { feeWaiverMin: 10 };
  assert.deepEqual([0, 5, 9, 10, 40].map((n) => benefitLevel(n, r)), [0, 0, 0, 2, 2]);
  assert.deepEqual(benefitsFor(9, r), { feeWaiver: false });
  assert.deepEqual(benefitsFor(10, r), { feeWaiver: true });
});

/* ----------------------------- reward (dhap 4) ----------------------------- */

const TIERS: [number, number][] = [[5, 0.01], [10, 0.0125], [25, 0.015], [50, 0.02], [51, 0.025], [100, 0.03]];

test('teams: the reward rate grows with the cycle members (plan §8.2)', () => {
  assert.deepEqual([4, 5, 9, 10, 24, 25, 49, 50, 51, 99, 100, 300].map((n) => rewardRate(n, TIERS)), [0, 0.01, 0.01, 0.0125, 0.0125, 0.015, 0.015, 0.02, 0.025, 0.025, 0.03, 0.03]);
  assert.equal(rewardAmount(500_000n, 0.01), 5_000n, '5 members: $5,000 target, $50');
  assert.equal(rewardAmount(1_000_000n, 0.0125), 12_500n, '10 members: $125');
  assert.equal(rewardAmount(2_500_000n, 0.015), 37_500n, '25 members: $375');
  assert.equal(rewardAmount(5_000_000n, 0.02), 100_000n, '50 members: $1,000');
  assert.equal(rewardAmount(500_000n, 0), 0n);
});

test('teams: each share follows the contribution, rounded down, the rest to the biggest (plan §8.3)', () => {
  const seat = (userId: string, c: bigint) => ({ userId, contributedCents: c });
  const split = splitReward(5_000n, [seat('lead', 200_001n), seat('a', 100_000n), seat('b', 100_000n), seat('c', 50_000n), seat('d', 50_000n), seat('none', 0n)]);
  assert.deepEqual(split.map((s) => [s.userId, s.amountCents]), [['lead', 2_004n], ['a', 999n], ['b', 999n], ['c', 499n], ['d', 499n]]);
  assert.equal(split.reduce((n, s) => n + s.amountCents, 0n), 5_000n, 'nothing lost or added');
  assert.equal(split[1]!.sharePercent, 19.99);
  // Rahim 18% of $125 = $22.50 (§8.3 example)
  const rahim = splitReward(12_500n, [seat('rahim', 18n), seat('rest', 82n)]);
  assert.equal(rahim[0]!.amountCents, 2_250n);
  assert.deepEqual(splitReward(5_000n, [seat('x', 0n)]), []);
  assert.deepEqual(splitReward(0n, [seat('x', 10n)]), []);
});

test('teams: Team rules tiers can change; unsorted tiers still read in order (dhap 6)', () => {
  const tiers: [number, number][] = [[10, 3], [1, 1], [5, 2]];
  assert.deepEqual([0, 1, 4, 5, 9, 10, 99].map((n) => tierValue(n, tiers)), [0, 1, 1, 2, 2, 3, 3]);
  assert.deepEqual([3, 6, 12].map((n) => moderatorLimit(n, [[1, 1], [5, 2]])), [1, 2, 2]);
  const team = [m('l', 'leader', 1), m('a', 'moderator', 2, 3), m('b', 'moderator', 2, 4), m('c', 'member', 2), m('d', 'member', 2), m('e', 'member', 2)];
  assert.deepEqual(moderatorsToDemote(team, [[1, 1], [5, 2]]), [], '6 members, 2 allowed');
  assert.deepEqual(moderatorsToDemote(team, [[1, 1], [10, 2]]).map((x) => x.userId), ['b'], 'the newest moderator goes first');
  assert.equal(rewardRate(7, [[5, 0.02]]), 0.02);
});

test('teams: the leader earns only while the member stays in the team they invested from', () => {
  const inv = { teamId: 'a', investedAt: day(10) };
  assert.equal(stayedInTeam({ teamId: 'a', joinedAt: day(1) }, inv), true);
  assert.equal(stayedInTeam({ teamId: 'a', joinedAt: day(10) }, inv), true, 'joined and invested at the same moment');
  assert.equal(stayedInTeam(null, inv), false, 'left');
  assert.equal(stayedInTeam({ teamId: 'b', joinedAt: day(11) }, inv), false, 'moved to another team');
  assert.equal(stayedInTeam({ teamId: 'a', joinedAt: day(12) }, inv), false, 'left and came back');
  assert.equal(stayedInTeam({ teamId: 'a', joinedAt: day(12) }, { teamId: null, investedAt: day(10) }), false, 'invested before any team');
});

test('teams: with recruiter commission off the leader gets 5%, also for someone they brought', () => {
  const off = { investorId: 'i', profitCents: 10_000n, recruiterPercent: 0, leaderPercent: 5, leaderId: 'l' };
  for (const recruiterId of [null, 'm', 'l']) {
    assert.deepEqual(commissionsFor({ ...off, recruiterId }).map((c) => [c.kind, c.userId, c.amountCents]), [['leader', 'l', 500n]]);
  }
});

test('teams: commission is 5% to whoever brought them and 2% to the leader, of the profit (commission plan)', () => {
  const base = { investorId: 's', profitCents: 10_000n, recruiterPercent: 5, leaderPercent: 2 };
  assert.deepEqual(commissionsFor({ ...base, recruiterId: 'm', leaderId: 'l' }).map((c) => [c.kind, c.userId, c.amountCents]), [['recruiter', 'm', 500n], ['leader', 'l', 200n]]);
  assert.deepEqual(commissionsFor({ ...base, recruiterId: 'l', leaderId: 'l' }).map((c) => [c.kind, c.amountCents]), [['recruiter', 500n]], 'the leader brought them: one, the bigger');
  assert.deepEqual(commissionsFor({ ...base, recruiterId: 'l', leaderId: 'l', recruiterPercent: 1 }).map((c) => [c.kind, c.amountCents]), [['leader', 200n]]);
  assert.deepEqual(commissionsFor({ ...base, investorId: 'l', recruiterId: null, leaderId: 'l' }), [], 'not on your own profit');
  assert.deepEqual(commissionsFor({ ...base, recruiterId: null, leaderId: 'l' }).map((c) => c.kind), ['leader'], 'nobody brought them: the leader still');
  assert.deepEqual(commissionsFor({ ...base, profitCents: 0n, recruiterId: 'm', leaderId: 'l' }), [], 'no profit');
  assert.deepEqual(commissionsFor({ ...base, profitCents: -500n, recruiterId: 'm', leaderId: 'l' }), []);
  assert.deepEqual(commissionsFor({ ...base, profitCents: 19n, recruiterId: 'm', leaderId: 'l' }).map((c) => c.amountCents), [], 'under a cent: nothing');
  assert.deepEqual([commissionAmount(10_001n, 2.5), commissionAmount(333n, 5), commissionAmount(100n, 0)], [250n, 16n, 0n], 'rounded down');
});
