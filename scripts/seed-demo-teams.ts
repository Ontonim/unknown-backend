/**
 * DEMO investor team (TEAM_FEATURE_PLAN.md, dhap 7): frontend developer jate team screen gulo asol data-y dekhe.
 *
 *   npm run seed:teams                      # shudhu localhost database
 *   npm run seed:teams -- --allow-remote    # jene-shune remote (demo/test) database-e
 *
 * 6 jon investor (KYC approved, $5,000 demo deposit) ar team "Demo Tigers" banay. Team API diye: invite, accept,
 * moderator. Live round thakle invest kore cycle 1 cholte thake (ekjon pichhiye, ekjon majhe join kora; lock choto hole % kom).
 * Password ekbar-i print hoy. `demo-tigers` agei thakle kichui kore na. Nokol taka: asol user-er database-e chalaio na.
 */
import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomBytes, randomInt } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const dbUrl = process.env.DATABASE_URL ?? '';
const local = /@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl);
if (!dbUrl || (!local && !process.argv.includes('--allow-remote'))) {
  console.error('DATABASE_URL localhost na. Jene-shune remote (demo/test) database-e chalate: --allow-remote');
  process.exit(1);
}
if (process.env.NODE_ENV === 'production') {
  console.error('NODE_ENV production: demo team banano hoy na.');
  process.exit(1);
}
process.env.SCHEDULER_ENABLED = 'false';

type Json = any;
const SLUG = 'demo-tigers';
const PEOPLE = [
  { username: 'demo_team_lead', fullName: 'Rahim Uddin', dollars: 1_500 },
  { username: 'demo_team_mod', fullName: 'Karima Begum', dollars: 800 },
  { username: 'demo_team_ali', fullName: 'Ali Hasan', dollars: 700 },
  { username: 'demo_team_nila', fullName: 'Nila Akter', dollars: 600 },
  { username: 'demo_team_sakib', fullName: 'Sakib Khan', dollars: 200 }, // minimum $500-er niche: "pichhiye"
  { username: 'demo_team_tania', fullName: 'Tania Islam', dollars: 300 }, // cycle shuru-r por join
];

async function main() {
  const { prisma } = await import('../src/lib/prisma.js');
  const { createApp } = await import('../src/app.js');
  const { signAccessToken } = await import('../src/lib/tokens.js');
  const { hashPassword } = await import('../src/lib/password.js');
  const { invest } = await import('../src/modules/invest/service.js');
  const { runTeamTick } = await import('../src/modules/teams/cycles.js');
  const { AVAILABLE, OUTSIDE, post } = await import('../src/modules/invest/ledger.js');
  const { adjustWallet, newReference } = await import('../src/modules/investor-wallet/core.js');

  if (await prisma.investorTeam.findUnique({ where: { slug: SLUG } })) {
    console.log(`"${SLUG}" agei ache: kichu kora holo na.`);
    await prisma.$disconnect();
    return;
  }
  const server = http.createServer(createApp());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = async (method: string, path: string, token: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    assert.ok(res.ok, `${method} ${path}: ${res.status} ${text}`);
    return (text ? JSON.parse(text) : null) as Json;
  };

  /* ------------------------------- investors ------------------------------- */
  const logins: { username: string; password: string }[] = [];
  const people: { id: string; username: string; token: string; dollars: number }[] = [];
  for (const p of PEOPLE) {
    let u = await prisma.user.findUnique({ where: { username: p.username } });
    if (!u) {
      const password = `${randomBytes(7).toString('base64url')}${randomInt(10, 99)}`;
      u = await prisma.user.create({
        data: {
          publicId: String(randomInt(1_000_000_000, 10_000_000_000)), username: p.username, passwordHash: await hashPassword(password),
          mobile: `+88018${String(randomInt(10_000_000, 99_999_999))}`, mobileVerifiedAt: new Date(), role: 'USER', status: 'ACTIVE', kycStatus: 'approved',
          kycCheck: { create: { fullName: p.fullName } },
        },
      });
      logins.push({ username: p.username, password });
      // $5,000 demo deposit, ledger-er sathe (ledger check mile)
      await prisma.$transaction(async (tx) => {
        const reference = newReference('DEP');
        await adjustWallet(tx, u!.id, { availableCents: 500_000n });
        await tx.walletTransaction.create({ data: { userId: u!.id, type: 'deposit', status: 'completed', amountCents: 500_000n, reference, completedAt: new Date(), note: 'Demo team deposit' } });
        await post(tx, { userId: u!.id, reference }, [{ type: 'deposit', from: OUTSIDE, to: AVAILABLE, amountCents: 500_000n, note: 'Demo team deposit' }]);
      });
    } else {
      logins.push({ username: p.username, password: '(already existed, unchanged)' });
    }
    people.push({ id: u.id, username: u.username, token: signAccessToken(u.id, 'USER', undefined as unknown as string), dollars: p.dollars });
  }
  const [lead, mod, ...rest] = people;

  /* --------------------------------- team ---------------------------------- */
  await api('POST', '/api/teams', lead!.token, { name: 'Demo Tigers', slug: SLUG, description: 'A demo team for the app screens.' });
  const join = async (who: (typeof people)[number]) => {
    const q = await api('POST', `/api/teams/${SLUG}/invites`, lead!.token, { username: who.username });
    await api('POST', `/api/teams/join-requests/${q.invites.find((i: Json) => i.username === who.username).id}/accept`, who.token);
  };
  for (const p of [mod!, ...rest.slice(0, 3)]) await join(p); // 5 jon: cycle 1 shuru
  await api('PATCH', `/api/teams/${SLUG}/members/${mod!.username}`, lead!.token, { role: 'moderator' });
  await join(rest[3]!); // majhe join: ei cycle-e minimum nai

  /* -------------------------------- invest --------------------------------- */
  const now = new Date();
  const live = await prisma.campaign.findMany({
    where: { status: 'live', startsAt: { lte: now }, endsAt: { gt: now }, product: { publishedAt: { lte: now }, fundingModel: 'round' } },
    include: { product: { select: { slug: true, plans: true, minInvestmentCents: true, fixedReturnPercent: true, slotHours: true } } },
    orderBy: { endsAt: 'desc' },
  });
  // Low risk (payout tarikh ar nishchit % lage, lomba lock: puro obodan), na hole high risk-er shobcheye lomba slot
  const choice = live
    .map((c) => {
      const p = c.product;
      if (p.plans.includes('low_risk') && c.payoutAt && p.fixedReturnPercent !== null) return { c, plan: 'low_risk', slotHours: undefined as number | undefined };
      if (p.plans.includes('high_risk') && p.slotHours.length) return { c, plan: 'high_risk', slotHours: Math.max(...p.slotHours) };
      return null;
    })
    .filter((x) => x !== null)
    .sort((a, b) => Number(b!.plan === 'low_risk') - Number(a!.plan === 'low_risk'))[0];
  const campaign = choice?.c;
  let invested = 0;
  if (choice && campaign) {
    for (const p of people) {
      const amountCents = Math.max(p.dollars * 100, Number(campaign.product.minInvestmentCents));
      try {
        const input = { productSlug: campaign.product.slug, plan: choice.plan, amountCents, autoRenew: false, ...(choice.slotHours ? { slotHours: choice.slotHours } : {}) };
        const inv = await prisma.$transaction((tx) => invest(tx, p.id, input as Json, {} as Json, new Date()));
        // Demo: cancel shomoy shesh dhore shathe shathe team-e gona
        await prisma.listedInvestment.update({ where: { id: inv.id }, data: { cancellableUntil: new Date(Date.now() - 60_000) } });
        invested += 1;
      } catch (err) {
        console.warn(`  ${p.username}: invest hoy ni (${(err as Error).message})`);
      }
    }
    await runTeamTick();
  } else {
    console.warn('  Invest kora jay emon live funding round nai: team ache, kintu cycle-e obodan nai. Ekta round live kore abar chalao.');
  }

  const cycle = await prisma.teamCycle.findFirst({ where: { team: { slug: SLUG }, status: 'open' } });
  console.log(`\nDemo team "${SLUG}": ${people.length} members, ${invested} investments, cycle ${cycle?.number ?? '-'} at ${cycle ? Math.floor((Number(cycle.totalCents) / Number(cycle.targetCents)) * 100) : 0}%`);
  console.log('Leader: demo_team_lead, moderator: demo_team_mod, behind: demo_team_sakib, joined mid-cycle: demo_team_tania\n');
  console.table(logins);
  server.close();
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
