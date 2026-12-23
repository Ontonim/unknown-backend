/**
 * Team commission (TEAM_LEADER_COMMISSION_PLAN.md): leader member-er labh-er 5%, member ektana team-e thakle; reserve theke.
 * Je anlo (default-e bondho) chalu korle-o thik ache kina, ta 5% / 2% diye dekha hoy.
 * SHUDHU khali local database:
 *
 *   DATABASE_URL=postgresql://postgres@127.0.0.1:5599/teams_test npx tsx scripts/e2e-teams-commission.ts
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
  const { figuresOf, loadProduct, payoutTransaction, settleInvestment } = await import('../src/modules/invest/payout.js');
  const { recordCommissions, runCommissionTick } = await import('../src/modules/teams/commission.js');
  const { reserveCents } = await import('../src/modules/teams/rewards.js');
  const { staffSession } = await import('./staff-session.js');

  const server = http.createServer(createApp());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const log = (m: string) => console.log(`  ok  ${m}`);
  const tag = randomUUID().slice(0, 6);
  let n = 0;

  const token = (id: string) => signAccessToken(id, 'USER', undefined as unknown as string);
  async function person(): Promise<Person> {
    n += 1;
    const username = `c${tag}_${n}`;
    const u = await prisma.user.create({
      data: { publicId: String(Math.floor(1e9 + Math.random() * 9e9)), username, passwordHash: 'x', mobile: `+88016${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, role: 'USER', status: 'ACTIVE', kycStatus: 'approved' },
    });
    await prisma.investorWallet.create({ data: { userId: u.id, availableCents: 10_000_000n } });
    return { id: u.id, username, token: token(u.id) };
  }
  async function call(method: string, path: string, tok: string | null, body?: unknown, stepUp = false) {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(tok ? { authorization: `Bearer ${tok}` } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(stepUp ? { 'step-up-token': 'test-step-up' } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : null) as Json };
  }
  async function expect(status: number, code: string | null, method: string, path: string, tok: string | null, body?: unknown, stepUp = false): Promise<Json> {
    const r = await call(method, path, tok, body, stepUp);
    assert.equal(r.status, status, `${method} ${path}: ${r.status} ${JSON.stringify(r.body)}`);
    if (code) assert.equal(String(r.body.error.code).toLowerCase(), code);
    return r.body;
  }
  async function invite(slug: string, by: Person, who: Person) {
    const q = await expect(201, null, 'POST', `/api/teams/${slug}/invites`, by.token, { username: who.username });
    await expect(200, null, 'POST', `/api/teams/join-requests/${q.invites.find((i: Json) => i.username === who.username).id}/accept`, who.token);
  }
  async function ask(slug: string, by: Person, who: Person) {
    await expect(201, null, 'POST', `/api/teams/${slug}/join-requests`, who.token);
    const q = await expect(200, null, 'GET', `/api/teams/${slug}/queue`, by.token);
    await expect(200, null, 'POST', `/api/teams/join-requests/${q.requests.find((r: Json) => r.username === who.username).id}/approve`, by.token);
  }
  const notices = (who: Person, type: string) => prisma.notification.findMany({ where: { userId: who.id, type }, orderBy: { createdAt: 'asc' } });
  const referrer = async (who: Person) => (await prisma.user.findUniqueOrThrow({ where: { id: who.id } })).referredById;
  const available = async (who: Person) => (await prisma.investorWallet.findUniqueOrThrow({ where: { userId: who.id } })).availableCents;

  const company = await prisma.listedCompany.create({ data: { slug: `comm-co-${tag}`, name: 'Commission Co', category: 'food_and_drink', countries: ['BD'] } });
  const product = await prisma.listedProduct.create({
    data: {
      slug: `comm-${tag}`, name: 'Commission test', companyId: company.id, category: 'food_and_drink', description: 'test',
      plans: ['low_risk'], investorSharePercent: 100, minInvestmentCents: 100n, maxInvestmentCents: 100_000_000n, publishedAt: new Date(Date.now() - DAY),
      campaigns: { create: { status: 'live', targetCapCents: 1_000_000_000n, startsAt: new Date(Date.now() - DAY), endsAt: new Date(Date.now() + 60 * DAY) } },
    },
    include: { campaigns: true },
  });
  /** $1,000 invest */
  async function openFor(who: Person) {
    const inv = await prisma.$transaction((tx) =>
      openInvestment(tx, {
        userId: who.id, productId: product.id, campaignId: product.campaigns[0]!.id, plan: 'low_risk', lockDays: 30,
        amountCents: 100_000n, autoRenew: false, acceptedRiskAt: new Date(), startUnitValue: 1, now: new Date(),
      }),
    );
    return inv.id;
  }
  /** Payout: unit value 1 -> end (1.1 = $100 labh) */
  async function pay(id: string, end = 1.1) {
    const row = await prisma.listedInvestment.findUniqueOrThrow({ where: { id } });
    const now = new Date();
    const loaded = await loadProduct(row.productId, now);
    const paid = await prisma.$transaction((tx) => settleInvestment(tx, row.id, { loaded, figures: figuresOf(row, 1, end), periods: [], now }), payoutTransaction);
    assert.ok(paid, 'paid out');
    return row.id;
  }
  /** Invest, tarpor shathe shathe payout */
  const earn = async (who: Person, end = 1.1) => pay(await openFor(who), end);
  const commissionsOf = (investmentId: string) =>
    prisma.teamCommission.findMany({ where: { investmentId } }).then((rows) => rows.map((c) => [c.kind, c.userId, Number(c.amountCents), c.status]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
  const topUp = (cents: bigint) => prisma.platformLedgerEntry.create({ data: { type: 'reserve_top_up', fromAccount: 'outside', toAccount: 'reserve_fund', amountCents: cents, reference: `e2e-${tag}-${Math.random()}` } });

  const admin = (await staffSession(prisma, { name: 'Commission Admin' })).token;
  const rulesUrl = '/api/admin/settings/team-rules';
  const setRules = (body: object) => expect(200, null, 'PUT', rulesUrl, admin, { reason: 'E2E check.', ...body }, true);
  await prisma.appSetting.deleteMany({ where: { key: 'team_rules' } });
  await topUp(100_000_000n);
  await runCommissionTick(new Date()); // ager run-er bachha thakle age shesh
  const [lead, mod, s, w, x, p0] = [await person(), await person(), await person(), await person(), await person(), await person()];
  const slug = `com-${tag}`;

  /* ---------------------------------------------------------------- off */
  console.log('\nOff by default');
  const start = await expect(200, null, 'GET', rulesUrl, admin);
  assert.deepEqual([start.rules.commissionEnabled, start.rules.recruiterPercent, start.rules.leaderPercent], [false, 0, 5]);
  assert.equal(start.rules.recruitCents, undefined, 'the old one-time recruit reward is gone');
  await expect(201, null, 'POST', '/api/teams', lead.token, { name: `Comm ${tag}`, slug });
  await invite(slug, lead, p0);
  assert.equal(await referrer(p0), null, 'joined while off: nobody brought them');
  const offView = await expect(200, null, 'GET', '/api/teams/referrals', lead.token);
  assert.deepEqual([offView.enabled, offView.code, offView.link], [false, null, null]);
  assert.equal((await expect(200, null, 'GET', `/api/teams/${slug}`, lead.token)).features.referrals, false);
  const p0Off = await earn(p0);
  assert.deepEqual(await commissionsOf(p0Off), [], 'off: no commission');
  const bad = await expect(422, 'validation_failed', 'PUT', rulesUrl, admin, { reason: 'x', commissionEnabled: true, recruiterPercent: 0, leaderPercent: 0 }, true);
  assert.ok(bad.error.fields.recruiterPercent);
  await expect(422, null, 'PUT', rulesUrl, admin, { reason: 'x', recruiterPercent: 60 }, true);
  log('off: no link, nobody counted, no commission; percents are checked');

  /* ---------------------------------------------------------- who brought */
  console.log('\nWho brought');
  const saved = await setRules({ commissionEnabled: true, recruiterPercent: 5, leaderPercent: 2 });
  assert.deepEqual([saved.rules.commissionEnabled, saved.rules.recruiterPercent, saved.rules.leaderPercent], [true, 5, 2]);
  await invite(slug, lead, mod);
  await expect(200, null, 'PATCH', `/api/teams/${slug}/members/${mod.username}`, lead.token, { role: 'moderator' });
  await ask(slug, mod, s);
  await invite(slug, lead, x);
  const team = await prisma.investorTeam.findUniqueOrThrow({ where: { slug } });
  await expect(201, null, 'POST', `/api/admin/teams/${team.id}/invites`, admin, { username: w.username, reason: 'Asked by phone.' });
  const adminInvite = await prisma.teamJoinRequest.findFirstOrThrow({ where: { userId: w.id, kind: 'invite' } });
  await expect(200, null, 'POST', `/api/teams/join-requests/${adminInvite.id}/accept`, w.token);
  assert.deepEqual([await referrer(mod), await referrer(s), await referrer(x), await referrer(w)], [lead.id, mod.id, lead.id, null], 'invite or approval by a leader or moderator; admin: nobody');
  assert.equal((await expect(200, null, 'GET', `/api/teams/${slug}`, s.token)).features.referrals, true);

  // Referral link: sign-up-er ?ref=, KYC-r por je anlo-r team-e invite (auto join na)
  const link = await expect(200, null, 'GET', '/api/teams/referrals', mod.token);
  assert.deepEqual([link.enabled, link.code], [true, mod.username]);
  assert.match(link.link, new RegExp(`/register\\?ref=${mod.username}$`));
  const signUp = async (username: string, ref: string) => {
    const r = await call('POST', '/api/auth/register', null, { username, password: 'Strong-pass-123', confirmPassword: 'Strong-pass-123', mobile: `+88017${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, referralCode: ref });
    assert.ok(r.status < 300, `register: ${r.status} ${JSON.stringify(r.body)}`);
    const u = await prisma.user.findUniqueOrThrow({ where: { username } });
    await prisma.user.update({ where: { id: u.id }, data: { status: 'ACTIVE', kycStatus: 'pending' } });
    await prisma.investorWallet.create({ data: { userId: u.id, availableCents: 10_000_000n } });
    return { id: u.id, username, token: token(u.id) } as Person;
  };
  const r = await signUp(`r${tag}`, mod.username.toUpperCase());
  const ghost = await signUp(`g${tag}`, 'nobody-has-this-name');
  assert.deepEqual([await referrer(r), await referrer(ghost)], [mod.id, null], 'a wrong code does not stop the sign-up');
  assert.equal(await prisma.teamJoinRequest.count({ where: { userId: r.id } }), 0, 'no invite before the identity check');
  await prisma.kycCheck.create({ data: { userId: r.id, fullName: 'Referral Person', submittedAt: new Date() } });
  await expect(200, null, 'POST', `/api/admin/kyc/${r.id}/approve`, admin, { reason: 'Documents match.' }, true);
  const rInvite = await prisma.teamJoinRequest.findFirstOrThrow({ where: { userId: r.id, kind: 'invite', status: 'pending' } });
  assert.deepEqual([rInvite.teamId, rInvite.createdById], [team.id, mod.id]);
  assert.match((await notices(r, 'team_invite'))[0]!.title, new RegExp(`@${mod.username} invited you`));
  assert.equal(await prisma.teamMember.count({ where: { userId: r.id } }), 0, 'not joined until they accept');
  await expect(200, null, 'POST', `/api/teams/join-requests/${rInvite.id}/accept`, r.token);
  assert.equal(await referrer(r), mod.id, 'first one wins');
  log('who invited or approved brings them; the referral link counts at sign-up and sends an invite after KYC; first one wins');

  /* --------------------------------------------------------------- payout */
  console.log('\nCommission on profit');
  const sInv = await earn(s); // $100 labh
  assert.deepEqual(await commissionsOf(sInv), [['leader', lead.id, 200, 'due'], ['recruiter', mod.id, 500, 'due']], 'brought by mod: 5% to mod, 2% to the leader');
  const sWallet = await prisma.listedInvestment.findUniqueOrThrow({ where: { id: sInv } });
  assert.equal(await recordCommissions(prisma as Json, { id: sInv, userId: s.id, profitCents: 10_000n, teamId: sWallet.teamId, investedAt: sWallet.createdAt }), 0, 'once for each payout');
  assert.equal(sWallet.profitCents, 10_000n, "the member's own profit is not cut");
  const [leadBefore, modBefore] = [await available(lead), await available(mod)];
  const reserveBefore = await reserveCents();
  const tick = await runCommissionTick(new Date());
  assert.equal(tick.paid, 2);
  assert.deepEqual([(await available(lead)) - leadBefore, (await available(mod)) - modBefore], [200n, 500n]);
  assert.equal(reserveBefore - (await reserveCents()), 700n, 'from the reserve fund');
  const tx = await prisma.walletTransaction.findFirstOrThrow({ where: { userId: mod.id, type: 'team_commission' } });
  assert.equal(tx.amountCents, 500n);
  assert.equal((await prisma.investorWallet.findUniqueOrThrow({ where: { userId: mod.id } })).unwithdrawnProfitCents >= 500n, true, 'counts as profit');
  assert.equal(await prisma.platformLedgerEntry.count({ where: { type: 'team_commission', reference: tx.reference } }), 1);

  assert.deepEqual(await commissionsOf(await earn(w)), [['leader', lead.id, 200, 'due']], 'admin invite: only the leader');
  assert.deepEqual(await commissionsOf(await earn(x)), [['recruiter', lead.id, 500, 'due']], 'the leader brought them: one only, the bigger');
  assert.deepEqual(await commissionsOf(await earn(lead)), [], 'nobody brought the leader; no commission on their own profit');
  assert.deepEqual(await commissionsOf(await earn(p0)), [['leader', lead.id, 200, 'due']], 'joined before: the leader still gets 2%');
  assert.deepEqual(await commissionsOf(await earn(r)), [['leader', lead.id, 200, 'due'], ['recruiter', mod.id, 500, 'due']]);
  assert.deepEqual(await commissionsOf(await earn(s, 0.9)), [], 'no profit, no commission');
  await runCommissionTick(new Date());
  log('5% to whoever brought them, 2% to the leader, from the reserve; one each payout; the profit stays whole');

  /* ---------------------------------------------------------------- moves */
  console.log('\nLifetime');
  await expect(204, null, 'POST', '/api/teams/leave', s.token);
  assert.deepEqual(await commissionsOf(await earn(s)), [['recruiter', mod.id, 500, 'due']], 'left the team: whoever brought them still earns, no leader');
  await expect(204, null, 'POST', '/api/teams/leave', mod.token);
  await expect(201, null, 'POST', '/api/teams', mod.token, { name: `Lions ${tag}`, slug: `lio-${tag}` });
  assert.equal((await notices(s, 'team_referrer_moved')).length, 1, 'the people they brought are told');
  assert.equal((await notices(r, 'team_referrer_moved')).length, 1);
  assert.equal((await notices(x, 'team_referrer_moved')).length, 0);
  assert.deepEqual([await prisma.teamMember.count({ where: { userId: s.id } }), (await prisma.teamMember.findUniqueOrThrow({ where: { userId: r.id } })).teamId], [0, team.id], 'nobody moves by themselves');
  assert.deepEqual(await commissionsOf(await earn(r)), [['leader', lead.id, 200, 'due'], ['recruiter', mod.id, 500, 'due']], 'whoever brought them left: still earns');
  await prisma.user.update({ where: { id: mod.id }, data: { accountStatus: 'frozen' } });
  assert.deepEqual(await commissionsOf(await earn(s)), [], 'a frozen account earns nothing');
  await prisma.user.update({ where: { id: mod.id }, data: { accountStatus: 'active' } });
  await runCommissionTick(new Date());
  log('lifetime: leaving or changing teams keeps it; the people they brought are told, nobody moves; frozen earns nothing');

  /* ------------------------------------------------------------- reserve */
  console.log('\nReserve short');
  await prisma.platformLedgerEntry.create({ data: { type: 'reserve_top_up', fromAccount: 'reserve_fund', toAccount: 'outside', amountCents: await reserveCents(), reference: `e2e-drain-${tag}` } });
  const heldInv = await earn(s);
  const t2 = await runCommissionTick(new Date());
  assert.deepEqual([t2.paid, t2.held], [0, 1]);
  assert.deepEqual(await commissionsOf(heldInv), [['recruiter', mod.id, 500, 'held']]);
  const releaseUrl = '/api/admin/teams/commissions/release';
  await expect(403, 'step_up_required', 'POST', releaseUrl, admin, { all: true, reason: 'x' });
  assert.deepEqual(await expect(200, null, 'POST', releaseUrl, admin, { all: true, reason: 'Reserve checked.' }, true), { paid: 0, paidCents: 0, stillHeld: 1 });
  await topUp(1_000_000n);
  assert.deepEqual(await expect(200, null, 'POST', releaseUrl, admin, { all: true, reason: 'Reserve topped up.' }, true), { paid: 1, paidCents: 500, stillHeld: 0 });
  assert.deepEqual(await commissionsOf(heldInv), [['recruiter', mod.id, 500, 'paid']]);
  assert.ok(await prisma.auditLog.findFirst({ where: { action: 'team.commission.release', reason: 'Reserve topped up.' } }));
  log('a short reserve holds the commission, never the payout; an admin releases it with a code and a reason');

  /* -------------------------------------------------------------- notify */
  console.log('\nOnce a day');
  assert.equal((await notices(mod, 'team_commission')).length, 0, 'not on each payout');
  const t3 = await runCommissionTick(new Date(Date.now() + DAY));
  assert.ok(t3.told >= 2);
  const modNotes = await notices(mod, 'team_commission');
  assert.equal(modNotes.length, 1);
  assert.match(modNotes[0]!.title, /You earned \$25\.00 in team commission/); // 5 bar x $5 (s 3, r 2)
  await runCommissionTick(new Date(Date.now() + DAY));
  assert.equal((await notices(mod, 'team_commission')).length, 1, 'told once');
  log('one notification a day with the total');

  /* --------------------------------------------------------------- views */
  console.log('\nScreens');
  const modView = await expect(200, null, 'GET', '/api/teams/referrals', mod.token);
  assert.equal(modView.brought, 2);
  assert.deepEqual(Object.fromEntries(modView.people.map((p: Json) => [p.username, [p.earnedCents, p.team?.slug ?? null]])), { [s.username]: [1_500, null], [r.username]: [1_000, slug] });
  assert.deepEqual([modView.earnedCents, modView.pendingCents], [2_500, 0]);
  const leadView = await expect(200, null, 'GET', '/api/teams/referrals', lead.token);
  assert.deepEqual([leadView.earnedCents, leadView.leaderEarnedCents], [500, 1_000]); // je anlo: x; leader: s, w, p0, r, r
  const mine = await expect(200, null, 'GET', '/api/teams/commissions/mine?limit=50', lead.token);
  assert.ok(mine.data.filter((c: Json) => c.kind === 'leader').every((c: Json) => c.from === null && c.team), 'leader rows show no member');
  assert.ok(mine.data.some((c: Json) => c.kind === 'recruiter' && c.from === x.username));

  await prisma.kycCheck.upsert({ where: { userId: mod.id }, create: { userId: mod.id, fullName: 'Same Person' }, update: { fullName: 'Same Person' } });
  await prisma.kycCheck.upsert({ where: { userId: s.id }, create: { userId: s.id, fullName: 'same  person' }, update: { fullName: 'same  person' } });
  const list = await expect(200, null, 'GET', `/api/admin/teams/commissions?userId=${mod.id}&limit=100`, admin);
  assert.ok(list.data.filter((c: Json) => c.from.id === s.id).every((c: Json) => c.sameName), 'same KYC name is flagged');
  assert.ok(list.data.filter((c: Json) => c.from.id === r.id).every((c: Json) => !c.sameName));
  assert.ok(list.summary.paidThisMonthCents >= 4_000);
  assert.equal(list.summary.heldCount, 0);
  assert.ok(list.summary.topThisMonth.length >= 2);
  const dash = await expect(200, null, 'GET', '/api/admin/dashboard', admin);
  assert.ok(dash.teams.commissions.paidThisMonthCents >= 4_000);
  log('the referral tab, my commissions, the admin list with same-name flags, and the overview card');

  /* ------------------------------------------------- stays in the team */
  console.log('\nLeader 5%, only while the member stays');
  await setRules({ recruiterPercent: 0, leaderPercent: 5 });
  const [u1, u2, u3, u4, u5] = [await person(), await person(), await person(), await person(), await person()];
  const other = `lio-${tag}`;
  const leave = (who: Person) => expect(204, null, 'POST', '/api/teams/leave', who.token);
  const before = await openFor(u1);
  for (const u of [u1, u2, u3, u4, u5]) await invite(slug, lead, u);
  assert.deepEqual(await commissionsOf(await pay(before)), [], 'invested before joining: nobody');
  assert.deepEqual(await commissionsOf(await earn(u1)), [['leader', lead.id, 500, 'due']], 'stayed: the leader gets 5%, also for someone they brought');
  assert.deepEqual(await commissionsOf(await earn(u1, 0.9)), [], 'a loss: nobody');

  const left = await openFor(u2);
  await leave(u2);
  assert.deepEqual(await commissionsOf(await pay(left)), [], 'left before the payout: nobody');

  const back = await openFor(u3);
  await leave(u3);
  await invite(slug, lead, u3);
  assert.deepEqual(await commissionsOf(await pay(back)), [], 'left and came back: still nobody');
  assert.deepEqual(await commissionsOf(await earn(u3)), [['leader', lead.id, 500, 'due']], 'a new investment after coming back counts');

  const moved = await openFor(u4);
  await leave(u4);
  await invite(other, mod, u4);
  assert.deepEqual(await commissionsOf(await pay(moved)), [], 'moved: neither leader earns on the old one');
  assert.deepEqual(await commissionsOf(await earn(u4)), [['leader', mod.id, 500, 'due']], 'a new investment is for the new leader');

  const handed = await openFor(u5);
  await leave(lead);
  const next = await prisma.teamMember.findFirstOrThrow({ where: { teamId: team.id, role: 'leader' } });
  assert.notEqual(next.userId, lead.id);
  assert.deepEqual(await commissionsOf(await pay(handed)), [['leader', next.userId, 500, 'due']], 'the member stayed, the leader changed: the leader at payout');
  log('5% of profit to the leader; leaving ends it for that investment for good; a new investment counts for the new team');

  /* ------------------------------------------------------------ off again */
  await setRules({ commissionEnabled: false });
  assert.deepEqual(await commissionsOf(await earn(r)), [], 'off again: no commission');
  assert.equal((await expect(200, null, 'GET', '/api/teams/referrals', mod.token)).link, null);
  log('switching off stops new commissions');

  console.log('\nAll team commission checks passed.');
  await prisma.appSetting.deleteMany({ where: { key: 'team_rules' } });
  server.close();
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
