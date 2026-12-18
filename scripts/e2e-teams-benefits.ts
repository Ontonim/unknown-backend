/**
 * Investor team shubidha check (TEAM_FEATURE_PLAN.md, dhap 3). SHUDHU khali local database:
 *
 *   DATABASE_URL=postgresql://postgres@127.0.0.1:5599/teams_test npx tsx scripts/e2e-teams-benefits.ts
 *
 * 5+ active member: schedule kora round-e 4 ghonta age invest ar notification. 10+: withdraw fee maaf.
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
// Withdraw quote-er jonno test provider
process.env.CRYPTO_PROVIDER = 'test';
if (!process.env.CRYPTO_WEBHOOK_SECRET || process.env.CRYPTO_WEBHOOK_SECRET.length < 32) process.env.CRYPTO_WEBHOOK_SECRET = 'e2e-team-benefits-webhook-secret-0123456789';

type Json = any;
type Person = { id: string; username: string; token: string };
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

async function main() {
  const { prisma } = await import('../src/lib/prisma.js');
  const { createApp } = await import('../src/app.js');
  const { signAccessToken } = await import('../src/lib/tokens.js');
  const { openInvestment, invest } = await import('../src/modules/invest/service.js');
  const { runTeamTick } = await import('../src/modules/teams/cycles.js');
  const { runBenefitTick } = await import('../src/modules/teams/benefits.js');
  const { finishWithdrawal } = await import('../src/modules/investor-wallet/withdrawals.js');
  const { staffSession } = await import('./staff-session.js');

  const server = http.createServer(createApp());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const log = (m: string) => console.log(`  ok  ${m}`);
  const tag = randomUUID().slice(0, 6);
  let n = 0;

  async function person(): Promise<Person> {
    n += 1;
    const username = `b${tag}_${n}`;
    const u = await prisma.user.create({
      data: { publicId: String(Math.floor(1e9 + Math.random() * 9e9)), username, passwordHash: 'x', mobile: `+88016${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, role: 'USER', status: 'ACTIVE', kycStatus: 'approved' },
    });
    await prisma.investorWallet.create({ data: { userId: u.id, availableCents: 10_000_000n } });
    return { id: u.id, username, token: signAccessToken(u.id, 'USER', undefined as unknown as string) };
  }
  async function call(method: string, path: string, token: string | null, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : null) as Json };
  }
  async function expect(status: number, code: string | null, method: string, path: string, token: string | null, body?: unknown, headers?: Record<string, string>): Promise<Json> {
    const r = await call(method, path, token, body, headers);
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

  /* ------------------------------ products ------------------------------ */

  const company = await prisma.listedCompany.create({ data: { slug: `benefit-co-${tag}`, name: 'Benefit Test Co', category: 'food_and_drink', countries: ['BD'] } });
  const product = (slug: string, campaign: { status: 'live' | 'scheduled'; startsAt: Date }) =>
    prisma.listedProduct.create({
      data: {
        slug, name: `Benefit ${slug}`, companyId: company.id, category: 'food_and_drink', description: 'test', plans: ['low_risk'],
        investorSharePercent: 100, minInvestmentCents: 100n, maxInvestmentCents: 100_000_000n, fixedReturnPercent: 5, publishedAt: new Date(Date.now() - DAY),
        campaigns: { create: { targetCapCents: 1_000_000_000n, endsAt: new Date(Date.now() + 10 * DAY), payoutAt: new Date(Date.now() + 20 * DAY), ...campaign } },
      },
      include: { campaigns: true },
    });
  const busy = await product(`busy-${tag}`, { status: 'live', startsAt: new Date(Date.now() - DAY) });
  const soon = await product(`soon-${tag}`, { status: 'scheduled', startsAt: new Date(Date.now() + 3 * HOUR) });
  const soonCampaign = soon.campaigns[0]!;

  /** Gato 30 dine invest (active howar jonno), cancel shomoy par kore job */
  async function spend(who: Person, cents: number, daysAgo = 0) {
    const now = new Date(Date.now() - daysAgo * DAY);
    const inv = await prisma.$transaction((tx) =>
      openInvestment(tx, {
        userId: who.id, productId: busy.id, campaignId: busy.campaigns[0]!.id, plan: 'low_risk', lockDays: 7,
        amountCents: BigInt(cents), autoRenew: false, acceptedRiskAt: now, startUnitValue: 1, now,
      }),
    );
    await prisma.listedInvestment.update({ where: { id: inv.id }, data: { cancellableUntil: new Date(Date.now() - 60_000) } });
    return inv;
  }
  const early = (who: Person) =>
    prisma.$transaction((tx) => invest(tx, who.id, { productSlug: soon.slug, plan: 'low_risk', amountCents: 10_000, autoRenew: false }, {} as Json, new Date()));
  const refused = async (p: Promise<unknown>, code: string) => {
    await assert.rejects(p, (e: Json) => e.code === code || e.error?.code === code || String(e.message).includes(code));
  };

  const people = [] as Person[];
  for (let i = 0; i < 12; i++) people.push(await person());
  const [lead, a, b, c, d, low, old, g, h, i2, j, k] = people as [Person, ...Person[]] as Person[];
  const outsider = await person();
  const slug = `ben-${tag}`;
  const team = async () => prisma.investorTeam.findUniqueOrThrow({ where: { slug } });

  console.log('\nActive members');
  await expect(201, null, 'POST', '/api/teams', lead!.token, { name: `Benefit ${tag}`, slug });
  for (const p of [a, b, c, d, low, old]) await join(slug, lead!, p!);
  for (const p of [lead, a, b, c, d]) await spend(p!, 5_000);
  await spend(low!, 4_999); // $49.99: not active
  await spend(old!, 50_000, 31); // over 30 days ago: not active
  await runTeamTick();
  let t = await team();
  assert.equal(t.activeMembers, 5);
  assert.equal(t.benefitLevel, 1);
  assert.equal((await notices(a!, 'team_benefit_unlocked')).length, 1);
  assert.match((await notices(a!, 'team_benefit_unlocked'))[0]!.title, /early access/);
  const mine = await expect(200, null, 'GET', '/api/teams/benefits', a!.token);
  assert.deepEqual([mine.inTeam, mine.activeMembers, mine.earlyAccess, mine.feeWaiver, mine.earlyAccessHours], [true, 5, true, false, 4]);
  assert.equal((await expect(200, null, 'GET', '/api/teams/benefits', outsider.token)).inTeam, false);
  assert.equal((await expect(200, null, 'GET', `/api/teams/${slug}`, outsider.token)).benefits.activeMembers, 5);
  log('$50 in the last 30 days makes a member active; 5 active unlock early access');

  console.log('\nEarly access');
  await runBenefitTick();
  await runBenefitTick();
  const earlyNotices = async (who: Person) => (await notices(who, 'team_early_access')).filter((x) => x.linkId === soon.slug);
  assert.equal((await earlyNotices(c!)).length, 1, 'once per round');
  assert.equal((await earlyNotices(outsider)).length, 0);
  const got = await early(a!);
  assert.equal(got.campaignId, soonCampaign.id);
  await refused(early(outsider), 'campaign_closed');
  await prisma.campaign.update({ where: { id: soonCampaign.id }, data: { startsAt: new Date(Date.now() + 5 * HOUR) } });
  await refused(early(b!), 'campaign_closed');
  log('the team hears at once and invests 4 hours before the public; others and earlier times are refused');

  console.log('\nFee waiver');
  for (const p of [g, h, i2, j, k]) {
    await join(slug, lead!, p!);
    await spend(p!, 5_000);
  }
  await runTeamTick();
  t = await team();
  assert.equal(t.activeMembers, 10);
  assert.equal(t.benefitLevel, 2);
  assert.match((await notices(a!, 'team_benefit_unlocked')).at(-1)!.title, /withdrawal fees waived/);

  await prisma.networkSetting.update({ where: { asset_network: { asset: 'USDT', network: 'TRC20' } }, data: { withdrawalsOpen: true, networkFeeCents: 100n, minWithdrawalCents: 2_000n } });
  const address = async (who: Person) =>
    prisma.withdrawalAddress.create({ data: { userId: who.id, label: 'e2e', asset: 'USDT', network: 'TRC20', address: `T${randomUUID().replace(/-/g, '').slice(0, 33)}`, confirmedAt: new Date(), readyAt: new Date(Date.now() - 1000) } });
  for (const p of [lead!, outsider]) await prisma.investorWallet.update({ where: { userId: p.id }, data: { unwithdrawnProfitCents: 10_000n } });
  const [leadAddress, outsiderAddress] = [await address(lead!), await address(outsider)];
  const quote = await expect(200, null, 'GET', `/api/wallet/withdrawals/quote?amountCents=20000&addressId=${leadAddress.id}`, lead!.token);
  const fee = (await expect(200, null, 'GET', `/api/wallet/withdrawals/quote?amountCents=20000&addressId=${outsiderAddress.id}`, outsider.token)).feeCents as number;
  assert.ok(fee > 0, 'outside a team the fee is charged');
  assert.deepEqual([quote.feeCents, quote.feeWaivedCents, quote.feeWaiver, quote.networkFeeCents], [0, fee, 'team', 100]);
  assert.equal(quote.receiveCents, 20_000 - 100, 'only the network fee is taken');

  const made = await expect(201, null, 'POST', '/api/wallet/withdrawals', lead!.token, { amountCents: 20_000, addressId: leadAddress.id, quoteId: quote.quoteId }, { 'idempotency-key': randomUUID() });
  const w = await prisma.cryptoWithdrawal.findUniqueOrThrow({ where: { id: made.id } });
  assert.equal(w.feeWaivedCents, BigInt(fee));
  await prisma.$transaction((tx) => finishWithdrawal(tx, w, ['awaiting_code'], 'completed'));
  const memo = await prisma.platformLedgerEntry.findFirstOrThrow({ where: { reference: w.reference, type: 'withdrawal_fee_waived' } });
  assert.deepEqual([memo.amountCents, memo.memoCents], [0n, BigInt(fee)]);
  log('10 active waive the fee on withdrawn profit; the network fee stays; the ledger keeps a memo');

  console.log('\nLosing benefits');
  await prisma.user.update({ where: { id: k!.id }, data: { accountStatus: 'frozen' } });
  await runBenefitTick([t.id]);
  t = await team();
  assert.deepEqual([t.activeMembers, t.benefitLevel], [9, 1]);
  assert.match((await notices(a!, 'team_benefit_lost')).at(-1)!.title, /fee waiver paused/);
  const again = await expect(200, null, 'GET', `/api/wallet/withdrawals/quote?amountCents=5000&addressId=${leadAddress.id}`, lead!.token);
  assert.equal(again.feeWaivedCents, 0);
  for (const p of [g, h, i2, j, d]) await expect(204, null, 'POST', '/api/teams/leave', p!.token);
  t = await team();
  assert.deepEqual([t.activeMembers, t.benefitLevel], [4, 0], 'leaving counts at once');
  assert.match((await notices(a!, 'team_benefit_lost')).at(-1)!.title, /team benefits paused/);
  await prisma.campaign.update({ where: { id: soonCampaign.id }, data: { startsAt: new Date(Date.now() + 2 * HOUR) } });
  await refused(early(a!), 'campaign_closed');
  log('a frozen account stops counting; under 10 the fee returns, under 5 early access ends');

  console.log('\nAdmin');
  const admin = (await staffSession(prisma, { name: 'Benefit Admin' })).token;
  const detail = await expect(200, null, 'GET', `/api/admin/teams/${t.id}`, admin);
  assert.equal(detail.benefits.activeMembers, 4);
  assert.equal(detail.activeMembers, 4);
  const summary = await expect(200, null, 'GET', '/api/admin/teams/summary', admin);
  assert.ok(summary.feesWaivedThisMonthCents >= fee);
  log('admin sees active members and the fees waived this month');

  console.log('\nAll team benefit checks passed.');
  server.close();
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
