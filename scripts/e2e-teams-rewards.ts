/**
 * Investor team reward check (TEAM_FEATURE_PLAN.md, dhap 4). SHUDHU khali local database:
 *
 *   DATABASE_URL=postgresql://postgres@127.0.0.1:5599/teams_test npx tsx scripts/e2e-teams-rewards.ts
 *
 * Cycle puron -> reward (pending) ar protyeker bhag; admin Approve -> wallet, Reject -> karon; reserve kom hole atke.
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
  const { reserveCents } = await import('../src/modules/teams/rewards.js');
  const { staffSession } = await import('./staff-session.js');

  const server = http.createServer(createApp());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const log = (m: string) => console.log(`  ok  ${m}`);
  const tag = randomUUID().slice(0, 6);
  let n = 0;

  async function person(): Promise<Person> {
    n += 1;
    const username = `r${tag}_${n}`;
    const u = await prisma.user.create({
      data: { publicId: String(Math.floor(1e9 + Math.random() * 9e9)), username, passwordHash: 'x', mobile: `+88017${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, role: 'USER', status: 'ACTIVE', kycStatus: 'approved' },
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
  async function join(slug: string, by: Person, who: Person) {
    const q = await expect(201, null, 'POST', `/api/teams/${slug}/invites`, by.token, { username: who.username });
    const id = q.invites.find((i: Json) => i.username === who.username).id;
    await expect(200, null, 'POST', `/api/teams/join-requests/${id}/accept`, who.token);
  }
  const notices = (who: Person, type: string) => prisma.notification.findMany({ where: { userId: who.id, type }, orderBy: { createdAt: 'asc' } });
  const wallet = (who: Person) => prisma.investorWallet.findUniqueOrThrow({ where: { userId: who.id } });

  const company = await prisma.listedCompany.create({ data: { slug: `reward-co-${tag}`, name: 'Reward Test Co', category: 'food_and_drink', countries: ['BD'] } });
  const product = await prisma.listedProduct.create({
    data: {
      slug: `reward-${tag}`, name: 'Reward test', companyId: company.id, category: 'food_and_drink', description: 'test',
      plans: ['low_risk'], investorSharePercent: 100, minInvestmentCents: 100n, maxInvestmentCents: 100_000_000n, publishedAt: new Date(Date.now() - DAY),
      campaigns: { create: { status: 'live', targetCapCents: 1_000_000_000n, startsAt: new Date(Date.now() - DAY), endsAt: new Date(Date.now() + 60 * DAY) } },
    },
    include: { campaigns: true },
  });
  /** 30 diner lock: puro ojon. Cancel shomoy pichhiye job, tai shathe shathe gona */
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
  /** Reserve-ke thik `cents`-e ana (shudhu test): ledger-e OUTSIDE <-> reserve_fund */
  async function setReserve(cents: bigint) {
    const now = await reserveCents();
    if (now === cents) return;
    await prisma.platformLedgerEntry.create({
      data: now < cents
        ? { type: 'reserve_top_up', fromAccount: 'outside', toAccount: 'reserve_fund', amountCents: cents - now, reference: `e2e-${tag}` }
        : { type: 'adjustment', fromAccount: 'reserve_fund', toAccount: 'outside', amountCents: now - cents, reference: `e2e-${tag}` },
    });
  }

  const [lead, a, b, c, d, e] = [await person(), await person(), await person(), await person(), await person(), await person()];
  const slug = `rew-${tag}`;
  const admin = (await staffSession(prisma, { name: 'Reward Admin' })).token;
  await expect(201, null, 'POST', '/api/teams', lead.token, { name: `Reward ${tag}`, slug });
  for (const p of [a, b, c, d]) await join(slug, lead, p);
  const team = await prisma.investorTeam.findUniqueOrThrow({ where: { slug } });

  console.log('\nCycle 1: reward made at once');
  await put([lead, 200_001], [a, 100_000], [b, 100_000], [c, 50_000], [d, 50_000]);
  const r1 = await prisma.teamReward.findFirstOrThrow({ where: { teamId: team.id }, include: { shares: true, cycle: true } });
  assert.deepEqual([r1.status, r1.kind, r1.amountCents, r1.ratePercent, r1.cycle!.number], ['pending', 'cycle', 5_000n, 1, 1], '5 members: 1% of $5,000');
  const share = (r: typeof r1, who: Person) => r.shares.find((s) => s.userId === who.id)?.amountCents;
  assert.deepEqual([lead, a, b, c, d].map((p) => share(r1, p)), [2_004n, 999n, 999n, 499n, 499n], 'by contribution, the rest to the biggest');
  assert.match((await notices(lead, 'team_cycle_completed'))[0]!.body, /Your share is \$20\.04, waiting for approval/);
  assert.equal((await prisma.teamCycle.findFirstOrThrow({ where: { teamId: team.id, status: 'open' } })).number, 2, 'cycle 2 started at once');
  const mine = await expect(200, null, 'GET', '/api/teams/rewards/mine', lead.token);
  assert.deepEqual([mine.pendingCents, mine.paidCents, mine.data[0].status, mine.data[0].amountCents, mine.data[0].cycle], [2_004, 0, 'pending', 2_004, 1]);
  const history = await expect(200, null, 'GET', `/api/teams/${slug}/cycles`, a.token);
  assert.deepEqual(history.cycles[0].reward, { status: 'pending', ratePercent: 1 });
  assert.equal(JSON.stringify(history).includes('Cents'), false, 'no dollars on the team screen');
  log('1% of the target, split by contribution; members are told their share; cycle 2 starts');

  console.log('\nApprove');
  const queue = await expect(200, null, 'GET', '/api/admin/teams/rewards', admin);
  const row = queue.data.find((x: Json) => x.id === r1.id);
  assert.ok(row, 'in the pending queue');
  assert.equal(row.shares.length, 5);
  assert.equal(row.shares[0].investor.username, lead.username, 'biggest first');
  assert.equal(queue.summary.pendingCount >= 1, true);
  assert.ok([401, 403].includes((await call('GET', '/api/admin/teams/rewards', lead.token)).status), 'investors cannot see the queue');
  await expect(403, 'step_up_required', 'POST', `/api/admin/teams/rewards/${r1.id}/approve`, admin, { reason: 'Checked.' });
  await expect(422, null, 'POST', `/api/admin/teams/rewards/${r1.id}/approve`, admin, {}, true);
  await setReserve(4_999n);
  const low = await expect(409, 'reserve_low', 'POST', `/api/admin/teams/rewards/${r1.id}/approve`, admin, { reason: 'Checked.' }, true);
  assert.deepEqual([low.error.reserveCents, low.error.amountCents], [4_999, 5_000]);
  assert.equal((await expect(200, null, 'GET', `/api/admin/teams/rewards/${r1.id}`, admin)).canApprove, false);
  await setReserve(100_000n);
  const before = await Promise.all([lead, a, b, c, d].map(wallet));
  const paid = await expect(200, null, 'POST', `/api/admin/teams/rewards/${r1.id}/approve`, admin, { reason: 'Checked the cycle.' }, true);
  assert.equal(paid.status, 'approved');
  assert.equal(paid.decidedBy.name, 'Reward Admin');
  const after = await Promise.all([lead, a, b, c, d].map(wallet));
  assert.deepEqual(after.map((w, i) => w.availableCents - before[i]!.availableCents), [2_004n, 999n, 999n, 499n, 499n]);
  assert.deepEqual(after.map((w, i) => w.unwithdrawnProfitCents - before[i]!.unwithdrawnProfitCents), [2_004n, 999n, 999n, 499n, 499n], 'counted as profit');
  assert.equal(await reserveCents(), 95_000n, 'from the reserve fund');
  const entries = await prisma.platformLedgerEntry.findMany({ where: { type: 'team_reward', userId: { in: [lead, a, b, c, d].map((p) => p.id) } } });
  assert.deepEqual([entries.length, entries.every((x) => x.fromAccount === 'reserve_fund' && x.toAccount === 'investor_available')], [5, true]);
  const tx = await expect(200, null, 'GET', '/api/wallet/transactions?type=team_reward', lead.token);
  assert.deepEqual([tx.data.length, tx.data[0].type, tx.data[0].amountCents, tx.data[0].status], [1, 'team_reward', 2_004, 'completed']);
  const [paidNote] = await notices(lead, 'team_reward_paid');
  assert.match(paidNote!.body, /\$20\.04 from cycle 1 is in your wallet/);
  assert.equal(paidNote!.linkKind, 'transaction');
  await expect(409, 'already_decided', 'POST', `/api/admin/teams/rewards/${r1.id}/approve`, admin, { reason: 'Again.' }, true);
  assert.ok(await prisma.auditLog.findFirst({ where: { action: 'team.reward.approve', entityId: r1.id, reason: 'Checked the cycle.' } }));
  assert.equal((await expect(200, null, 'GET', '/api/teams/rewards/mine', lead.token)).paidCents, 2_004);
  log('needs a code and a reason; blocked when the reserve is short; each share to its wallet as profit, once');

  console.log('\nCycle 2: joiner shares, leaver does not; reject');
  await join(slug, lead, e);
  await put([d, 50_000]);
  await expect(204, null, 'POST', '/api/teams/leave', d.token);
  await put([lead, 200_000], [a, 50_000], [b, 50_000], [c, 50_000], [e, 150_000]);
  const r2 = await prisma.teamReward.findFirstOrThrow({ where: { teamId: team.id, cycle: { number: 2 } }, include: { shares: true, cycle: true } });
  assert.equal(r2.amountCents, 5_000n, 'cycle 2 started with 5 members: still 1%');
  assert.deepEqual([lead, a, b, c, e].map((p) => share(r2, p)), [2_000n, 500n, 500n, 500n, 1_500n]);
  assert.equal(share(r2, d), undefined, 'the member who left gets nothing');
  await expect(422, null, 'POST', `/api/admin/teams/rewards/${r2.id}/reject`, admin, { reason: '' });
  const wBefore = await wallet(e);
  const rejected = await expect(200, null, 'POST', `/api/admin/teams/rewards/${r2.id}/reject`, admin, { reason: 'The same money was moved around to reach the target.' });
  assert.deepEqual([rejected.status, rejected.rejectReason], ['rejected', 'The same money was moved around to reach the target.']);
  assert.equal((await wallet(e)).availableCents, wBefore.availableCents, 'no money moves');
  assert.match((await notices(e, 'team_reward_rejected'))[0]!.body, /moved around/);
  assert.equal((await prisma.teamCycle.findUniqueOrThrow({ where: { id: r2.cycleId! } })).status, 'completed', 'the cycle stays complete');
  assert.equal((await expect(200, null, 'GET', '/api/teams/rewards/mine', e.token)).data[0].rejectReason, 'The same money was moved around to reach the target.');
  log('a mid-cycle joiner shares by contribution, a leaver does not; reject tells everyone why');

  console.log('\nCycle 3: approve many');
  await put([lead, 100_000], [a, 100_000], [b, 100_000], [c, 100_000], [e, 100_000]);
  const r3 = await prisma.teamReward.findFirstOrThrow({ where: { teamId: team.id, cycle: { number: 3 } }, include: { shares: true } });
  assert.deepEqual(r3.shares.map((s) => s.amountCents), [1_000n, 1_000n, 1_000n, 1_000n, 1_000n]);
  const bulk = await expect(200, null, 'POST', '/api/admin/teams/rewards/approve', admin, { ids: [r3.id, r1.id], reason: 'Weekly check.' }, true);
  assert.deepEqual(bulk.results.map((x: Json) => [x.status, x.error?.code ?? null]), [['approved', null], ['failed', 'already_decided']]);
  assert.equal(bulk.reserveCents, 90_000);
  log('one call approves many; one failing does not stop the rest');

  console.log('\nAdmin views');
  const detail = await expect(200, null, 'GET', `/api/admin/teams/${team.id}`, admin);
  assert.deepEqual(detail.rewards.map((x: Json) => x.status), ['approved', 'rejected', 'approved']);
  const cycles = await expect(200, null, 'GET', `/api/admin/teams/${team.id}/cycles`, admin);
  assert.deepEqual(cycles.data.filter((x: Json) => x.reward).map((x: Json) => [x.number, x.reward.status, x.reward.amountCents]), [[3, 'approved', 5_000], [2, 'rejected', 5_000], [1, 'approved', 5_000]]);
  const done = await expect(200, null, 'GET', '/api/admin/teams/rewards?status=approved', admin);
  assert.ok(done.data.some((x: Json) => x.id === r3.id));
  log('the team page and cycle list show each reward');

  console.log('\nAll team reward checks passed.');
  server.close();
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
