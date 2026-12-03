/**
 * Demo mode-er jinish: DEMO_OTP, password reset (7, 8), refresh limit, test coin, campaign pause/resume,
 * admin message, demo email. `e2e-api.ts` theke call hoy (SHUDHU local database).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

type Json = any;
type Reply = { status: number; headers: Headers; body: Json };
type Opts = { token?: string; body?: unknown; headers?: Record<string, string>; ip?: string };

export type DemoContext = {
  call: (method: string, path: string, opts?: Opts) => Promise<Reply>;
  expect: (status: number, code: string | null, method: string, path: string, opts?: Opts) => Promise<Reply>;
  signUp: () => Promise<{ p: { username: string; mobile: string; password: string }; tokens: Json }>;
  approvedInvestor: (fullName: string) => Promise<{ id: string; token: string; mobile: string }>;
  newPerson: () => { username: string; mobile: string; password: string; confirmPassword: string; role: string };
  admin: string;
};

const log = (m: string) => console.log(`  ✓ ${m}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function demoChecks({ call, expect, signUp, approvedInvestor, newPerson, admin }: DemoContext) {
  const { prisma } = await import('../src/lib/prisma.js');
  const { env } = await import('../src/config/env.js');
  const { logger } = await import('../src/lib/logger.js');
  const { demoOtp, sendOtpSms } = await import('../src/lib/otp.js');
  const { notify } = await import('../src/modules/notifications/service.js');
  const { notifyHooks } = await import('../src/modules/vestora/core/notify.js');
  const { sendPendingEmails } = await import('../src/modules/notifications/email.js');
  const { demoDelays } = await import('../src/modules/investor-wallet/test.js');
  const { testProviderHooks } = await import('../src/modules/investor-wallet/provider.js');
  const { tronAddress } = await import('../src/modules/investor-wallet/chain.js');
  const { invalidateCatalog } = await import('../src/modules/browse/catalog.js');

  const get = async (path: string, token: string) => (await expect(200, null, 'GET', path, { token })).body;
  const codes = new Map<string, string[]>();
  notifyHooks.sms = (phone, code) => void codes.set(phone, [...(codes.get(phone) ?? []), code]);
  const mails: { to: string; subject: string; text: string }[] = [];
  notifyHooks.email = (mail) => void mails.push(mail);
  const lastCode = (mobile: string) => codes.get(mobile)!.at(-1)!;
  const sent = (mobile: string) => codes.get(mobile)?.length ?? 0;
  const wrongCode = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');
  const withKey = (key: string = randomUUID()) => ({ 'idempotency-key': key });
  const person = async () => {
    const u = await signUp();
    return { id: u.tokens.user.id as string, token: u.tokens.accessToken as string, refresh: u.tokens.refreshToken as string, ...u.p };
  };

  console.log('\nDemo: OTP, password reset, refresh limit');

  const website = '10.200.0.1';
  const strangers = await Promise.all(
    Array.from({ length: 75 }, () => call('POST', '/api/auth/refresh', { ip: website, body: { refreshToken: `no-such-token-${randomUUID()}` } })),
  );
  assert.deepEqual([...new Set(strangers.map((r) => r.status))], [401], 'ek website IP-r 75 jon user: keu limit-e na');
  const same = `no-such-token-${randomUUID()}`;
  const repeated = [];
  for (let i = 0; i < 11; i++) repeated.push((await call('POST', '/api/auth/refresh', { ip: website, body: { refreshToken: same } })).status);
  assert.deepEqual([repeated.slice(0, 10).every((s) => s === 401), repeated[10]], [true, 429]);
  log('refresh limit session proti, website-er ek IP-te shob user atke na');

  assert.deepEqual(
    [demoOtp('123456', 'development'), demoOtp('123456', 'test'), demoOtp('123456', 'production'), demoOtp('123456', undefined), demoOtp(undefined, 'development')],
    ['123456', '123456', null, null, null],
  );
  env.DEMO_OTP = '123456';
  try {
    const p = newPerson();
    const reg = await expect(201, null, 'POST', '/api/auth/register', { body: p });
    assert.equal(reg.body.devOtp, '123456');
    const verified = await expect(200, null, 'POST', '/api/auth/otp/verify', { body: { mobile: p.mobile, code: '123456' } });
    const token = verified.body.accessToken as string;
    const setup = await expect(200, null, 'POST', '/api/me/2fa/setup', { token });
    await expect(200, null, 'POST', '/api/me/2fa/confirm', { token, body: { id: setup.body.id, code: '123456' } });
    const challenge = await expect(200, null, 'POST', '/api/auth/login', { body: { username: p.username, password: p.password } });
    await expect(200, null, 'POST', '/api/auth/login/2fa', { body: { challengeId: challenge.body.twoFactor.challengeId, code: '123456' } });
  } finally {
    env.DEMO_OTP = undefined;
  }
  log('DEMO_OTP=123456: sign-up, two-step; production ba NODE_ENV chhara na');

  const lines: string[] = [];
  const original = { info: logger.info, error: logger.error, mode: env.NODE_ENV };
  logger.info = ((m: unknown) => void lines.push(String(m))) as typeof logger.info;
  logger.error = (() => undefined) as typeof logger.error;
  try {
    env.NODE_ENV = 'production';
    await sendOtpSms('+8801700000000', '654321');
    assert.deepEqual(lines, [], 'production log-e code na');
    env.NODE_ENV = 'development';
    await sendOtpSms('+8801700000000', '654321');
    assert.match(lines[0]!, /654321/);
  } finally {
    Object.assign(logger, { info: original.info, error: original.error });
    env.NODE_ENV = original.mode;
  }
  log('OTP: production log-e lekha hoy na, development-e hoy');

  const lost = await person();
  const forgot = (mobile: string) => call('POST', '/api/auth/password/forgot', { body: { mobile } });
  const reset = (body: object) => call('POST', '/api/auth/password/reset', { body });
  assert.equal((await forgot('+8801999999999')).status, 204);
  assert.equal(sent('+8801999999999'), 0);
  assert.equal((await forgot(lost.mobile)).status, 204);
  const code = lastCode(lost.mobile);
  const newPassword = 'Fresh12345';
  const wrong = await reset({ mobile: lost.mobile, code: wrongCode(code), password: newPassword });
  assert.deepEqual([wrong.status, wrong.body.error.code, wrong.body.error.attemptsLeft], [422, 'invalid_otp', 4]);
  const weak = await reset({ mobile: lost.mobile, code, password: 'short' });
  assert.ok(weak.body.error.details.password, JSON.stringify(weak.body));
  assert.equal((await reset({ mobile: '+8801999999999', code, password: newPassword })).body.error.code, 'otp_expired');
  assert.equal((await reset({ mobile: lost.mobile, code, password: newPassword })).status, 204);
  assert.equal((await reset({ mobile: lost.mobile, code, password: newPassword })).body.error.code, 'otp_expired');
  assert.equal((await call('GET', '/api/me', { token: lost.token })).status, 401, 'shob device sign out');
  assert.equal((await call('POST', '/api/auth/refresh', { body: { refreshToken: lost.refresh } })).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { body: { username: lost.username, password: lost.password } })).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { body: { username: lost.username, password: newPassword } })).status, 200);
  assert.ok(mails.some((m) => m.to.startsWith(lost.username) && m.subject === 'Your password was changed'));
  for (let i = 0; i < 4; i++) assert.equal((await forgot(lost.mobile)).status, 204);
  assert.equal((await forgot(lost.mobile)).status, 429);
  const staff = await prisma.user.findFirstOrThrow({ where: { role: 'ADMIN' }, orderBy: { createdAt: 'desc' } });
  await forgot(staff.mobile);
  assert.equal(sent(staff.mobile), 0, 'staff SMS diye reset hoy na');
  log('7, 8: SMS code diye reset, enumeration na, shob device out, limit, staff na');

  console.log('\nDemo: test coin (A105), withdraw shesh kora');

  demoDelays.depositMs = 200;
  const rich = await approvedInvestor('Demo Investor');
  await expect(200, null, 'POST', '/api/admin/test/networks/open', { token: admin });
  const depositUrl = `/api/admin/test/investors/${rich.id}/fake-deposit`;
  const coins = { asset: 'USDT', network: 'BEP20', amountCents: 50_000 };
  await expect(401, 'unauthenticated', 'POST', depositUrl, { token: rich.token, body: coins });
  await expect(404, 'not_found', 'POST', '/api/admin/test/investors/nobody/fake-deposit', { token: admin, body: coins });
  await expect(422, 'validation_failed', 'POST', depositUrl, { token: admin, body: { ...coins, amountCents: 1.5 } });
  const made = await expect(201, null, 'POST', depositUrl, { token: admin, body: coins });
  assert.deepEqual([made.body.status, made.body.amountCents, made.body.crypto.network], ['pending', 50_000, 'BEP20']);
  assert.equal((await get('/api/wallet/summary', rich.token)).pendingCents, 50_000);
  await expect(201, null, 'POST', depositUrl, { token: admin, body: { ...coins, amountCents: 1_999 } });
  await sleep(900);
  const summary = await get('/api/wallet/summary', rich.token);
  assert.deepEqual([summary.availableCents, summary.pendingCents], [50_000, 0], '$20-er kom: failed');
  assert.ok(await prisma.notification.findFirst({ where: { userId: rich.id, type: 'deposit_received' } }));

  const saved = await prisma.withdrawalAddress.create({
    data: { userId: rich.id, label: 'demo', asset: 'USDT', network: 'TRC20', address: tronAddress(Buffer.alloc(20, 21)), confirmedAt: new Date(), readyAt: new Date(Date.now() - 1000) },
  });
  const withdraw = async () => {
    const quote = await get(`/api/wallet/withdrawals/quote?amountCents=5000&addressId=${saved.id}`, rich.token);
    const r = await expect(201, null, 'POST', '/api/wallet/withdrawals', { token: rich.token, headers: withKey(), body: { amountCents: 5000, addressId: saved.id, quoteId: quote.quoteId } });
    await expect(200, null, 'POST', `/api/wallet/withdrawals/${r.body.id}/confirm`, { token: rich.token, body: { code: lastCode(rich.mobile) } });
    return r.body.id as string;
  };
  testProviderHooks.send = undefined;
  const finish = (id: string, body: object = {}) => call('POST', `/api/admin/test/withdrawals/${id}/complete`, { token: admin, body });
  const approve = (id: string) => expect(200, null, 'POST', `/api/admin/withdrawals/${id}/approve`, { token: admin, body: {}, headers: withKey() });
  const paid = await withdraw();
  assert.equal((await finish(paid)).body.error.code, 'not_approved');
  await approve(paid);
  assert.deepEqual((await finish(paid)).body, { id: paid, reviewStatus: 'completed' });
  assert.equal((await finish(paid)).status, 409);
  const sentRow = (await get('/api/wallet/transactions?type=withdrawal', rich.token)).data[0];
  assert.deepEqual([sentRow.status, !!sentRow.crypto.txHash], ['completed', true]);
  const refused = await withdraw();
  await approve(refused);
  assert.equal((await finish(refused, { status: 'failed', reason: 'The network refused it.' })).body.reviewStatus, 'failed');
  assert.equal((await get('/api/wallet/summary', rich.token)).availableCents, 45_000);
  log('A105 pending -> completed, <$20 failed; withdraw approve -> completed / failed (ferot)');

  console.log('\nDemo: campaign pause/resume, admin message, email');

  const run = randomUUID().slice(0, 6);
  const company = await prisma.listedCompany.create({ data: { slug: `demo-co-${run}`, name: 'Demo Co', category: 'clothing' } });
  const start = new Date(Date.now() - 3 * 86_400_000);
  const product = await prisma.listedProduct.create({
    data: {
      slug: `demo-${run}`,
      name: 'Demo shawl',
      companyId: company.id,
      category: 'clothing',
      description: 'test',
      plans: ['high_risk'],
      investorSharePercent: 40,
      minInvestmentCents: 5_000n,
      maxInvestmentCents: 500_000n,
      publishedAt: start,
      campaigns: { create: { status: 'live', targetCapCents: 1_000_000n, startsAt: start, endsAt: new Date(Date.now() + 5 * 86_400_000) } },
      formulas: { create: { effectiveFrom: start } },
    },
    include: { campaigns: true },
  });
  invalidateCatalog();
  const watcher = await person();
  await expect(204, null, 'PUT', `/api/watchlist/${product.slug}`, { token: watcher.token });
  const campaign = (action: 'pause' | 'resume', token = admin, body: object = { reason: 'Factory repair.' }) =>
    call('POST', `/api/company/products/${product.slug}/campaign/${action}`, { token, body, headers: { 'act-as-company': product.companyId } });
  assert.equal((await campaign('pause', watcher.token)).status, 401);
  assert.equal((await campaign('pause', admin, {})).status, 422);
  assert.equal((await campaign('resume')).body.error.code, 'invalid_campaign_status');
  assert.equal((await campaign('pause')).body.campaign.status, 'paused');
  assert.equal((await campaign('pause')).status, 200);
  assert.equal((await get(`/api/products/${product.slug}`, watcher.token)).campaign.status, 'paused');
  const order = { productSlug: product.slug, plan: 'high_risk', lockDays: 1, amountCents: 10_000, autoRenew: false, acceptedRisk: true };
  await expect(409, 'campaign_paused', 'POST', '/api/investments', { token: rich.token, headers: withKey(), body: order });
  assert.equal((await campaign('resume')).body.campaign.status, 'live');
  await expect(201, null, 'POST', '/api/investments', { token: rich.token, headers: withKey(), body: order });
  const resumed = await prisma.notification.findMany({ where: { userId: watcher.id, type: 'campaign_resumed' } });
  assert.deepEqual(resumed.map((n) => [n.linkKind, n.linkId]), [['product', product.slug]]);
  await campaign('pause');
  await prisma.campaign.update({ where: { id: product.campaigns[0]!.id }, data: { endsAt: new Date(Date.now() - 1000) } });
  assert.equal((await campaign('resume')).body.error.code, 'campaign_ended');
  assert.equal((await campaign('pause')).body.error.code, 'invalid_campaign_status');
  log('A42, A43: pause -> invest 409, resume -> campaign_resumed, ended');

  const message = { audience: { type: 'product_watchers', productId: product.slug }, title: 'Factory update', body: 'The factory is open again.', link: { kind: 'product', id: product.slug } };
  const post = (body: object, headers: Record<string, string> = withKey(), token = admin) => call('POST', '/api/admin/messages', { token, body, headers });
  assert.equal((await post(message, withKey(), watcher.token)).status, 401);
  assert.deepEqual((await post({ ...message, dryRun: true })).body, { recipientCount: 1 });
  assert.equal((await post({ ...message, audience: { type: 'product_investors', productId: product.id }, dryRun: true })).body.recipientCount, 1);
  assert.equal((await post({ ...message, audience: { type: 'investors', investorIds: [watcher.id, rich.id, 'nobody'] }, dryRun: true })).body.recipientCount, 2);
  assert.ok((await post({ ...message, audience: { type: 'all' }, dryRun: true })).body.recipientCount > 5);
  for (const bad of [{ title: 'Guaranteed profit' }, { body: '<b>hi</b>' }, { title: 'x'.repeat(61) }, { body: 'x'.repeat(141) }, { link: { kind: 'product' } }, { audience: { type: 'nobody' } }]) {
    const r = await post({ ...message, ...bad });
    assert.equal(r.status, 422, JSON.stringify(bad));
  }
  assert.equal((await post(message, {})).body.error.code, 'IDEMPOTENCY_KEY_REQUIRED');
  const key = randomUUID();
  const first = await post(message, withKey(key));
  assert.deepEqual([first.status, first.body.recipientCount], [201, 1], JSON.stringify(first.body));
  assert.deepEqual((await post(message, withKey(key))).body, first.body);
  assert.equal(await prisma.notification.count({ where: { userId: watcher.id, type: 'platform_message' } }), 1);
  const history = await get('/api/admin/messages?limit=1', admin);
  assert.deepEqual([history.data[0].id, history.data[0].title, history.data[0].recipientCount], [first.body.id, 'Factory update', 1]);
  log('A111: audience, dryRun, wording, ekbar-i pathay, list');

  const mailed = await person();
  await expect(200, null, 'PUT', '/api/me/notification-settings', { token: mailed.token, body: { email: { investments: false, wallet: true, watchlist: true, companyUpdates: true } } });
  for (const type of ['payout', 'deposit_received', 'kyc_approved', 'platform_message'] as const) await notify(prisma, { userId: mailed.id, type, title: `Mail ${type}` });
  mails.length = 0;
  await Promise.all([sendPendingEmails(), sendPendingEmails()]);
  for (let i = 0; i < 5 && (await sendPendingEmails()); i++);
  const mine = mails.filter((m) => m.to.startsWith(mailed.username)).map((m) => m.subject).sort();
  assert.deepEqual(mine, ['Mail deposit_received', 'Mail kyc_approved'], 'switch off, platform_message: na; dubar na');
  mails.length = 0;
  await expect(204, null, 'PUT', '/api/me/password', { token: mailed.token, body: { currentPassword: mailed.password, newPassword: 'Another123' } });
  await sleep(100);
  assert.deepEqual(mails.map((m) => m.subject), ['Your password was changed']);
  log('email (demo): switch mane, security shobsomoy, ekbar-i');
  notifyHooks.email = undefined;
}
