/**
 * Phase 6 (invest) ar 7 (portfolio, payout) er check. `e2e-api.ts` theke call hoy (SHUDHU local database).
 * Sales data ar investment-er somoy nijera banano, tai profit/loss/renew shob nishchit.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

type Json = any;
type Reply = { status: number; headers: Headers; body: Json };
type Opts = { token?: string; body?: unknown; headers?: Record<string, string> };

export type InvestContext = {
  call: (method: string, path: string, opts?: Opts) => Promise<Reply>;
  expect: (status: number, code: string | null, method: string, path: string, opts?: Opts) => Promise<Reply>;
  approvedInvestor: (fullName: string) => Promise<{ id: string; token: string }>;
  admin: string;
  /** KYC approve hoyni emon investor */
  plainToken: string;
};

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const INVESTMENT = 'id product plan lockDays currency amountCents status autoRenew createdAt maturesAt cancellableUntil startUnitValue currentUnitValue currentValueCents result renewedFromId renewedToId';
const log = (m: string) => console.log(`  ✓ ${m}`);
const keys = (o: object, expected: string) => assert.deepEqual(Object.keys(o).sort(), expected.split(' ').sort());

export async function investChecks({ call, expect, approvedInvestor, admin, plainToken }: InvestContext) {
  const { prisma } = await import('../src/lib/prisma.js');
  const { invalidateCatalog } = await import('../src/modules/browse/catalog.js');
  const { runPayoutTick } = await import('../src/modules/invest/payout.js');

  const get = async (path: string, token: string) => (await expect(200, null, 'GET', path, { token })).body;
  const withKey = (key: string = randomUUID()) => ({ 'idempotency-key': key });
  const run = randomUUID().slice(0, 6);
  const thisHour = () => Math.floor(Date.now() / HOUR) * HOUR;

  const company = await prisma.listedCompany.create({
    data: { slug: `invest-co-${run}`, name: 'Invest Test Co', category: 'food_and_drink', countries: ['BD'] },
  });

  /** 40 diner hourly data, shob period-e labh 0. Pool 1,000,000 ar share 100%: profit 20,000 = unit value +2% */
  async function makeProduct(tag: string, over: { cap?: number; status?: 'live' | 'paused'; endsAt?: Date; forecast?: [number, number] } = {}) {
    const start = thisHour() - 40 * DAY;
    const product = await prisma.listedProduct.create({
      data: {
        slug: `${tag}-${run}`,
        name: `Test ${tag}`,
        companyId: company.id,
        category: 'food_and_drink',
        description: 'test',
        plans: ['high_risk', 'low_risk'],
        investorSharePercent: 100,
        minInvestmentCents: 5_000n,
        maxInvestmentCents: 500_000n,
        forecastMinPercent: over.forecast?.[0] ?? -1,
        forecastMaxPercent: over.forecast?.[1] ?? 3,
        publishedAt: new Date(start),
        campaigns: {
          create: {
            status: over.status ?? 'live',
            targetCapCents: BigInt(over.cap ?? 10_000_000),
            startsAt: new Date(start),
            endsAt: over.endsAt ?? new Date(Date.now() + 10 * DAY),
          },
        },
        formulas: { create: { effectiveFrom: new Date(start), type: 'profit_based', startUnitValue: 100, interval: '1h', maxChangePercent: 2 } },
      },
      include: { campaigns: true },
    });
    const rows = [];
    for (let t = start; t < thisHour(); t += HOUR) {
      rows.push({ productId: product.id, period: new Date(t), interval: '1h', unitsSold: 1, revenueCents: 100n, profitCents: 0n, poolCents: 1_000_000n });
    }
    await prisma.salesRow.createMany({ data: rows });
    invalidateCatalog();
    return { ...product, campaignId: product.campaigns[0]!.id };
  }
  type Product = Awaited<ReturnType<typeof makeProduct>>;

  /** `hoursAgo` ghonta age shuru howa period-er profit */
  const setSales = async (p: Product, hoursAgo: number, profitCents: number, extra: object = {}) => {
    await prisma.salesRow.update({
      where: { productId_period: { productId: p.id, period: new Date(thisHour() - hoursAgo * HOUR) } },
      data: { profitCents: BigInt(profitCents), ...extra },
    });
    invalidateCatalog();
  };

  async function investor(name: string, cents = 1_000_000) {
    const u = await approvedInvestor(name);
    await prisma.investorWallet.create({ data: { userId: u.id, availableCents: BigInt(cents) } });
    await prisma.walletTransaction.create({
      data: { userId: u.id, type: 'adjustment', status: 'completed', amountCents: BigInt(cents), reference: `ADJ-${randomUUID()}` },
    });
    return u;
  }
  const users: string[] = [];
  const person = async (name: string, cents?: number) => {
    const u = await investor(name, cents);
    users.push(u.id);
    return u;
  };

  const body = (p: Product, over: object = {}) => ({
    productSlug: p.slug,
    plan: 'high_risk',
    lockDays: 1,
    amountCents: 100_000,
    autoRenew: false,
    acceptedRisk: true,
    ...over,
  });
  const invest = (token: string, p: Product, over: object = {}, key?: string) =>
    call('POST', '/api/investments', { token, body: body(p, over), headers: withKey(key) });
  const invested = async (token: string, p: Product, over: object = {}) => {
    const r = await invest(token, p, over);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body;
  };
  /** Investment-ke `hours` ghonta pichiye dao, jate timer shesh hoy */
  const age = async (id: string, hours: number) => {
    const i = await prisma.listedInvestment.findUniqueOrThrow({ where: { id } });
    const createdAt = new Date(thisHour() - hours * HOUR + 60_000);
    await prisma.listedInvestment.update({
      where: { id },
      data: {
        createdAt,
        maturesAt: new Date(createdAt.getTime() + i.lockDays * DAY),
        cancellableUntil: new Date(createdAt.getTime() + 15 * 60_000),
      },
    });
    await prisma.listedInvestmentEvent.updateMany({ where: { investmentId: id }, data: { at: createdAt } });
  };
  const detail = (id: string, token: string) => get(`/api/investments/${id}`, token);
  const events = async (id: string, token: string) => ((await get(`/api/investments/${id}/events`, token)) as Json[]).map((e) => e.type);
  const summary = (token: string) => get('/api/wallet/summary', token);
  const history = async (token: string, investmentId: string) =>
    ((await get('/api/wallet/transactions?limit=100', token)).data as Json[]).filter((t) => t.investmentId === investmentId);

  console.log('\nPhase 6: invest (endpoint 28, 44-46)');

  const tea = await makeProduct('tea');
  const amina = await person('Invest Amina');
  const at = amina.token;

  /* ------------------------------- 28 estimate ------------------------------ */
  const est = (query: string, token = at, p = tea) => call('GET', `/api/products/${p.slug}/estimate?${query}`, { token });
  const good = await est('plan=low_risk&lockDays=15&amountCents=100000');
  assert.equal(good.status, 200, JSON.stringify(good.body));
  keys(good.body, 'currency amountCents returnsAt goodCents expectedCents poorCents basis');
  assert.deepEqual([good.body.amountCents, good.body.basis], [100_000, 'history_90d']);
  assert.ok(good.body.goodCents >= good.body.expectedCents && good.body.expectedCents >= good.body.poorCents && good.body.poorCents >= 100_000);
  assert.ok(Math.abs(Date.parse(good.body.returnsAt) - Date.now() - 15 * DAY) < 60_000);
  assert.equal((await est('plan=low_risk&lockDays=15&amountCents=100000', plainToken)).body.error.code, 'kyc_required');
  for (const [query, field] of [
    ['plan=x&lockDays=1&amountCents=100', 'plan'],
    ['plan=high_risk&lockDays=7&amountCents=100', 'lockDays'],
    ['plan=low_risk&lockDays=1&amountCents=100', 'lockDays'],
    ['plan=high_risk&lockDays=1&amountCents=1.5', 'amount'],
    ['plan=high_risk&lockDays=1', 'amount'],
  ] as const) {
    const r = await est(query);
    assert.equal(r.status, 422, query);
    assert.ok(r.body.error.fields[field], `${query} ${JSON.stringify(r.body)}`);
  }
  const paused = await makeProduct('paused', { status: 'paused' });
  const closed = await makeProduct('closed', { endsAt: new Date(Date.now() - HOUR) });
  assert.equal((await est('plan=high_risk&lockDays=1&amountCents=10000', at, paused)).body.error.code, 'campaign_closed');
  log('28: tin case, low risk floor, kyc, fields, closed campaign');

  /* -------------------------------- 44 errors ------------------------------- */
  const reject = async (status: number, code: string, over: object = {}, p = tea, token = at) => {
    const r = await invest(token, p, over);
    assert.deepEqual([r.status, r.body.error?.code], [status, code], JSON.stringify(r.body));
    return r.body.error;
  };
  await expect(422, 'IDEMPOTENCY_KEY_REQUIRED', 'POST', '/api/investments', { token: at, body: body(tea) });
  await reject(403, 'kyc_required', {}, tea, plainToken);
  assert.ok((await reject(422, 'validation_failed', { acceptedRisk: false })).fields.acceptedRisk);
  assert.ok((await reject(422, 'validation_failed', { lockDays: 7 })).fields.lockDays);
  assert.ok((await reject(422, 'validation_failed', { autoRenew: 'yes' })).fields.autoRenew);
  await reject(404, 'not_found', { productSlug: 'nope' });
  assert.equal((await reject(422, 'below_minimum', { amountCents: 4999 })).message, 'The smallest investment is $50.00');
  assert.equal((await reject(422, 'above_maximum', { amountCents: 500_001 })).message, 'The most you can invest in this product is $5,000.00');
  await reject(409, 'campaign_paused', {}, paused);
  await reject(409, 'campaign_closed', {}, closed);
  const tiny = await makeProduct('tiny', { cap: 12_000 });
  assert.equal((await reject(409, 'not_enough_space', { amountCents: 20_000 }, tiny)).spaceLeftCents, 12_000);
  const poor = await person('Invest Poor', 6_000);
  await reject(422, 'insufficient_funds', { amountCents: 7_000 }, tea, poor.token);
  await prisma.user.update({ where: { id: amina.id }, data: { accountStatus: 'frozen' } });
  await reject(403, 'account_frozen');
  await prisma.user.update({ where: { id: amina.id }, data: { accountStatus: 'active' } });
  assert.equal((await summary(at)).availableCents, 1_000_000, 'kono error-e taka kate na');
  assert.equal(await prisma.listedInvestment.count({ where: { userId: { in: [amina.id, poor.id] } } }), 0);
  log('44: shob error code, spaceLeftCents, kichui kate na');

  /* ------------------------------- 44 success ------------------------------- */
  const before = (await get(`/api/products/${tea.slug}`, at)).campaign;
  const key = randomUUID();
  const first = await invest(at, tea, {}, key);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const one = first.body;
  keys(one, INVESTMENT);
  keys(one.product, 'slug name imageUrl companyName');
  assert.deepEqual(
    [one.status, one.amountCents, one.currentValueCents, one.startUnitValue, one.currentUnitValue, one.result, one.renewedFromId, one.renewedToId],
    ['active', 100_000, 100_000, 100, 100, null, null, null],
  );
  assert.equal(Date.parse(one.maturesAt) - Date.parse(one.createdAt), DAY);
  assert.equal(Date.parse(one.cancellableUntil) - Date.parse(one.createdAt), 15 * 60_000);
  assert.match(one.id, /^[A-Za-z0-9_-]{1,64}$/);
  assert.deepEqual((await invest(at, tea, {}, key)).body, one, 'ek-i key = ek-i answer');
  assert.equal((await invest(at, tea, { amountCents: 100_001 }, key)).body.error.code, 'IDEMPOTENCY_KEY_REUSED');
  let wallet = await summary(at);
  assert.deepEqual([wallet.availableCents, wallet.inHighRiskCents, wallet.totalCents, wallet.nextPayoutAt, wallet.nextUnlockAt], [900_000, 100_000, 1_000_000, one.maturesAt, null]);
  let product = await get(`/api/products/${tea.slug}`, at);
  assert.deepEqual([product.campaign.poolCents, product.campaign.investorCount], [before.poolCents + 100_000, 1]);
  assert.equal(product.limits.spaceLeftCents, 10_000_000 - 100_000);
  const locked = await invested(at, tea, { plan: 'low_risk', lockDays: 7, amountCents: 50_000 });
  product = await get(`/api/products/${tea.slug}`, at);
  assert.deepEqual([product.campaign.poolCents, product.campaign.investorCount], [150_000, 1], 'ek-i investor ekbar');
  wallet = await summary(at);
  assert.deepEqual([wallet.availableCents, wallet.lockedLowRiskCents, wallet.nextUnlockAt], [850_000, 50_000, locked.maturesAt]);
  assert.deepEqual((await history(at, one.id)).map((t) => [t.type, t.amountCents, t.status]), [['invest', -100_000, 'completed']]);
  assert.deepEqual(await events(one.id, at), ['invested', 'started']);
  log('44: Investment shape, balance, pool, investorCount, history, idempotency');

  /* ------------------------------- 45, 46 ----------------------------------- */
  const cancelUrl = (id: string) => `/api/investments/${id}/cancel`;
  const patch = (id: string, autoRenew: unknown, token = at) => call('PATCH', `/api/investments/${id}`, { token, body: { autoRenew } });
  assert.equal((await patch(locked.id, true)).body.autoRenew, true);
  assert.equal((await patch(locked.id, false)).body.autoRenew, false);
  assert.ok((await patch(locked.id, 'no')).body.error.fields.autoRenew);
  assert.equal((await patch(locked.id, true, poor.token)).status, 404);
  await expect(404, 'not_found', 'POST', cancelUrl(one.id), { token: poor.token, headers: withKey() });
  await expect(422, 'IDEMPOTENCY_KEY_REQUIRED', 'POST', cancelUrl(one.id), { token: at });
  const twice = await Promise.all([1, 2, 3].map(() => call('POST', cancelUrl(one.id), { token: at, headers: withKey() })));
  assert.deepEqual(twice.map((r) => [r.status, r.body.status]), Array(3).fill([200, 'cancelled']), JSON.stringify(twice.map((r) => r.body)));
  wallet = await summary(at);
  assert.deepEqual([wallet.availableCents, wallet.inHighRiskCents, wallet.nextPayoutAt], [950_000, 0, null], 'ekbar-i ferot');
  assert.deepEqual((await history(at, one.id)).map((t) => [t.type, t.amountCents, t.feeCents]).sort(), [['invest', -100_000, 0], ['invest_cancel', 100_000, 0]]);
  product = await get(`/api/products/${tea.slug}`, at);
  assert.deepEqual([product.campaign.poolCents, product.campaign.investorCount], [50_000, 1]);
  assert.deepEqual(await events(one.id, at), ['invested', 'started', 'cancelled']);
  assert.ok((await patch(one.id, true)).body.error.fields.autoRenew);
  await prisma.listedInvestment.update({ where: { id: locked.id }, data: { cancellableUntil: new Date(Date.now() - 1000) } });
  await expect(409, 'cancel_window_passed', 'POST', cancelUrl(locked.id), { token: at, headers: withKey() });
  log('45, 46: cancel (3 bar eksathe = 1 bar ferot), window, auto-renew');

  /* ------------------------------- concurrency ------------------------------ */
  const rush = await makeProduct('rush', { cap: 50_000 });
  const crowd = [await person('Rush One'), await person('Rush Two'), await person('Rush Three')];
  const rushed = await Promise.all(Array.from({ length: 12 }, (_, i) => invest(crowd[i % 3]!.token, rush, { amountCents: 10_000 })));
  const codes = rushed.map((r) => (r.status === 201 ? 'ok' : r.body.error.code));
  assert.equal(codes.filter((c) => c === 'ok').length, 5, codes.join());
  assert.equal(codes.filter((c) => c === 'not_enough_space').length, 7, codes.join());
  const full = await prisma.campaign.findUniqueOrThrow({ where: { id: rush.campaignId } });
  assert.equal(full.poolCents, 50_000n);
  assert.equal(full.investorCount, (await prisma.listedInvestment.findMany({ where: { campaignId: rush.campaignId }, distinct: ['userId'] })).length);
  const thin = await person('Thin Wallet', 30_000);
  const spend = await Promise.all(Array.from({ length: 10 }, () => invest(thin.token, tea, { amountCents: 10_000 })));
  assert.equal(spend.filter((r) => r.status === 201).length, 3, JSON.stringify(spend.map((r) => r.body.error?.code)));
  assert.equal((await summary(thin.token)).availableCents, 0);
  const sameKey = randomUUID();
  const clicker = await person('Double Click');
  const clicks = await Promise.all(Array.from({ length: 8 }, () => invest(clicker.token, tea, {}, sameKey)));
  assert.equal(new Set(clicks.map((r) => r.body.id)).size, 1, JSON.stringify(clicks.map((r) => r.body)));
  assert.equal((await summary(clicker.token)).availableCents, 900_000);
  log('parallel: pool over-fill na, balance negative na, ek key = ek investment');

  console.log('\nPhase 7: portfolio ar payout (endpoint 47-50, admin A99-A104)');

  /* --------------------------------- profit --------------------------------- */
  const up = await makeProduct('up');
  const bela = await person('Pay Bela');
  const bt = bela.token;
  const win = await invested(bt, up);
  await age(win.id, 30);
  await setSales(up, 20, 20_000); // +2%
  let view = await detail(win.id, bt);
  assert.deepEqual([view.status, view.result, view.currentUnitValue, view.currentValueCents], ['calculating', null, 102, 102_000], 'job-er age-o calculating');
  // Tin ta server ek shathe job chalaleo ek payout
  const ticks = await Promise.all([runPayoutTick(), runPayoutTick(), runPayoutTick()]);
  assert.equal(ticks.reduce((n, t) => n + t.failed, 0), 0);
  await runPayoutTick();
  view = await detail(win.id, bt);
  keys(view.result, 'payoutCents profitCents transactionFeeCents endUnitValue paidOutAt');
  assert.deepEqual(
    [view.status, view.result.payoutCents, view.result.profitCents, view.result.transactionFeeCents, view.result.endUnitValue, view.currentValueCents],
    ['paid_out', 101_950, 2000, 50, 102, 101_950],
  );
  wallet = await summary(bt);
  assert.deepEqual([wallet.availableCents, wallet.inHighRiskCents, wallet.unwithdrawnProfitCents], [1_001_950, 0, 1950]);
  assert.deepEqual((await history(bt, win.id)).map((t) => [t.type, t.amountCents]).sort(), [['invest', -100_000], ['payout', 102_000], ['transaction_fee', -50]]);
  assert.deepEqual(await events(win.id, bt), ['invested', 'started', 'paid_out']);
  const note = await prisma.notification.findFirstOrThrow({ where: { userId: bela.id, type: 'payout' } });
  assert.deepEqual([note.title, note.body, note.linkKind, note.linkId], ['Test up paid out $1,019.50', 'Profit $20.00, fee $0.50.', 'investment', win.id]);
  assert.ok((await prisma.salesRow.count({ where: { productId: up.id, lockedAt: { not: null } } })) >= 23, 'period lock');
  assert.equal((await prisma.campaign.findUniqueOrThrow({ where: { id: up.campaignId } })).poolCents, 0n);
  await expect(409, 'cancel_window_passed', 'POST', cancelUrl(win.id), { token: bt, headers: withKey() });
  log('profit: $1,000 -> $1,019.50, fee $0.50, history, event, notification, ekbar-i pay');

  /* ------------------------------ loss ar floor ----------------------------- */
  const down = await makeProduct('down');
  const lose = await invested(bt, down);
  const safe = await invested(bt, down, { plan: 'low_risk', lockDays: 7 });
  await age(lose.id, 30);
  await age(safe.id, 7 * 24 + 5);
  await setSales(down, 20, -15_000); // -1.5%
  await runPayoutTick();
  const lost = (await detail(lose.id, bt)).result;
  assert.deepEqual([lost.payoutCents, lost.profitCents, lost.transactionFeeCents], [98_500, -1500, 0]);
  const floor = (await detail(safe.id, bt)).result;
  assert.deepEqual([floor.payoutCents, floor.profitCents, floor.transactionFeeCents, floor.endUnitValue], [100_000, 0, 0, 98.5]);
  wallet = await summary(bt);
  assert.deepEqual([wallet.availableCents, wallet.unwithdrawnProfitCents], [1_000_450, 450], '1950 - 1500; loss-e kome');
  const protection = await prisma.platformLedgerEntry.findFirstOrThrow({ where: { investmentId: safe.id, type: 'low_risk_protection' } });
  assert.deepEqual([protection.amountCents, protection.memoCents], [0n, 1500n]);
  assert.ok(await prisma.notification.findFirst({ where: { userId: bela.id, type: 'unlocked', linkId: safe.id } }));
  assert.deepEqual((await history(bt, lose.id)).map((t) => t.type).sort(), ['invest', 'payout']);
  log('loss: fee 0; low risk floor: puro taka; unwithdrawn profit kome');

  /* ------------------------------ missing data ------------------------------ */
  const gap = await makeProduct('gap');
  const stuck = await invested(bt, gap);
  await age(stuck.id, 30);
  const hole = new Date(thisHour() - 15 * HOUR);
  await prisma.salesRow.delete({ where: { productId_period: { productId: gap.id, period: hole } } });
  await runPayoutTick();
  await runPayoutTick();
  assert.deepEqual([(await detail(stuck.id, bt)).status, (await detail(stuck.id, bt)).result], ['calculating', null]);
  assert.deepEqual(await events(stuck.id, bt), ['invested', 'started', 'calculating']);
  assert.equal((await summary(bt)).inHighRiskCents, 100_000);
  const list = await get('/api/admin/payouts/stuck?limit=100', admin);
  const row = list.data.find((x: Json) => x.investmentId === stuck.id);
  assert.deepEqual([row.reason, row.missingPeriods], ['data_missing', [hole.toISOString().replace('.000Z', 'Z')]]);
  const payUrl = `/api/admin/investments/${stuck.id}/payout`;
  await expect(401, 'unauthenticated', 'POST', payUrl, { token: bt, body: { reason: 'x', dryRun: true } });
  const dry = await expect(200, null, 'POST', payUrl, { token: admin, body: { reason: 'check', dryRun: true, useLatestData: true } });
  assert.equal(dry.body.calculation.payoutCents, 100_000);
  assert.equal((await detail(stuck.id, bt)).status, 'calculating', 'dry run-e kichu bodlay na');
  await expect(409, 'data_missing', 'POST', payUrl, { token: admin, body: { reason: 'x' }, headers: withKey() });
  const manualKey = randomUUID();
  const manual = { token: admin, body: { reason: 'Company confirmed no sales.', useLatestData: true }, headers: withKey(manualKey) };
  const ran = await expect(200, null, 'POST', payUrl, manual);
  assert.deepEqual([ran.body.status, ran.body.result.payoutCents], ['paid_out', 100_000]);
  await expect(200, null, 'POST', payUrl, manual); // replay
  await expect(409, 'not_calculating', 'POST', payUrl, { ...manual, headers: withKey() });
  const zero = await prisma.salesRow.findUniqueOrThrow({ where: { productId_period: { productId: gap.id, period: hole } } });
  assert.deepEqual([zero.profitCents, !!zero.lockedAt], [0n, true]);
  assert.equal(await prisma.walletTransaction.count({ where: { investmentId: stuck.id, type: 'payout' } }), 1);
  log('data nai: calculating, stuck list, dry run, hate pay (ekbar), zero row lock');

  /* ----------------------------- flag ar capped ----------------------------- */
  const odd = await makeProduct('odd');
  const held = await invested(bt, odd);
  await age(held.id, 30);
  await setSales(odd, 20, 10_000_000); // limit-e kata (+2%)
  await setSales(odd, 18, 0, { flag: 'unusual_value' });
  await runPayoutTick();
  assert.equal((await detail(held.id, bt)).status, 'calculating');
  await expect(409, 'data_flagged', 'POST', `/api/admin/investments/${held.id}/payout`, { token: admin, body: { reason: 'x', useLatestData: true }, headers: withKey() });
  const releaseUrl = (hoursAgo: number) => `/api/admin/products/${odd.slug}/sales/${new Date(thisHour() - hoursAgo * HOUR).toISOString()}/release`;
  await expect(200, null, 'POST', releaseUrl(18), { token: admin, body: { reason: 'Checked.' } });
  await runPayoutTick();
  assert.equal((await detail(held.id, bt)).status, 'calculating', 'capped period ekhono baki');
  await expect(200, null, 'POST', releaseUrl(20), { token: admin, body: { reason: 'Checked.' } });
  await runPayoutTick();
  assert.equal((await detail(held.id, bt)).result.payoutCents, 101_950);
  log('flag ar capped period release na howa porjonto opekkha (A54)');

  /* ------------------------------- auto-renew ------------------------------- */
  const again = await makeProduct('again');
  const chan = await person('Renew Chan', 100_000);
  const ct = chan.token;
  const old = await invested(ct, again, { autoRenew: true });
  await age(old.id, 30);
  await setSales(again, 20, 20_000);
  const tick = await runPayoutTick();
  assert.ok(tick.renewed >= 1);
  const done = await detail(old.id, ct);
  assert.ok(done.renewedToId);
  const next = await detail(done.renewedToId, ct);
  assert.deepEqual([next.status, next.amountCents, next.renewedFromId, next.autoRenew, next.plan], ['active', 101_950, old.id, true, 'high_risk']);
  wallet = await summary(ct);
  assert.deepEqual([wallet.availableCents, wallet.inHighRiskCents, wallet.unwithdrawnProfitCents], [0, 101_950, 1950]);
  assert.deepEqual(await events(old.id, ct), ['invested', 'started', 'paid_out', 'renewed']);
  assert.deepEqual(await events(next.id, ct), ['invested', 'started']);
  assert.deepEqual((await history(ct, next.id)).map((t) => [t.type, t.amountCents]), [['invest', -101_950]]);
  assert.equal((await prisma.campaign.findUniqueOrThrow({ where: { id: again.campaignId } })).poolCents, 101_950n);
  const told = await prisma.notification.findMany({ where: { userId: chan.id } });
  assert.deepEqual(told.map((n) => [n.type, n.linkId]), [['renewed', next.id]]);
  log('auto-renew: notun investment, Available hoye jay na, link, notification');

  await prisma.campaign.update({ where: { id: again.campaignId }, data: { status: 'paused' } });
  await age(next.id, 30);
  await runPayoutTick();
  const skipped = await detail(next.id, ct);
  assert.deepEqual([skipped.status, skipped.renewedToId], ['paid_out', null]);
  assert.equal((await summary(ct)).availableCents, skipped.result.payoutCents);
  assert.ok(await prisma.notification.findFirst({ where: { userId: chan.id, type: 'renew_skipped', linkId: next.id } }));
  log('renew skip: paused campaign, taka Available-e, renew_skipped');

  /* ------------------------- portfolio, list, home -------------------------- */
  const portfolio = await get('/api/portfolio/summary', bt);
  keys(portfolio, 'currency investedNowCents currentValueCents allTimeProfitCents');
  assert.deepEqual([portfolio.investedNowCents, portfolio.currentValueCents, portfolio.allTimeProfitCents], [0, 0, 1950 - 1500 + 1950]);
  const empty = await person('Empty Portfolio');
  assert.deepEqual(await get('/api/portfolio/summary', empty.token), { currency: 'USD', investedNowCents: 0, currentValueCents: 0, allTimeProfitCents: 0 });
  const running = [await invested(bt, tea, { plan: 'low_risk', lockDays: 15 }), await invested(bt, up), await invested(bt, tea, { plan: 'low_risk', lockDays: 7 })];
  const pageOne = await get('/api/investments?status=active&limit=2', bt);
  keys(pageOne, 'data nextCursor');
  const pageTwo = await get(`/api/investments?status=active&limit=2&cursor=${pageOne.nextCursor}`, bt);
  assert.equal(pageTwo.nextCursor, null);
  assert.deepEqual([...pageOne.data, ...pageTwo.data].map((x: Json) => x.id), [running[1].id, running[2].id, running[0].id], 'soonest age');
  const completed = (await get('/api/investments?status=completed', bt)).data as Json[];
  assert.equal(completed.length, 5);
  const paidAt = completed.map((x) => Date.parse(x.result.paidOutAt));
  assert.deepEqual(paidAt, [...paidAt].sort((a, b) => b - a));
  for (const x of completed) assert.equal(x.result.payoutCents, x.amountCents + x.result.profitCents - x.result.transactionFeeCents);
  const firstDone = await get('/api/investments?status=completed&limit=3', bt);
  assert.equal((await get(`/api/investments?status=completed&limit=3&cursor=${firstDone.nextCursor}`, bt)).data.length, 2);
  await expect(400, 'INVALID_CURSOR', 'GET', `/api/investments?status=active&cursor=${firstDone.nextCursor}`, { token: bt });
  assert.equal((await get('/api/investments?status=cancelled', at)).data[0].id, one.id);
  for (const bad of ['', '?status=ACTIVE']) await expect(422, 'validation_failed', 'GET', `/api/investments${bad}`, { token: bt });
  await expect(404, 'not_found', 'GET', `/api/investments/${win.id}`, { token: at });
  await expect(404, 'not_found', 'GET', `/api/investments/${win.id}/events`, { token: at });
  await expect(401, 'UNAUTHORIZED', 'GET', '/api/portfolio/summary');
  const home = await get('/api/home', bt);
  assert.deepEqual(home.returningSoon.map((x: Json) => x.id), [running[1].id, running[2].id]);
  assert.ok(!home.suggested.some((p: Json) => p.slug === tea.slug || p.slug === up.slug), 'running investment-er product suggest na');
  log('47-50: summary, tin tab + cursor, 404, Home returningSoon');

  /* ------------------------------ test control ------------------------------ */
  const matured = await expect(200, null, 'POST', `/api/admin/test/investments/${running[1].id}/mature`, { token: admin });
  assert.deepEqual([matured.body.status, matured.body.result.payoutCents], ['paid_out', 100_000]);
  const forced = await expect(200, null, 'POST', `/api/admin/test/investments/${running[2].id}/pay-out-now`, { token: admin, body: { endUnitValue: 110 } });
  assert.deepEqual([forced.body.status, forced.body.result.profitCents, forced.body.result.transactionFeeCents], ['paid_out', 10_000, 250]);
  const pulled = await expect(200, null, 'POST', `/api/admin/investments/${running[0].id}/cancel`, { token: admin, body: { reason: 'Asked by phone.' } });
  assert.equal(pulled.body.status, 'cancelled');
  await expect(409, 'not_active', 'POST', `/api/admin/investments/${running[0].id}/cancel`, { token: admin, body: { reason: 'x' } });
  log('A101, A103, A104: admin cancel, mature, pay-out-now');

  /* ------------------------------- correction ------------------------------- */
  const adjustUrl = `/api/admin/investments/${win.id}/adjust`;
  const adjust = (endUnitValue: number, extra: object = {}) =>
    expect(200, null, 'POST', adjustUrl, { token: admin, body: { endUnitValue, reason: 'Sales correction.', ...extra }, headers: withKey() });
  let had = (await summary(bt)).availableCents;
  assert.equal((await adjust(103, { dryRun: true })).body.differenceCents, 975);
  assert.equal((await summary(bt)).availableCents, had);
  await adjust(103);
  assert.equal((await summary(bt)).availableCents, had + 975);
  assert.equal((await detail(win.id, bt)).result.payoutCents, 102_925);
  // $3 Available, $4.87 beshi deya: $3 fera, baki platform-er
  await prisma.$transaction(async (tx) => {
    const w = await tx.investorWallet.findUniqueOrThrow({ where: { userId: bela.id } });
    await tx.investorWallet.update({ where: { userId: bela.id }, data: { availableCents: 300n } });
    await tx.walletTransaction.create({
      data: { userId: bela.id, type: 'adjustment', status: 'completed', amountCents: 300n - w.availableCents, reference: `ADJ-${randomUUID()}` },
    });
  });
  const over = (await adjust(102.5)).body;
  assert.deepEqual([over.differenceCents, over.takenCents, over.notRecoveredCents], [-487, 300, 187]);
  had = (await summary(bt)).availableCents;
  assert.equal(had, 0);
  assert.deepEqual((await history(bt, win.id)).filter((t) => t.type === 'payout_adjustment').map((t) => t.amountCents).sort((a, b) => a - b), [-300, 975]);
  assert.equal((await prisma.platformLedgerEntry.findFirstOrThrow({ where: { investmentId: win.id, type: 'not_recovered' } })).memoCents, 187n);
  await expect(409, 'not_paid_out', 'POST', `/api/admin/investments/${one.id}/adjust`, { token: admin, body: { endUnitValue: 1, reason: 'x' }, headers: withKey() });
  log('payout_adjustment: kom pele jog, beshi pele Available porjonto, balance negative na');

  /* ------------------------------ track record ------------------------------ */
  const season = await makeProduct('season');
  const finisher = await person('Season Investor');
  const last = await invested(finisher.token, season);
  await age(last.id, 30);
  await setSales(season, 20, 20_000);
  await prisma.campaign.update({ where: { id: season.campaignId }, data: { endsAt: new Date(Date.now() - 1000) } });
  await runPayoutTick();
  const ended = await prisma.campaign.findUniqueOrThrow({ where: { id: season.campaignId } });
  assert.deepEqual([ended.status, ended.raisedAtCloseCents, ended.poolCents, ended.actualPercent], ['completed', 100_000n, 0n, 1.95]);
  const profile = await get(`/api/companies/${company.slug}`, finisher.token);
  const record = profile.trackRecord.find((t: Json) => t.productName === 'Test season');
  assert.deepEqual([record.raisedCents, record.actualPercent, typeof record.estimatedPercent], [100_000, 1.95, 'number']);
  const everyone = await prisma.listedInvestment.findMany({ where: { product: { companyId: company.id } } });
  assert.equal(profile.investorCount, new Set(everyone.map((i) => i.userId)).size);
  const earned = everyone.reduce((n, i) => (i.payoutCents && i.payoutCents > i.amountCents ? n + i.payoutCents - i.amountCents : n), 0n);
  assert.equal(profile.paidToInvestorsCents, Number(earned));
  log('campaign closed -> completed, company track record, investorCount, paidToInvestors');

  const bare = await prisma.listedCompany.create({ data: { slug: `bare-${run}`, name: 'No Products', category: 'clothing' } });
  const nothing = await get(`/api/companies/${bare.slug}`, finisher.token);
  assert.deepEqual([nothing.investorCount, nothing.paidToInvestorsCents], [0, 0]);

  /* ---------------------------------- hisab --------------------------------- */
  for (const userId of users) {
    const w = await prisma.investorWallet.findUniqueOrThrow({ where: { userId } });
    const txns = await prisma.walletTransaction.findMany({ where: { userId } });
    const sum = txns.reduce((n, t) => n + t.amountCents, 0n);
    assert.equal(w.availableCents + w.pendingCents, sum, `history jog: ${userId}`);
    const open = await prisma.listedInvestment.findMany({ where: { userId, status: { in: ['active', 'calculating'] } } });
    const inPlan = (plan: string) => open.filter((i) => i.plan === plan).reduce((n, i) => n + i.amountCents, 0n);
    assert.deepEqual([w.inHighRiskCents, w.lockedLowRiskCents], [inPlan('high_risk'), inPlan('low_risk')], `invested jog: ${userId}`);
  }
  const mineOnly = await prisma.platformLedgerEntry.findMany({ where: { userId: { in: users } } });
  const net = (account: string) =>
    mineOnly.reduce((n, e) => n + (e.toAccount === account ? e.amountCents : 0n) - (e.fromAccount === account ? e.amountCents : 0n), 0n);
  const products = await prisma.listedProduct.findMany({ where: { companyId: company.id }, include: { campaigns: true } });
  for (const p of products) {
    const open = await prisma.listedInvestment.aggregate({ where: { productId: p.id, status: { in: ['active', 'calculating'] } }, _sum: { amountCents: true } });
    assert.equal(net(`product_pool:${p.id}`), open._sum.amountCents ?? 0n, `pool ledger: ${p.slug}`);
    assert.equal(p.campaigns[0]!.poolCents, open._sum.amountCents ?? 0n, `campaign pool: ${p.slug}`);
  }
  const moved = await prisma.walletTransaction.aggregate({
    where: { userId: { in: users }, type: { in: ['invest', 'invest_cancel', 'payout', 'transaction_fee', 'payout_adjustment'] } },
    _sum: { amountCents: true },
  });
  assert.equal(net('investor_available'), moved._sum.amountCents ?? 0n, 'available ledger');
  log('hisab: wallet = history, plan-er taka = running investment, ledger = pool');
}
