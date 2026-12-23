/**
 * Investor team cycle check (TEAM_FEATURE_PLAN.md, dhap 2). SHUDHU khali local database:
 *
 *   DATABASE_URL=postgresql://postgres@127.0.0.1:5599/teams_test npx tsx scripts/e2e-teams-cycle.ts
 *
 * Investment shorashori openInvestment diye (product setup chhara), tarpor cancel shomoy pichhiye job chalano.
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
  const { openInvestment, cancelInvestment } = await import('../src/modules/invest/service.js');
  const { runTeamTick } = await import('../src/modules/teams/cycles.js');
  const { staffSession } = await import('./staff-session.js');

  const server = http.createServer(createApp());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const log = (m: string) => console.log(`  ok  ${m}`);
  const tag = randomUUID().slice(0, 6);
  let n = 0;

  async function person(): Promise<Person> {
    n += 1;
    const username = `c${tag}_${n}`;
    const u = await prisma.user.create({
      data: { publicId: String(Math.floor(1e9 + Math.random() * 9e9)), username, passwordHash: 'x', mobile: `+88019${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, role: 'USER', status: 'ACTIVE', kycStatus: 'approved' },
    });
    await prisma.investorWallet.create({ data: { userId: u.id, availableCents: 10_000_000n } });
    return { id: u.id, username, token: signAccessToken(u.id, 'USER', undefined as unknown as string) };
  }
  async function call(method: string, path: string, token: string | null, body?: unknown) {
    const res = await fetch(base + path, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : null) as Json };
  }
  async function expect(status: number, code: string | null, method: string, path: string, token: string | null, body?: unknown): Promise<Json> {
    const r = await call(method, path, token, body);
    assert.equal(r.status, status, `${method} ${path}: ${r.status} ${JSON.stringify(r.body)}`);
    if (code) assert.equal(String(r.body.error.code).toLowerCase(), code);
    return r.body;
  }
  async function join(slug: string, by: Person, who: Person) {
    const q = await expect(201, null, 'POST', `/api/teams/${slug}/invites`, by.token, { username: who.username });
    const id = q.invites.find((i: Json) => i.username === who.username).id;
    await expect(200, null, 'POST', `/api/teams/join-requests/${id}/accept`, who.token);
  }
  const notices = (who: Person, type: string) => prisma.notification.findMany({ where: { userId: who.id, type } });

  /* ------------------------------ product, invest ------------------------------ */

  const company = await prisma.listedCompany.create({ data: { slug: `cycle-co-${tag}`, name: 'Cycle Test Co', category: 'food_and_drink', countries: ['BD'] } });
  const product = await prisma.listedProduct.create({
    data: {
      slug: `cycle-${tag}`, name: 'Cycle test', companyId: company.id, category: 'food_and_drink', description: 'test',
      plans: ['high_risk', 'low_risk'], investorSharePercent: 100, minInvestmentCents: 100n, maxInvestmentCents: 100_000_000n,
      publishedAt: new Date(Date.now() - DAY),
      campaigns: { create: { status: 'live', targetCapCents: 1_000_000_000n, startsAt: new Date(Date.now() - DAY), endsAt: new Date(Date.now() + 60 * DAY) } },
    },
    include: { campaigns: true },
  });
  const campaignId = product.campaigns[0]!.id;

  /** lockDays diye (classic: maturesAt = ekhon + lockDays) */
  const invest = (who: Person, cents: number, lockDays: number) =>
    prisma.$transaction((tx) =>
      openInvestment(tx, {
        userId: who.id, productId: product.id, campaignId, plan: lockDays >= 7 ? 'low_risk' : 'high_risk', lockDays,
        amountCents: BigInt(cents), autoRenew: false, acceptedRiskAt: new Date(), startUnitValue: 1, now: new Date(),
      }),
    );
  /** Cancel shomoy pichhiye job: ekhon gona hobe */
  async function count(...ids: string[]) {
    await prisma.listedInvestment.updateMany({ where: { id: { in: ids } }, data: { cancellableUntil: new Date(Date.now() - 60_000) } });
    return runTeamTick();
  }

  const [lead, a, b, c, d, e, outsider] = [await person(), await person(), await person(), await person(), await person(), await person(), await person()];
  const slug = `cyc-${tag}`;
  const cycleOf = (who: Person) => expect(200, null, 'GET', `/api/teams/${slug}/cycle`, who.token);
  const open = () => prisma.teamCycle.findFirst({ where: { team: { slug }, status: 'open' } });

  console.log('\nStart');
  await expect(201, null, 'POST', '/api/teams', lead.token, { name: `Cycle ${tag}`, slug });
  for (const p of [a, b, c]) await join(slug, lead, p);
  let view = await cycleOf(lead);
  assert.equal(view.cycle, null);
  assert.equal(view.membersNeeded, 1);
  const early = await invest(lead, 100_000, 30);
  assert.ok(early.teamId, 'team stamp even before a cycle');
  await count(early.id);
  assert.equal((await prisma.listedInvestment.findUniqueOrThrow({ where: { id: early.id } })).teamCycleId, null, 'no cycle yet, so not counted');
  log('under 5 members there is no cycle, and investments are not counted');

  await join(slug, lead, d);
  const c1 = (await open())!;
  assert.equal(c1.number, 1);
  assert.equal(c1.memberCount, 5);
  assert.equal(c1.targetCents, 500_000n);
  assert.equal(c1.minimumCents, 50_000n);
  assert.equal(await prisma.teamCycleMember.count({ where: { cycleId: c1.id, required: true } }), 5);
  view = await cycleOf(lead);
  assert.equal(view.cycle.number, 1);
  assert.equal(view.cycle.status, 'running');
  assert.equal(view.cycle.minimumPercent, 10);
  assert.equal(view.cycle.behindCount, 5);
  log('the 5th member starts cycle 1: target $5,000, minimum $500 (10%) each');

  console.log('\nCounting');
  const outside = await invest(outsider, 100_000, 30);
  assert.equal(outside.teamId, null, 'not in a team: no stamp');
  const short = await invest(lead, 100_000, 1);
  assert.equal(short.teamCreditCents, 7_142n, '24 hours of $1,000 counts as $71.42');
  await runTeamTick();
  assert.equal((await open())!.totalCents, 0n, 'not counted inside the cancel window');
  await count(short.id);
  assert.equal((await open())!.totalCents, 7_142n);
  await count(short.id);
  assert.equal((await open())!.totalCents, 7_142n, 'counted once only');
  const preview = await expect(200, null, 'GET', '/api/teams/credit-preview?amountCents=100000&lockHours=168', a.token);
  assert.equal(preview.creditCents, 50_000);
  assert.equal(preview.weightPercent, 50);
  assert.equal(preview.inTeam, true);
  log('lock-weighted credit, counted once after the cancel window, preview for the invest screen');

  const mine = await invest(a, 50_000, 30);
  const bFirst = await invest(b, 50_000, 30);
  const cInv = await invest(c, 50_000, 30);
  await count(mine.id, bFirst.id, cInv.id);
  assert.equal((await notices(c, 'team_progress')).length, 0, '30%: no alert yet');
  const big = await invest(lead, 250_000, 30);
  await count(big.id);
  assert.equal((await notices(c, 'team_progress')).length, 1, '80% alert to everyone');
  const more = await invest(lead, 150_000, 30);
  await count(more.id);
  let cycle = (await open())!;
  assert.equal(cycle.id, c1.id);
  assert.equal(cycle.totalCents, 557_142n);
  assert.equal((await notices(c, 'team_progress')).length, 1, '80% alert only once');
  assert.equal((await notices(d, 'team_behind_alert')).length, 1, 'the member behind is told');
  assert.equal((await notices(lead, 'team_behind_alert')).length, 1, 'the leader is told');
  assert.equal((await notices(a, 'team_behind_alert')).length, 0, 'other members are not');
  log('80% alert once; target reached but d is behind, so the cycle waits');

  console.log('\nScreens');
  view = await cycleOf(lead);
  assert.equal(view.cycle.blocked, true);
  assert.equal(view.cycle.behindCount, 1);
  const row = (u: Person) => view.members.find((m: Json) => m.username === u.username);
  assert.equal(row(d).status, 'behind');
  assert.equal(row(d).needPercent, 10);
  assert.equal(row(d).canRemind, true);
  assert.equal(row(a).status, 'met');
  assert.equal(row(a).percent, 10);
  assert.equal(JSON.stringify(view).includes('Cents'), false, 'no dollars on the investor screen');
  const plain = await cycleOf(a);
  assert.equal(plain.members, null, 'a member sees only their own %');
  assert.equal(plain.cycle.me.percent, 10);
  await expect(403, null, 'GET', `/api/teams/${slug}/cycle`, outsider.token);
  log('leader sees each member %, a member sees only their own, no dollars anywhere');

  console.log('\nRemind');
  await expect(403, null, 'POST', `/api/teams/${slug}/members/${d.username}/remind`, a.token);
  await expect(409, 'minimum_met', 'POST', `/api/teams/${slug}/members/${a.username}/remind`, lead.token);
  view = await expect(200, null, 'POST', `/api/teams/${slug}/members/${d.username}/remind`, lead.token);
  assert.equal(row(d).canRemind, false);
  assert.ok(row(d).remindAgainAt);
  const [reminder] = await notices(d, 'team_reminder');
  assert.match(reminder!.body, /You need 10% more/);
  await expect(409, 'reminded_recently', 'POST', `/api/teams/${slug}/members/${d.username}/remind`, lead.token);
  log('leader or moderator only, behind members only, once a day');

  console.log('\nJoin, cancel, leave');
  await join(slug, lead, e);
  const eSeat = await prisma.teamCycleMember.findUniqueOrThrow({ where: { cycleId_userId: { cycleId: c1.id, userId: e.id } } });
  assert.equal(eSeat.required, false, 'joined mid-cycle: no minimum');
  await prisma.$transaction((tx) => cancelInvestment(tx, bFirst.id, { adminId: 'e2e' }, new Date()));
  cycle = (await open())!;
  assert.equal(cycle.totalCents, 507_142n, 'an admin cancel takes the credit back');
  assert.equal((await cycleOf(lead)).cycle.behindCount, 2);
  const bAgain = await invest(b, 50_000, 30);
  await count(bAgain.id);
  assert.equal((await cycleOf(lead)).cycle.behindCount, 1);
  log('mid-cycle joiner has no minimum; a cancelled investment is taken back');

  console.log('\nComplete');
  await expect(200, null, 'DELETE', `/api/teams/${slug}/members/${d.username}`, lead.token);
  const done = await prisma.teamCycle.findUniqueOrThrow({ where: { id: c1.id } });
  assert.equal(done.status, 'completed', 'removing the last member behind completes the cycle');
  const team = await prisma.investorTeam.findUniqueOrThrow({ where: { slug } });
  assert.equal(team.cyclesCompleted, 1);
  assert.equal((await notices(a, 'team_cycle_completed')).length, 1);
  assert.equal((await notices(d, 'team_cycle_completed')).length, 0, 'the removed member is not told');
  const c2 = (await open())!;
  assert.equal(c2.number, 2);
  assert.equal(c2.memberCount, 5);
  assert.equal(await prisma.teamCycleMember.count({ where: { cycleId: c2.id, required: true } }), 5, 'e is a full cycle member from cycle 2');
  const history = await expect(200, null, 'GET', `/api/teams/${slug}/cycles`, a.token);
  assert.equal(history.cycles.length, 1);
  assert.equal(history.cycles[0].myPercent, 10);
  log('cycle 1 completes, cycle 2 starts at once with everyone required');

  const aLater = await invest(a, 100_000, 30);
  await count(aLater.id);
  assert.equal((await open())!.totalCents, 100_000n);
  await expect(204, null, 'POST', '/api/teams/leave', a.token);
  assert.equal((await open())!.totalCents, 0n, 'leaving takes the contribution out');
  assert.equal((await cycleOf(lead)).cycle.status, 'paused', '4 members: the cycle pauses');
  const late = await invest(b, 100_000, 30);
  await expect(204, null, 'POST', '/api/teams/leave', b.token);
  await count(late.id);
  assert.equal((await prisma.listedInvestment.findUniqueOrThrow({ where: { id: late.id } })).teamCycleId, null, 'left before counting: not counted');
  log('a leaver loses their contribution; under 5 the cycle pauses');

  console.log('\nLeaderboard');
  const board = await expect(200, null, 'GET', '/api/teams/leaderboard', outsider.token);
  const ours = board.teams.find((t: Json) => t.slug === slug);
  assert.ok(ours, 'on the board');
  assert.equal(ours.cyclesCompleted, 1);
  assert.equal(board.myTeam, null);
  const me = (await expect(200, null, 'GET', '/api/teams/leaderboard', lead.token)).myTeam;
  assert.equal(me.rank, ours.rank);
  assert.equal(me.mine, true);
  assert.equal((await expect(200, null, 'GET', `/api/teams/${slug}`, lead.token)).rank, ours.rank);
  await expect(200, null, 'PATCH', `/api/teams/${slug}`, lead.token, { hideOnBoard: true });
  const hidden = (await expect(200, null, 'GET', '/api/teams/leaderboard', outsider.token)).teams.find((t: Json) => t.rank === ours.rank);
  assert.equal(hidden.name, 'Hidden team');
  assert.equal(hidden.slug, null);
  assert.equal((await expect(200, null, 'GET', '/api/teams/leaderboard', lead.token)).myTeam.name, `Cycle ${tag}`, 'the team still sees its own name');
  const me2 = await expect(200, null, 'GET', '/api/teams/me', lead.token);
  assert.equal(me2.team.cyclesCompleted, 1);
  assert.equal(me2.team.cycle.number, 2);
  log('ranked by completed cycles; a hidden team shows as "Hidden team" to others');

  console.log('\nAdmin');
  const admin = (await staffSession(prisma, { name: 'Cycle Admin' })).token;
  const detail = await expect(200, null, 'GET', `/api/admin/teams/${team.id}`, admin);
  assert.equal(detail.cyclesCompleted, 1);
  assert.equal(detail.cycle.number, 2);
  assert.equal(detail.cycle.targetCents, 500_000);
  const cycles = await expect(200, null, 'GET', `/api/admin/teams/${team.id}/cycles`, admin);
  assert.deepEqual(cycles.data.map((x: Json) => x.status), ['open', 'completed']);
  assert.equal(cycles.data[1].totalCents, 557_142);
  log('admin sees the cycles with dollar amounts');

  console.log('\nClose');
  await expect(204, null, 'POST', `/api/teams/${slug}/close`, lead.token);
  assert.equal((await prisma.teamCycle.findUniqueOrThrow({ where: { id: c2.id } })).status, 'closed');
  log('closing the team closes its running cycle');

  console.log('\nAll team cycle checks passed.');
  server.close();
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
