/**
 * Team rules, milestone ar team notification switch (TEAM_FEATURE_PLAN.md, dhap 5 ar 6). Commission: e2e-teams-commission.ts.
 * SHUDHU khali local database:
 *
 *   DATABASE_URL=postgresql://postgres@127.0.0.1:5599/teams_test npx tsx scripts/e2e-teams-rules.ts
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';

const url = process.env.DATABASE_URL ?? '';
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url)) {
  console.error('This check writes test data, so it only runs on a local DATABASE_URL.');
  process.exit(1);
}
process.env.DIRECT_URL = url;
process.env.REDIS_URL = '';
process.env.NODE_ENV = 'test';

type Json = any;
type Person = { id: string; username: string; token: string };
const DAY = 24 * 3_600_000;

async function main() {
  const { prisma } = await import('../src/lib/prisma.js');
  const { createApp } = await import('../src/app.js');
  const { signAccessToken } = await import('../src/lib/tokens.js');
  const { openInvestment } = await import('../src/modules/invest/service.js');
  const { runTeamTick } = await import('../src/modules/teams/cycles.js');
  const { runBenefitTick } = await import('../src/modules/teams/benefits.js');
  const { staffSession } = await import('./staff-session.js');

  const server = http.createServer(createApp());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const log = (m: string) => console.log(`  ok  ${m}`);
  const tag = randomUUID().slice(0, 6);
  let n = 0;

  async function person(): Promise<Person> {
    n += 1;
    const username = `t${tag}_${n}`;
    const u = await prisma.user.create({
      data: { publicId: String(Math.floor(1e9 + Math.random() * 9e9)), username, passwordHash: 'x', mobile: `+88015${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, role: 'USER', status: 'ACTIVE', kycStatus: 'approved' },
    });
    await prisma.investorWallet.create({ data: { userId: u.id, availableCents: 10_000_000n } });
    return { id: u.id, username, token: signAccessToken(u.id, 'USER', undefined as unknown as string) };
  }
  async function call(method: string, path: string, token: string | null, body?: unknown, stepUp = false) {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(stepUp ? { 'step-up-token': 'test-step-up' } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : null) as Json };
  }
  async function expect(status: number, code: string | null, method: string, path: string, token: string | null, body?: unknown, stepUp = false): Promise<Json> {
    const r = await call(method, path, token, body, stepUp);
    assert.equal(r.status, status, `${method} ${path}: ${r.status} ${JSON.stringify(r.body)}`);
    if (code) assert.equal(String(r.body.error.code).toLowerCase(), code);
    return r.body;
  }
  async function invite(slug: string, by: Person, who: Person) {
    const q = await expect(201, null, 'POST', `/api/teams/${slug}/invites`, by.token, { username: who.username });
    const id = q.invites.find((i: Json) => i.username === who.username).id;
    await expect(200, null, 'POST', `/api/teams/join-requests/${id}/accept`, who.token);
  }
  async function ask(slug: string, by: Person, who: Person) {
    await expect(201, null, 'POST', `/api/teams/${slug}/join-requests`, who.token);
    const q = await expect(200, null, 'GET', `/api/teams/${slug}/queue`, by.token);
    await expect(200, null, 'POST', `/api/teams/join-requests/${q.requests.find((r: Json) => r.username === who.username).id}/approve`, by.token);
  }
  const notices = (who: Person, type: string) => prisma.notification.findMany({ where: { userId: who.id, type }, orderBy: { createdAt: 'asc' } });

  const company = await prisma.listedCompany.create({ data: { slug: `rules-co-${tag}`, name: 'Rules Test Co', category: 'food_and_drink', countries: ['BD'] } });
  const product = await prisma.listedProduct.create({
    data: {
      slug: `rules-${tag}`, name: 'Rules test', companyId: company.id, category: 'food_and_drink', description: 'test',
      plans: ['low_risk'], investorSharePercent: 100, minInvestmentCents: 100n, maxInvestmentCents: 100_000_000n, publishedAt: new Date(Date.now() - DAY),
      campaigns: { create: { status: 'live', targetCapCents: 1_000_000_000n, startsAt: new Date(Date.now() - DAY), endsAt: new Date(Date.now() + 60 * DAY) } },
    },
    include: { campaigns: true },
  });
  async function put(...items: [Person, number][]) {
    const ids: string[] = [];
    for (const [who, cents] of items) {
      const inv = await prisma.$transaction((tx) =>
        openInvestment(tx, {
          userId: who.id, productId: product.id, campaignId: product.campaigns[0]!.id, plan: 'low_risk', lockDays: 30,
          amountCents: BigInt(cents), autoRenew: false, acceptedRiskAt: new Date(), startUnitValue: 1, now: new Date(),
        }),
      );
      ids.push(inv.id);
    }
    await prisma.listedInvestment.updateMany({ where: { id: { in: ids } }, data: { cancellableUntil: new Date(Date.now() - 60_000) } });
    await runTeamTick();
  }

  const admin = (await staffSession(prisma, { name: 'Rules Admin' })).token;
  const rulesUrl = '/api/admin/settings/team-rules';
  const setRules = (body: object) => expect(200, null, 'PUT', rulesUrl, admin, { reason: 'E2E check.', ...body }, true);
  const [lead, a, b, c, d, e, f] = [await person(), await person(), await person(), await person(), await person(), await person(), await person()];
  const slug = `rul-${tag}`;

  console.log('\nTeam rules');
  const start = await expect(200, null, 'GET', rulesUrl, admin);
  assert.deepEqual([start.rules.commissionEnabled, start.rules.milestonesEnabled, start.appliesTo], [false, false, 'new_cycles'], 'off by default');
  assert.deepEqual(start.rules.moderatorTiers, [[1, 1], [26, 2], [50, 3]]);
  await expect(403, 'step_up_required', 'PUT', rulesUrl, admin, { reason: 'x', inviteExpiryHours: 48 });
  await expect(422, null, 'PUT', rulesUrl, admin, { inviteExpiryHours: 48 }, true);
  const bad = await expect(422, 'validation_failed', 'PUT', rulesUrl, admin, { reason: 'x', milestonesEnabled: true }, true);
  assert.ok(bad.error.fields.milestones, 'turning milestones on needs an amount');
  assert.ok((await expect(422, null, 'PUT', rulesUrl, admin, { reason: 'x', rewardTiers: [[10, 0.01], [5, 0.02]] }, true)).error.fields.rewardTiers);
  await expect(422, null, 'PUT', rulesUrl, admin, { reason: 'x', rewardTiers: [[6, 0.01]] }, true); // 5 jon-e cycle, kintu reward 6 theke
  await expect(422, null, 'PUT', rulesUrl, admin, { reason: 'x' }, true);

  await expect(201, null, 'POST', '/api/teams', lead.token, { name: `Rules ${tag}`, slug });
  await invite(slug, lead, a);
  assert.equal((await expect(200, null, 'GET', `/api/teams/${slug}/milestones`, lead.token)).enabled, false, 'tab hidden while off');
  assert.deepEqual((await expect(200, null, 'GET', `/api/teams/${slug}`, lead.token)).features, { referrals: false, milestones: false });

  const saved = await setRules({ inviteExpiryHours: 48, moderatorTiers: [[1, 2], [26, 3], [50, 4]], milestonesEnabled: true, milestones: { '6': 2_000 } });
  assert.deepEqual([saved.rules.inviteExpiryHours, saved.rules.requestExpiryHours, saved.rules.milestones], [48, 24, { '6': 2_000 }], 'only what was sent changes');
  const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'settings.team_rules' }, orderBy: { createdAt: 'desc' } });
  assert.equal(audit.reason, 'E2E check.');
  assert.ok((audit.changes as Json[]).some((x) => x.field === 'inviteExpiryHours' && x.after === 48));
  log('off by default; needs a code and a reason; checks the numbers; only sent fields change; audit log');

  console.log('\nRules take effect');
  await expect(201, null, 'POST', `/api/teams/${slug}/invites`, lead.token, { username: b.username });
  const inv = await prisma.teamJoinRequest.findFirstOrThrow({ where: { userId: b.id, kind: 'invite' } });
  assert.equal(Math.round((inv.expiresAt.getTime() - inv.createdAt.getTime()) / 3_600_000), 48);
  assert.match((await notices(b, 'team_invite'))[0]!.body, /lasts 48 hours/);
  await expect(200, null, 'POST', `/api/teams/join-requests/${inv.id}/accept`, b.token);
  await invite(slug, lead, c);
  await expect(200, null, 'PATCH', `/api/teams/${slug}/members/${a.username}`, lead.token, { role: 'moderator' });
  await expect(200, null, 'PATCH', `/api/teams/${slug}/members/${b.username}`, lead.token, { role: 'moderator' });
  await expect(409, 'moderator_limit', 'PATCH', `/api/teams/${slug}/members/${c.username}`, lead.token, { role: 'moderator' });
  assert.equal((await expect(200, null, 'GET', `/api/teams/${slug}`, lead.token)).moderatorLimit, 2);
  log('invite lasts 48 hours; a small team can now have 2 moderators');

  console.log('\nMilestone tab');
  await ask(slug, b, d);
  const c1 = await prisma.teamCycle.findFirstOrThrow({ where: { team: { slug }, status: 'open' } });
  assert.equal(c1.rewardRate, 0.01, 'rate fixed when the cycle starts');
  await setRules({ rewardTiers: [[5, 0.02]] });
  await invite(slug, lead, e); // majhe join
  let view = await expect(200, null, 'GET', `/api/teams/${slug}/milestones`, lead.token);
  assert.deepEqual([view.enabled, view.milestones], [true, [{ activeMembers: 6, amountCents: 2_000, reward: null, reached: false }]]);
  assert.equal((await expect(200, null, 'GET', `/api/teams/${slug}/milestones`, b.token)).milestones[0].amountCents, null, 'only the leader sees the amount');
  await expect(403, 'forbidden', 'GET', `/api/teams/${slug}/milestones`, c.token);
  assert.equal((await expect(200, null, 'GET', `/api/teams/${slug}`, c.token)).features.milestones, true);
  await put([c, 50_000], [a, 50_000]);
  log('leaders and moderators see the milestone tab; only the leader sees the amount');

  console.log('\nCycle and milestone');
  await put([lead, 250_000], [b, 100_000], [d, 50_000]);
  const done = await prisma.teamCycle.findUniqueOrThrow({ where: { id: c1.id }, include: { reward: true } });
  assert.deepEqual([done.status, done.reward?.amountCents, done.reward?.ratePercent], ['completed', 5_000n, 1], 'the running cycle kept its 1%');
  const c2 = await prisma.teamCycle.findFirstOrThrow({ where: { team: { slug }, status: 'open' } });
  assert.deepEqual([c2.number, c2.memberCount, c2.rewardRate], [2, 6, 0.02], 'the new cycle uses the new rate');
  assert.equal(await prisma.teamReward.count({ where: { kind: 'milestone', team: { slug } } }), 0, '5 active, milestone is at 6');

  await expect(200, null, 'PUT', '/api/teams/notification-settings', a.token, { teams: false });
  assert.deepEqual(await expect(200, null, 'GET', '/api/teams/notification-settings', a.token), { teams: false });
  assert.deepEqual(Object.keys((await expect(200, null, 'GET', '/api/me/notification-settings', a.token)).email), ['investments', 'wallet', 'watchlist', 'companyUpdates'], 'email switches unchanged');
  const aProgress = (await notices(a, 'team_progress')).length;
  const bProgress = (await notices(b, 'team_progress')).length;
  await put([e, 50_000]);
  await runBenefitTick();
  const ms = await prisma.teamReward.findFirstOrThrow({ where: { kind: 'milestone', team: { slug } }, include: { shares: true } });
  assert.deepEqual([ms.milestone, ms.amountCents, ms.shares[0]!.userId], [6, 2_000n, lead.id]);
  await put([lead, 450_000]);
  assert.equal((await notices(a, 'team_progress')).length, aProgress, 'muted: no progress news');
  assert.equal((await notices(b, 'team_progress')).length, bProgress + 1);
  assert.equal((await notices(a, 'team_role_changed')).length, 1, 'important news still comes');

  await prisma.user.update({ where: { id: e.id }, data: { accountStatus: 'frozen' } });
  await runBenefitTick([ms.teamId]);
  await prisma.user.update({ where: { id: e.id }, data: { accountStatus: 'active' } });
  await runBenefitTick([ms.teamId]);
  assert.equal(await prisma.teamReward.count({ where: { kind: 'milestone', team: { slug } } }), 1, 'each milestone once');
  // Switch bondho thakar shomoy paar kora milestone: chalu korle tao pay
  await setRules({ milestonesEnabled: false });
  await setRules({ milestones: { '5': 1_000, '6': 2_000 } });
  await runBenefitTick([ms.teamId]);
  assert.equal(await prisma.teamReward.count({ where: { kind: 'milestone', team: { slug } } }), 1, 'off: nothing new');
  await setRules({ milestonesEnabled: true });
  assert.equal((await prisma.investorTeam.findUniqueOrThrow({ where: { id: ms.teamId } })).activeCheckedAt, null, 'switching on rechecks every team');
  await runBenefitTick([ms.teamId]);
  assert.equal((await prisma.investorTeam.findUniqueOrThrow({ where: { id: ms.teamId } })).activeMembers, 6);
  const five = await prisma.teamReward.findFirstOrThrow({ where: { kind: 'milestone', milestone: 5, team: { slug } }, include: { shares: true } });
  assert.deepEqual([five.amountCents, five.shares[0]!.userId], [1_000n, lead.id], 'reached before the switch, paid after');
  await runBenefitTick([ms.teamId]);
  assert.equal(await prisma.teamReward.count({ where: { kind: 'milestone', team: { slug } } }), 2, 'still once each');
  log('a new rate waits for the next cycle; milestones pay the leader once, also one reached while off; muted members miss only small news');

  console.log('\nApprove and switch off');
  const queue = await expect(200, null, 'GET', '/api/admin/teams/rewards', admin);
  const kinds = queue.data.filter((x: Json) => x.team.slug === slug).map((x: Json) => x.kind).sort();
  assert.deepEqual(kinds, ['cycle', 'milestone', 'milestone']);
  await prisma.platformLedgerEntry.create({ data: { type: 'reserve_top_up', fromAccount: 'outside', toAccount: 'reserve_fund', amountCents: 1_000_000n, reference: `e2e-${tag}` } });
  const before = (await prisma.investorWallet.findUniqueOrThrow({ where: { userId: lead.id } })).availableCents;
  await expect(200, null, 'POST', `/api/admin/teams/rewards/${ms.id}/approve`, admin, { reason: 'Milestone checked.' }, true);
  assert.equal((await prisma.investorWallet.findUniqueOrThrow({ where: { userId: lead.id } })).availableCents - before, 2_000n);
  assert.match((await notices(lead, 'team_reward_paid'))[0]!.body, /\$20\.00/);
  const mine = await expect(200, null, 'GET', '/api/teams/rewards/mine', lead.token);
  assert.ok(mine.data.some((x: Json) => x.kind === 'milestone' && x.milestone === 5 && x.status === 'pending'));
  view = await expect(200, null, 'GET', `/api/teams/${slug}/milestones`, lead.token);
  assert.deepEqual(view.milestones, [{ activeMembers: 5, amountCents: 1_000, reward: 'pending', reached: true }, { activeMembers: 6, amountCents: 2_000, reward: 'approved', reached: true }]);

  await setRules({ milestonesEnabled: false });
  await invite(slug, lead, f);
  assert.deepEqual(await expect(200, null, 'GET', `/api/teams/${slug}/milestones`, lead.token), { enabled: false });
  log('milestone rewards use the reward queue; switching off hides the tab');

  console.log('\nOverview');
  const dash = await expect(200, null, 'GET', '/api/admin/dashboard', admin);
  assert.ok(dash.teams.activeTeams >= 1);
  assert.ok(dash.teams.pendingRewards >= 2);
  assert.ok(dash.teams.rewardsPaidThisMonthCents >= 2_000);
  assert.equal(typeof dash.teams.feesWaivedThisMonthCents, 'number');
  log('the admin overview has a team card');

  console.log('\nAll team rules checks passed.');
  // Porer test-er jonno default-e ferot
  await prisma.appSetting.deleteMany({ where: { key: 'team_rules' } });
  server.close();
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
