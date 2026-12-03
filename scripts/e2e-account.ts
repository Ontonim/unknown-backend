/**
 * Phase 8 (notification, account security, statement) ar 9 (header, compression, rate, wording) er check.
 * `e2e-api.ts` theke call hoy (SHUDHU local database).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';

type Json = any;
type Reply = { status: number; headers: Headers; body: Json };
type Opts = { token?: string; body?: unknown; headers?: Record<string, string>; ip?: string };

export type AccountContext = {
  base: string;
  call: (method: string, path: string, opts?: Opts) => Promise<Reply>;
  expect: (status: number, code: string | null, method: string, path: string, opts?: Opts) => Promise<Reply>;
  signUp: () => Promise<{ p: { username: string; mobile: string; password: string }; tokens: Json }>;
  admin: string;
};

const DAY = 86_400_000;
const NOTIFICATION = 'id type title body createdAt readAt link';
const log = (m: string) => console.log(`  ✓ ${m}`);
const keys = (o: object, expected: string) => assert.deepEqual(Object.keys(o).sort(), expected.split(' ').sort());
const wrongCode = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

const SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1';
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

export async function accountChecks({ base, call, expect, signUp, admin }: AccountContext) {
  const { prisma } = await import('../src/lib/prisma.js');
  const { notify, clip } = await import('../src/modules/notifications/service.js');
  const { sendClosingSoon } = await import('../src/modules/notifications/jobs.js');
  const { codeLimits } = await import('../src/modules/auth/codes.js');
  const { deviceName } = await import('../src/modules/auth/sessions.js');
  const { notifyHooks } = await import('../src/modules/vestora/core/notify.js');
  const { balancesAt, buildStatement, listPeriods } = await import('../src/modules/statements/service.js');
  const { statementToken } = await import('../src/modules/statements/routes.js');
  const { invalidateCatalog } = await import('../src/modules/browse/catalog.js');
  const { cacheDel } = await import('../src/lib/cache.js');

  const get = async (path: string, token: string) => (await expect(200, null, 'GET', path, { token })).body;
  const codes = new Map<string, string[]>();
  notifyHooks.sms = (phone, code) => void codes.set(phone, [...(codes.get(phone) ?? []), code]);
  const lastCode = (mobile: string) => codes.get(mobile)!.at(-1)!;
  const sent = (mobile: string) => codes.get(mobile)?.length ?? 0;

  async function person() {
    const u = await signUp();
    return { id: u.tokens.user.id as string, token: u.tokens.accessToken as string, refresh: u.tokens.refreshToken as string, ...u.p };
  }
  type Person = Awaited<ReturnType<typeof person>>;
  const login = (p: Person, userAgent = CHROME, password = p.password) =>
    call('POST', '/api/auth/login', { body: { username: p.username, password }, headers: { 'user-agent': userAgent } });
  const refresh = (token: string) => call('POST', '/api/auth/refresh', { body: { refreshToken: token } });

  console.log('\nPhase 8: notification (endpoint 51-53)');

  const rima = await person();
  const other = await person();
  /** Protita alada second-e, jate order nishchit */
  const at = async (second: number, n: Parameters<typeof notify>[1]) => {
    const row = await notify(prisma, n);
    await prisma.notification.update({ where: { id: row!.id }, data: { createdAt: new Date(Date.now() - 100_000 + second * 1000) } });
  };
  for (let i = 1; i <= 25; i++) {
    await at(i, { userId: rima.id, type: 'payout', title: `Payout ${i}`, body: 'Profit $1.00, fee $0.02.', link: { kind: 'investment', id: `inv_${i}` } });
  }
  await at(26, { userId: rima.id, type: 'kyc_rejected', title: 'Check your identity details', link: { kind: 'kyc' } });
  const first = await get('/api/notifications', rima.token);
  keys(first, 'data nextCursor');
  assert.equal(first.data.length, 20);
  keys(first.data[0], NOTIFICATION);
  assert.deepEqual([first.data[0].link, first.data[0].readAt, first.data[1].link], [{ kind: 'kyc' }, null, { kind: 'investment', id: 'inv_25' }]);
  const second = await get(`/api/notifications?cursor=${first.nextCursor}`, rima.token);
  assert.deepEqual([second.data.length, second.nextCursor], [6, null]);
  assert.equal(new Set([...first.data, ...second.data].map((n: Json) => n.id)).size, 26);
  assert.deepEqual((await get('/api/notifications', other.token)).data, []);
  await expect(400, 'INVALID_CURSOR', 'GET', '/api/notifications?cursor=zzz', { token: rima.token });
  await expect(401, 'UNAUTHORIZED', 'GET', '/api/notifications');

  const count = async (p: Person) => (await get('/api/notifications/unread-count', p.token)).count;
  assert.equal(await count(rima), 26);
  const ids = first.data.slice(0, 2).map((n: Json) => n.id);
  await expect(204, null, 'POST', '/api/notifications/read', { token: other.token, body: { ids } });
  assert.equal(await count(rima), 26, 'onno karo id-te kichu hoy na');
  await expect(204, null, 'POST', '/api/notifications/read', { token: rima.token, body: { ids } });
  await expect(204, null, 'POST', '/api/notifications/read', { token: rima.token, body: { ids } });
  assert.equal(await count(rima), 24);
  assert.ok((await get('/api/notifications', rima.token)).data[0].readAt);
  for (const body of [{}, { ids: [] }, { ids, all: true }, { all: false }, { ids: Array(101).fill('x') }]) {
    await expect(422, 'validation_failed', 'POST', '/api/notifications/read', { token: rima.token, body });
  }
  await expect(204, null, 'POST', '/api/notifications/read', { token: rima.token, body: { all: true } });
  assert.equal(await count(rima), 0);
  assert.equal(clip('a'.repeat(10) + ' ' + 'b'.repeat(60), 60).length <= 60, true);
  log('51, 52: list + cursor, read (ids / all), bell-er sathe mile');

  const settingsUrl = '/api/me/notification-settings';
  const allOn = { email: { investments: true, wallet: true, watchlist: true, companyUpdates: true } };
  assert.deepEqual(await get(settingsUrl, rima.token), allOn);
  const mine = { email: { ...allOn.email, watchlist: false } };
  assert.deepEqual((await expect(200, null, 'PUT', settingsUrl, { token: rima.token, body: mine })).body, mine);
  await Promise.all([1, 2, 3].map(() => expect(200, null, 'PUT', settingsUrl, { token: other.token, body: mine })));
  assert.deepEqual(await get(settingsUrl, rima.token), mine);
  await expect(422, 'validation_failed', 'PUT', settingsUrl, { token: rima.token, body: { email: { wallet: true } } });
  await expect(401, 'TOKEN_INVALID', 'GET', settingsUrl, { token: admin }); // staff token investor API-te chole na
  log('53: shuru-te shob on, PUT save thake');

  console.log('\nPhase 8: security (endpoint 56-59)');

  assert.equal(deviceName(SAFARI), 'Safari on iPhone');
  assert.equal(deviceName(CHROME), 'Chrome on Windows');
  assert.equal(deviceName('node'), 'Unknown device');
  assert.equal(deviceName('Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36 EdgA/140.0'), 'Edge on Android');

  const dina = await person();
  const phone = (await login(dina, SAFARI)).body;
  const laptop = (await login(dina, CHROME)).body;
  const newDevices = () => prisma.notification.findMany({ where: { userId: dina.id, type: 'new_device' }, orderBy: { createdAt: 'asc' } });
  assert.deepEqual((await newDevices()).map((n) => [n.title, n.linkKind]), [['New sign-in to your account', 'security'], ['New sign-in to your account', 'security']]);
  await login(dina, SAFARI.replaceAll('19_0', '19_1'));
  assert.equal((await newDevices()).length, 2, 'chena device-e notun notification na');

  const list = await get('/api/me/devices', laptop.accessToken);
  keys(list[0], 'id name location lastActiveAt current');
  assert.deepEqual([list.length, list[0].current, list[0].name, list[0].location], [4, true, 'Chrome on Windows', null]);
  assert.equal(list.filter((d: Json) => d.current).length, 1);
  const phoneId = (await get('/api/me/devices', phone.accessToken))[0].id;
  const rotated = await refresh(phone.refreshToken);
  assert.equal(rotated.status, 200, JSON.stringify(rotated.body));
  const afterRotate = await get('/api/me/devices', rotated.body.accessToken);
  assert.deepEqual([afterRotate.length, afterRotate[0].id, afterRotate[0].name], [4, phoneId, 'Safari on iPhone'], 'rotate holeo ek-i device');
  assert.equal((await call('GET', '/api/me', { token: phone.accessToken })).status, 200, 'rotate-e purono access token meyad porjonto chole');

  await expect(409, 'current_device', 'DELETE', `/api/me/devices/${list[0].id}`, { token: laptop.accessToken });
  await expect(404, 'not_found', 'DELETE', `/api/me/devices/${phoneId}`, { token: other.token });
  await expect(204, null, 'DELETE', `/api/me/devices/${phoneId}`, { token: laptop.accessToken });
  await expect(401, 'TOKEN_INVALID', 'GET', '/api/me', { token: rotated.body.accessToken });
  assert.equal((await refresh(rotated.body.refreshToken)).status, 401);
  await expect(404, 'not_found', 'DELETE', `/api/me/devices/${phoneId}`, { token: laptop.accessToken });
  assert.equal((await call('GET', '/api/me', { token: laptop.accessToken })).status, 200, 'sign out kora device refresh korleo baki device thake');
  const solo = await person();
  await expect(204, null, 'POST', '/api/auth/logout', { token: solo.token, body: { refreshToken: solo.refresh } });
  await expect(401, 'TOKEN_INVALID', 'GET', '/api/me', { token: solo.token });
  log('56: device list, sign out -> shathe shathe 401, current/onno-r device, logout, new_device');

  /* ------------------------------ 57. two-step ------------------------------ */
  const emon = await person();
  const tfa = (path: 'setup' | 'disable', token = emon.token) => expect(200, null, 'POST', `/api/me/2fa/${path}`, { token });
  const confirm = (id: string, code: string, token = emon.token) => call('POST', '/api/me/2fa/confirm', { token, body: { id, code } });
  const outcome = (r: Reply) => [r.status, r.body?.error?.code];

  const old = (await tfa('setup')).body;
  keys(old, 'id');
  const oldCode = lastCode(emon.mobile);
  const setup = (await tfa('setup')).body;
  assert.deepEqual(outcome(await confirm(old.id, oldCode)), [422, 'otp_expired'], 'notun code purono batil kore');
  assert.deepEqual(outcome(await confirm(setup.id, lastCode(emon.mobile), other.token)), [404, 'not_found']);
  const bad = await confirm(setup.id, wrongCode(lastCode(emon.mobile)));
  assert.deepEqual([...outcome(bad), bad.body.error.attemptsLeft], [422, 'invalid_otp', 4]);
  const enabled = await confirm(setup.id, lastCode(emon.mobile));
  assert.deepEqual([enabled.status, enabled.body], [200, { twoFactorEnabled: true }]);
  assert.deepEqual(outcome(await confirm(setup.id, lastCode(emon.mobile))), [404, 'not_found']);
  assert.equal((await get('/api/me', emon.token)).twoFactorEnabled, true);
  const guessed = (await tfa('disable')).body;
  const real = lastCode(emon.mobile);
  for (let i = 0; i < 5; i++) assert.deepEqual(outcome(await confirm(guessed.id, wrongCode(real))), [422, 'invalid_otp']);
  assert.deepEqual(outcome(await confirm(guessed.id, real)), [422, 'otp_expired']);
  const late = (await tfa('disable')).body;
  await prisma.securityCode.update({ where: { id: late.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.deepEqual(outcome(await confirm(late.id, lastCode(emon.mobile))), [422, 'otp_expired']);
  const fifth = (await tfa('disable')).body; // ghontar 5-tomo
  const limited = await expect(429, 'RATE_LIMITED', 'POST', '/api/me/2fa/disable', { token: emon.token });
  assert.ok(limited.body.error.retryAfterSeconds > 0);
  log('57: setup, confirm, 5 chesta, meyad, purono batil, ghontar limit');

  /* ------------------------------- 59. sign in ------------------------------ */
  const before = sent(emon.mobile);
  const step = await login(emon);
  assert.equal(step.status, 200, JSON.stringify(step.body));
  keys(step.body, 'twoFactor');
  keys(step.body.twoFactor, 'challengeId phoneHint');
  assert.equal(step.body.twoFactor.phoneHint, `+880 •••• ••${emon.mobile.slice(-2)}`);
  assert.equal(sent(emon.mobile), before + 1);
  assert.equal((await login(emon, CHROME, 'Wrong1234')).body.error.code, 'INVALID_CREDENTIALS');
  assert.equal(sent(emon.mobile), before + 1, 'bhul password-e SMS na');
  const second2fa = (challengeId: string, code: string) =>
    call('POST', '/api/auth/login/2fa', { body: { challengeId, code }, headers: { 'user-agent': CHROME } });
  const { challengeId } = step.body.twoFactor;
  const code = lastCode(emon.mobile);
  const miss = await second2fa(challengeId, wrongCode(code));
  assert.deepEqual([...outcome(miss), miss.body.error.attemptsLeft], [422, 'invalid_otp', 4]);
  const parallel = await Promise.all([second2fa(challengeId, code), second2fa(challengeId, code)]);
  assert.deepEqual(parallel.map((r) => r.status).sort(), [200, 410], 'ek challenge ekbar');
  const tokens = parallel.find((r) => r.status === 200)!.body;
  keys(tokens, 'tokenType accessToken expiresIn refreshToken user');
  assert.equal(tokens.user.twoFactorEnabled, true);
  assert.deepEqual(outcome(await second2fa(randomUUID(), code)), [410, 'challenge_expired']);
  const slow = (await login(emon)).body.twoFactor.challengeId;
  await prisma.securityCode.update({ where: { id: slow }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.deepEqual(outcome(await second2fa(slow, lastCode(emon.mobile))), [410, 'challenge_expired']);
  const burnt = (await login(emon)).body.twoFactor.challengeId;
  const burntCode = lastCode(emon.mobile);
  for (let i = 0; i < 5; i++) await second2fa(burnt, wrongCode(burntCode));
  assert.deepEqual(outcome(await second2fa(burnt, burntCode)), [422, 'otp_expired']);
  codeLimits.loginPerHour = 3;
  assert.deepEqual(outcome(await login(emon)), [429, 'RATE_LIMITED']);
  codeLimits.loginPerHour = 100;
  log('59: challenge, phone hint, ekbar-i, 410/422/429');

  /* ------------------------------- 58. password ----------------------------- */
  const pending = (await login(emon)).body.twoFactor.challengeId;
  const pendingCode = lastCode(emon.mobile);
  const change = (body: object, token = tokens.accessToken) => call('PUT', '/api/me/password', { token, body });
  const wrong = await change({ currentPassword: 'Nope12345', newPassword: 'Another123' });
  assert.deepEqual(outcome(wrong), [422, 'wrong_password']);
  assert.ok(wrong.body.error.fields.currentPassword);
  for (const newPassword of ['short1', 'lettersonly', emon.password]) {
    const r = await change({ currentPassword: emon.password, newPassword });
    assert.deepEqual(outcome(r), [422, 'validation_failed'], newPassword);
    assert.ok(r.body.error.fields.newPassword, JSON.stringify(r.body));
  }
  assert.equal((await change({ currentPassword: emon.password, newPassword: 'Another123' })).status, 204);
  assert.equal((await call('GET', '/api/me', { token: tokens.accessToken })).status, 200, 'ei device login thake');
  assert.equal((await call('GET', '/api/me', { token: emon.token })).status, 401, 'onno session shesh');
  assert.equal((await get('/api/me/devices', tokens.accessToken)).length, 1);
  assert.deepEqual(outcome(await second2fa(pending, pendingCode)), [422, 'otp_expired'], 'purono password-er challenge batil');
  assert.equal((await login(emon)).body.error.code, 'INVALID_CREDENTIALS');
  assert.ok((await login(emon, CHROME, 'Another123')).body.twoFactor);
  assert.equal((await refresh(tokens.refreshToken)).status, 200);
  assert.equal(fifth.id.length > 0, true);
  log('58: wrong_password, fields, ei device thake, baki session bondho');

  console.log('\nPhase 8: closing_soon, company update, statement');

  const run = randomUUID().slice(0, 6);
  const company = await prisma.listedCompany.create({ data: { slug: `news-co-${run}`, name: 'News Co', category: 'clothing' } });
  const makeProduct = (tag: string, endsInMs: number, status: 'live' | 'paused' = 'live') =>
    prisma.listedProduct.create({
      data: {
        slug: `${tag}-${run}`,
        name: `Product ${tag}`,
        companyId: company.id,
        category: 'clothing',
        description: 'test',
        plans: ['high_risk'],
        investorSharePercent: 40,
        minInvestmentCents: 5_000n,
        maxInvestmentCents: 500_000n,
        publishedAt: new Date(Date.now() - DAY),
        campaigns: { create: { status, targetCapCents: 100_000n, startsAt: new Date(Date.now() - DAY), endsAt: new Date(Date.now() + endsInMs) } },
      },
      include: { campaigns: true },
    });
  const soon = await makeProduct('soon', DAY / 2);
  const later = await makeProduct('later', 3 * DAY);
  const held = await makeProduct('held', DAY / 2, 'paused');
  invalidateCatalog();
  const watcher = await person();
  const holder = await person();
  const stranger = await person();
  for (const p of [soon, later, held]) await prisma.watchlistItem.create({ data: { userId: watcher.id, productId: p.id } });
  await prisma.watchlistItem.create({ data: { userId: holder.id, productId: soon.id } });
  await prisma.listedInvestment.create({
    data: {
      userId: holder.id,
      productId: soon.id,
      campaignId: soon.campaigns[0]!.id,
      plan: 'high_risk',
      lockDays: 1,
      amountCents: 10_000n,
      autoRenew: false,
      acceptedRiskAt: new Date(),
      startUnitValue: 100,
      feePercent: 2.5,
      createdAt: new Date(),
      maturesAt: new Date(Date.now() + DAY),
      cancellableUntil: new Date(),
    },
  });
  const typed = (userId: string, type: string) => prisma.notification.findMany({ where: { userId, type } });
  await Promise.all([sendClosingSoon(), sendClosingSoon()]);
  await sendClosingSoon();
  await prisma.campaign.update({ where: { id: soon.campaigns[0]!.id }, data: { endsAt: new Date(Date.now() + DAY / 3) } });
  await sendClosingSoon();
  const warned = await typed(watcher.id, 'closing_soon');
  assert.deepEqual(warned.map((n) => [n.linkKind, n.linkId, n.title]), [['product', soon.slug, 'Product soon closes soon']]);
  assert.deepEqual(await typed(holder.id, 'closing_soon'), [], 'running investment thakle na');
  log('closing_soon: 24 ghontar moddhe, live, watcher, investment nai, ekbar-i');

  const post = (body: object, token = admin, slug = soon.slug) =>
    call('POST', `/api/company/products/${slug}/updates`, { token, body, headers: { 'act-as-company': soon.companyId } });
  const news = { title: 'New shop in Chattogram opens with a longer title than usual here', body: 'We opened a new shop this month.\nSales started well and we will report weekly. '.repeat(3) };
  assert.equal((await post(news, watcher.token)).status, 401);
  assert.ok((await post({ title: 'ok title', body: '<b>bold</b> text here' })).body.error.fields.body);
  assert.ok((await post({ title: 'a', body: news.body })).body.error.fields.title);
  assert.equal((await post(news, admin, 'nope')).status, 404);
  const posted = await post(news);
  assert.equal(posted.status, 201, JSON.stringify(posted.body));
  for (const userId of [watcher.id, holder.id]) {
    const got = await typed(userId, 'company_update');
    assert.deepEqual([got.length, got[0]!.linkId], [1, soon.slug]);
    assert.ok(got[0]!.title.length <= 60 && got[0]!.body.length <= 140 && !got[0]!.body.includes('\n'));
  }
  assert.deepEqual(await typed(stranger.id, 'company_update'), []);
  assert.equal((await get(`/api/products/${soon.slug}/updates`, watcher.token)).data[0].id, posted.body.id);
  log('company_update: investor + watcher, plain text, Updates tab');

  /* ------------------------------- statements ------------------------------- */
  // Hisab: asol flow-wala investor-der (Phase 6-7) statement-er balance = wallet
  const future = new Date(Date.now() + 30 * DAY);
  const investors = await prisma.listedInvestment.findMany({ where: { userId: { not: holder.id } }, distinct: ['userId'], select: { userId: true } });
  assert.ok(investors.length > 5);
  for (const { userId } of investors) {
    const [wallet, txns, investments] = await Promise.all([
      prisma.investorWallet.findUniqueOrThrow({ where: { userId } }),
      prisma.walletTransaction.findMany({ where: { userId } }),
      prisma.listedInvestment.findMany({ where: { userId } }),
    ]);
    const b = balancesAt(future, txns, investments);
    assert.deepEqual([b.available, b.invested], [wallet.availableCents, wallet.inHighRiskCents + wallet.lockedLowRiskCents], userId);
  }

  const sam = await person();
  assert.deepEqual(await get('/api/statements', sam.token), []);
  const thisMonth = new Date();
  const monthAt = (back: number, dayOfMonth: number) => new Date(Date.UTC(thisMonth.getUTCFullYear(), thisMonth.getUTCMonth() - back, dayOfMonth, 12));
  const tx = (type: 'deposit' | 'invest' | 'payout' | 'transaction_fee' | 'withdrawal' | 'network_fee', cents: bigint, at: Date, extra: object = {}) =>
    prisma.walletTransaction.create({
      data: { userId: sam.id, type, status: 'completed', amountCents: cents, reference: `ADJ-${randomUUID()}`, createdAt: at, completedAt: at, ...extra },
    });
  const lastYear = thisMonth.getUTCFullYear() - 1;
  await tx('deposit', 200_000n, new Date(Date.UTC(lastYear, 11, 5)), { asset: 'USDT', network: 'TRC20' });
  const inv = await prisma.listedInvestment.create({
    data: {
      userId: sam.id,
      productId: later.id,
      campaignId: later.campaigns[0]!.id,
      plan: 'high_risk',
      lockDays: 1,
      amountCents: 100_000n,
      status: 'paid_out',
      autoRenew: false,
      acceptedRiskAt: monthAt(1, 3),
      startUnitValue: 100,
      feePercent: 2.5,
      createdAt: monthAt(1, 3),
      maturesAt: monthAt(1, 4),
      cancellableUntil: monthAt(1, 3),
      endUnitValue: 102,
      profitCents: 2_000n,
      transactionFeeCents: 50n,
      payoutCents: 101_950n,
      paidOutAt: monthAt(1, 4),
    },
  });
  await tx('invest', -100_000n, monthAt(1, 3), { investmentId: inv.id });
  await tx('payout', 102_000n, monthAt(1, 4), { investmentId: inv.id });
  await tx('transaction_fee', -50n, monthAt(1, 4), { investmentId: inv.id });
  await tx('withdrawal', -5_000n, monthAt(1, 10), { asset: 'USDT', network: 'TRC20', status: 'pending', completedAt: null });
  // Onek row: ekadhik page
  for (let i = 0; i < 80; i++) await tx('deposit', 2_000n, monthAt(1, 15), { asset: 'USDC', network: 'BEP20' });

  const statements = await get('/api/statements', sam.token);
  keys(statements[0], 'id period kind readyAt');
  const periods = statements.map((s: Json) => s.period);
  const ym = (d: Date) => d.toISOString().slice(0, 7);
  assert.equal(periods[0], ym(monthAt(1, 1)), 'shesh shesh-howa mash age (mash-er 1 tarikh 06:00-er por)');
  assert.ok(periods.includes(`${lastYear}-12`) && periods.includes(String(lastYear)), periods.join());
  assert.ok(!periods.includes(ym(thisMonth)), 'cholti mash na');
  const times = statements.map((s: Json) => Date.parse(s.readyAt));
  assert.deepEqual(times, [...times].sort((a, b) => b - a));
  const month = statements[0];
  assert.equal(month.id, `st_${month.period.replace('-', '_')}`);
  assert.deepEqual(await listPeriods(sam.id, new Date(Date.UTC(lastYear, 11, 31))), [], 'mash shesh na hole nai');

  const link = await get(`/api/statements/${month.id}/download`, sam.token);
  keys(link, 'url expiresAt');
  assert.ok(Math.abs(Date.parse(link.expiresAt) - Date.now() - 300_000) < 10_000);
  const url = new URL(link.url);
  assert.ok(url.pathname.endsWith(`/vestora-statement-${month.period}.pdf`));
  const file = await fetch(base + url.pathname);
  const pdf = Buffer.from(await file.arrayBuffer());
  assert.deepEqual([file.status, file.headers.get('content-type'), file.headers.get('cache-control')], [200, 'application/pdf', 'private, no-store']);
  assert.match(file.headers.get('content-disposition')!, new RegExp(`vestora-statement-${month.period}\\.pdf`));
  const raw = pdf.toString('latin1');
  for (const part of ['%PDF-1.7', '/MarkInfo << /Marked true >>', '/Lang (en)', '/StructTreeRoot', '/DisplayDocTitle true', '/S /TH', '/Title (Vestora statement, ']) {
    assert.ok(raw.includes(part), part);
  }
  assert.ok(pdf.length < 1_000_000);
  // xref-er offset thik
  const xrefAt = Number(raw.slice(raw.lastIndexOf('startxref') + 10).split('\n')[0]);
  assert.ok(raw.slice(xrefAt).startsWith('xref'));
  raw.slice(xrefAt).split('\n').slice(3).forEach((line, i) => {
    if (/ 00000 n /.test(line)) assert.ok(raw.slice(Number(line.slice(0, 10))).startsWith(`${i + 1} 0 obj`), `object ${i + 1}`);
  });
  const text = [...raw.matchAll(/\/FlateDecode \/Length (\d+) >>\nstream\n/g)]
    .map((m) => inflateSync(pdf.subarray(m.index + m[0].length, m.index + m[0].length + Number(m[1]))).toString('latin1'))
    .join('\n');
  for (const part of ['(Opening)', '($1,020.00)', '(-$0.50)', '($2,000.00)', 'Profit $20.00', 'not sent yet', '-$1,000.00', 'USDT on Tron', 'Page 1 of ']) {
    assert.ok(text.includes(part), part);
  }
  assert.ok((raw.match(/\/Type \/Page /g)?.length ?? 0) >= 2, 'ekadhik page');
  if (process.env.E2E_PDF_OUT) await writeFile(process.env.E2E_PDF_OUT, pdf);
  const yearPdf = await buildStatement(sam.id, (await listPeriods(sam.id, new Date())).find((p) => p.kind === 'yearly')!);
  assert.ok(yearPdf.toString('latin1').includes(`/Title (Vestora statement, ${lastYear})`));

  const tampered = url.pathname.replace(/statement-files\/(.)/, (_m, c: string) => `statement-files/${c === 'A' ? 'B' : 'A'}`);
  assert.equal((await fetch(base + tampered)).status, 403);
  const expired = statementToken(sam.id, month.id, Date.now() - 1000);
  assert.equal((await fetch(`${base}/api/statement-files/${expired}/x.pdf`)).status, 403);
  await expect(404, 'not_found', 'GET', `/api/statements/${month.id}/download`, { token: other.token });
  await expect(404, 'not_found', 'GET', `/api/statements/st_${ym(thisMonth).replace('-', '_')}/download`, { token: sam.token });
  await expect(401, 'UNAUTHORIZED', 'GET', '/api/statements');
  log('54, 55: monthly/yearly list, 5 minute link, tagged PDF, hisab = wallet');

  console.log('\nPhase 9: header, compression, rate, wording');

  const screens = [
    '/api/me', '/api/wallet/summary', '/api/notifications/unread-count', '/api/notifications', '/api/home', '/api/products', `/api/products/${soon.slug}`,
    '/api/watchlist', '/api/portfolio/summary', '/api/investments?status=active', '/api/wallet/transactions', '/api/withdrawal-addresses', '/api/kyc',
    '/api/statements', '/api/me/devices', '/api/me/notification-settings', `/api/companies/${company.slug}`,
  ];
  for (const path of screens) {
    const r = await expect(200, null, 'GET', path, { token: watcher.token });
    assert.equal(r.headers.get('cache-control'), 'private, no-store', path);
  }
  for (const encoding of ['br', 'gzip']) {
    const r = await expect(200, null, 'GET', '/api/products?limit=100', { token: watcher.token, headers: { 'accept-encoding': encoding } });
    assert.equal(r.headers.get('content-encoding'), encoding);
  }
  // Ek investor minute-e onek read (pull to refresh): ek-i IP theke 120 ta
  const ip = '10.250.1.1';
  const burst = await Promise.all(Array.from({ length: 120 }, (_, i) => call('GET', screens[i % 3]!, { token: watcher.token, ip })));
  assert.deepEqual([...new Set(burst.map((r) => r.status))], [200]);
  log('private no-store shob login screen-e, br/gzip, ek investor 120 read');

  await cacheDel(`auth:user:${watcher.id}`);
  const every = await prisma.notification.findMany();
  for (const n of every) {
    assert.ok(n.title.length > 0 && n.title.length <= 60, n.title);
    assert.ok(n.body.length <= 140, n.body);
    assert.doesNotMatch(`${n.title} ${n.body}`, /guarantee|risk.?free|<[a-z/]|\d{1,2}:\d{2}/i, `${n.title} | ${n.body}`);
  }
  log(`${every.length} ta notification: length, plain text, somoy/protishruti nai`);
}
