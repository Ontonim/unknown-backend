/**
 * Investor API (`/api`, docs/backend-docs) end-to-end test: Phase 0 (common niyom), 1 (auth, public site),
 * 2 (app shell), 3 (identity check, admin review shoho), 4 (browse), 5 (wallet, NOKOL crypto provider diye),
 * 6 (invest), 7 (portfolio, payout: e2e-invest.ts), 8 (notification, security, statement) ar 9 (e2e-account.ts).
 * SHUDHU local disposable database-e:
 *
 *   DATABASE_URL=postgresql://postgres@localhost:5432/testdb DIRECT_URL=... npm run db:migrate
 *   DATABASE_URL=... DIRECT_URL=... npm run vestora:seed
 *   DATABASE_URL=... DIRECT_URL=... npm run e2e:api
 */
import 'dotenv/config';
// .env-er DEMO_OTP test-e na: test-er code gulo random hote hobe
process.env.DEMO_OTP = '';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { randomInt, randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { accountChecks } from './e2e-account';
import { adminChecks } from './e2e-admin';
import { staffSession } from './staff-session';
import { demoChecks } from './e2e-demo';
import { investChecks } from './e2e-invest';

const dbUrl = process.env.DATABASE_URL ?? '';
if (!dbUrl || /supabase|pooler|amazonaws|neon\.tech/i.test(dbUrl) || !/localhost|127\.0\.0\.1/.test(dbUrl)) {
  console.error('Refusing to run: DATABASE_URL must point to a LOCAL disposable database (localhost).');
  process.exit(1);
}
process.env.NODE_ENV = 'development'; // devOtp lage
process.env.SCHEDULER_ENABLED = 'false';
process.env.TRUST_PROXY_HOPS = '1'; // protita client alada IP (X-Forwarded-For)
process.env.TURNSTILE_SECRET_KEY = '';
process.env.FILES_DIR ||= 'storage';
process.env.CRYPTO_PROVIDER = 'test';
process.env.CRYPTO_WEBHOOK_SECRET = 'e2e-webhook-secret-000000000000000000';

type Json = any;
// doc 02, endpoint 6 (GET /me ar sign-in-er `user` ek-i object)
const USER_KEYS = 'id publicId username mobile role status createdAt kycStatus twoFactorEnabled accountStatus platformNotice actingAs';
const KYC_KEYS = 'status rejection personal address document selfie submittedAt reviewedAt';
const log = (m: string) => console.log(`  ✓ ${m}`);
const keys = (o: object, expected: string) => assert.deepEqual(Object.keys(o).sort(), expected.split(' ').sort());

async function main() {
  const { createApp } = await import('../src/app.js');
  const { prisma } = await import('../src/lib/prisma.js');
  const { authenticate, invalidateAuthUser } = await import('../src/middleware/auth.js');
  const { AppError, errorHandler } = await import('../src/middleware/errors.js');
  const { sendIdempotent } = await import('../src/lib/idempotency.js');
  const { cursorPageQuery, decodeCursor, pageOf } = await import('../src/lib/pagination.js');
  const { cacheDel } = await import('../src/lib/cache.js');
  const { z } = await import('zod');
  const { notify } = await import('../src/modules/notifications/service.js');
  const { hashPassword } = await import('../src/lib/password.js');
  const { seedBrowse } = await import('./seed-browse.js');
  const { invalidateCatalog } = await import('../src/modules/browse/catalog.js');
  const { notifyHooks } = await import('../src/modules/vestora/core/notify.js');
  const { signWebhook, testProviderHooks } = await import('../src/modules/investor-wallet/provider.js');
  const { isValidAddress, tronAddress } = await import('../src/modules/investor-wallet/chain.js');
  const { walletLimits } = await import('../src/modules/investor-wallet/core.js');

  const listen = async (handler: http.RequestListener) => {
    const server = http.createServer(handler);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  };
  const main_ = await listen(createApp());

  // Idempotency-r nijer route: "taka move" er jaygay audit_logs-e ekta row
  const run = randomUUID().slice(0, 8);
  const probe = express();
  probe.use(express.json());
  probe.post('/probe', authenticate, async (req, res) => {
    await sendIdempotent(req, res, async (tx) => {
      const row = await tx.auditLog.create({ data: { action: `PROBE_${run}`, entity: 'Probe', meta: req.body } });
      if (req.body.fail) throw new AppError(422, 'INSUFFICIENT_FUNDS', 'Not enough.');
      if (req.body.clash) await tx.vCounter.createMany({ data: [{ key: `c${run}` }] }).then(() => tx.vCounter.create({ data: { key: `c${run}` } }));
      return { status: 201, body: { id: row.id, at: row.createdAt } };
    });
  });
  probe.use(errorHandler);
  const probeServer = await listen(probe);

  let ipSeq = 0;
  const newIp = () => `10.${randomInt(1, 250)}.${randomInt(1, 250)}.${(ipSeq++ % 250) + 1}`;

  async function call(method: string, path: string, opts: { token?: string; body?: unknown; raw?: string; ip?: string; headers?: Record<string, string>; base?: string } = {}) {
    const body = opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body));
    const r = await fetch((opts.base ?? main_.base) + path, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': opts.ip ?? newIp(),
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(path.startsWith('/api/admin/') ? { 'step-up-token': 'test-step-up' } : {}),
        ...opts.headers,
      },
      body,
    });
    const text = await r.text();
    const parsed = (text ? JSON.parse(text) : null) as Json;
    wording(parsed?.error, `${method} ${path}`);
    return { status: r.status, headers: r.headers, body: parsed };
  }
  /** Doc 09, section 6: ei test-er prottek error message investor porte parbe */
  function wording(error: Json, where: string) {
    if (!error) return;
    const texts: string[] = [error.message, ...Object.values(error.fields ?? {}), ...Object.values(error.details ?? {}).flat()] as string[];
    for (const text of texts) {
      assert.equal(typeof text, 'string', `${where}: ${JSON.stringify(error)}`);
      assert.ok(text.length > 0 && text.length <= 140, `${where}: message is ${text.length} characters: ${text}`);
      assert.doesNotMatch(text, /guaranteed|risk.?free|<\/?[a-z]|prisma|SELECT |DATABASE_URL/i, `${where}: ${text}`);
    }
  }
  const expect = async (status: number, code: string | null, ...args: Parameters<typeof call>) => {
    const r = await call(...args);
    const got = `${args[0]} ${args[1]} -> ${r.status} ${JSON.stringify(r.body)}`;
    assert.equal(r.status, status, got);
    if (code) assert.equal(r.body?.error?.code, code, got);
    return r;
  };

  const password = 'Passw0rd!x';
  const newPerson = () => {
    const n = String(randomInt(10_000_000, 99_999_999));
    return { username: `u${n}`, mobile: `+88017${n}`, password, confirmPassword: password, role: 'USER' };
  };
  const register = async (p = newPerson(), ip?: string) => ({ p, r: await expect(201, null, 'POST', '/api/auth/register', { body: p, ip }) });
  const wrongCode = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');
  const signUp = async () => {
    const { p, r } = await register();
    const v = await expect(200, null, 'POST', '/api/auth/otp/verify', { body: { mobile: p.mobile, code: r.body.devOtp } });
    return { p, tokens: v.body };
  };
  const ageOtp = (mobile: string, seconds: number) =>
    prisma.$executeRaw`UPDATE otp_codes SET "createdAt" = "createdAt" - make_interval(secs => ${seconds}::int)
                       WHERE "userId" = (SELECT id FROM users WHERE mobile = ${mobile})`;

  console.log('\nPhase 0: common niyom');

  const bad = await expect(422, 'VALIDATION_FAILED', 'POST', '/api/auth/register', { body: {} });
  assert.deepEqual(bad.body.error.details.mobile, ['Enter your mobile number.']);
  assert.ok(bad.body.error.details.username && bad.body.error.details.password);
  const mismatch = await expect(422, 'VALIDATION_FAILED', 'POST', '/api/auth/register', { body: { ...newPerson(), confirmPassword: 'x' } });
  assert.deepEqual(Object.keys(mismatch.body.error.details), ['confirmPassword']);
  await expect(400, 'BAD_JSON', 'POST', '/api/auth/login', { raw: '{' });
  await expect(413, 'PAYLOAD_TOO_LARGE', 'POST', '/api/auth/login', { body: { username: 'x'.repeat(200_000) } });
  await expect(404, 'NOT_FOUND', 'GET', '/api/nope');
  log('error shape: 422 VALIDATION_FAILED + details, bad JSON, too large, 404');

  const rows = [1, 2, 3].map((id) => ({ id }));
  const first = pageOf(rows, 2, (r) => ({ id: r.id }));
  assert.equal(first.data.length, 2);
  assert.deepEqual(decodeCursor(first.nextCursor!, z.object({ id: z.number() })), { id: 2 });
  assert.equal(pageOf(rows, 3, (r) => r).nextCursor, null);
  assert.deepEqual(pageOf([], 3, (r) => r as object), { data: [], nextCursor: null });
  for (const broken of ['!!!', Buffer.from('{"id":"x"}').toString('base64url')]) {
    assert.throws(() => decodeCursor(broken, z.object({ id: z.number() })), (e: Json) => e.status === 400 && e.code === 'INVALID_CURSOR');
  }
  assert.deepEqual(cursorPageQuery.parse({ cursor: '', limit: '' }), { cursor: undefined, limit: 20 });
  assert.throws(() => cursorPageQuery.parse({ limit: '101' }));
  log('pagination: { data, nextCursor }, default 20, max 100, invalid cursor');

  const a = await signUp();
  const b = await signUp();
  const probeCall = (token: string | undefined, key: string | undefined, body: object) =>
    call('POST', '/probe', { base: probeServer.base, token, body, headers: key ? { 'idempotency-key': key } : {} });
  const probeCount = () => prisma.auditLog.count({ where: { action: `PROBE_${run}` } });
  const at = a.tokens.accessToken as string;

  assert.equal((await probeCall(undefined, randomUUID(), {})).status, 401);
  for (const key of [undefined, 'not-a-uuid']) assert.equal((await probeCall(at, key, {})).body.error.code, 'IDEMPOTENCY_KEY_REQUIRED');
  const key = randomUUID();
  const one = await probeCall(at, key, { amountCents: 5, note: 'n' });
  const again = await probeCall(at, key.toUpperCase(), { note: 'n', amountCents: 5 }); // key order ar case alada
  assert.equal(one.status, 201);
  assert.equal(again.status, 201);
  assert.deepEqual(again.body, one.body);
  assert.equal(await probeCount(), 1);
  assert.equal((await probeCall(at, key, { amountCents: 6, note: 'n' })).body.error.code, 'IDEMPOTENCY_KEY_REUSED');
  assert.equal((await probeCall(b.tokens.accessToken, key, { amountCents: 5, note: 'n' })).status, 201); // onno user, alada
  assert.equal(await probeCount(), 2);

  const failKey = randomUUID();
  assert.equal((await probeCall(at, failKey, { fail: true })).body.error.code, 'INSUFFICIENT_FUNDS');
  assert.equal(await probeCount(), 2); // rollback
  assert.equal((await probeCall(at, failKey, { fail: false })).status, 201); // fail hole key atke thake na
  assert.equal(await probeCount(), 3);

  const parallelKey = randomUUID();
  const parallel = await Promise.all(Array.from({ length: 8 }, () => probeCall(at, parallelKey, { amountCents: 1 })));
  assert.deepEqual([...new Set(parallel.map((r) => r.status))], [201], JSON.stringify(parallel.map((r) => r.body)));
  assert.equal(new Set(parallel.map((r) => r.body.id)).size, 1);
  assert.equal(await probeCount(), 4);
  const clash = await probeCall(at, randomUUID(), { clash: true }); // kaj-er nijer unique error replay hishebe gole na
  assert.equal(clash.status, 409);
  assert.equal(await probeCount(), 4);
  log('idempotency: replay, reuse reject, per user, rollback, 8 parallel = 1 bar, unique error');

  const me = await expect(200, null, 'GET', '/api/me', { token: at });
  assert.equal(me.headers.get('cache-control'), 'private, no-store');
  assert.equal(me.body.kycStatus, 'not_started');
  assert.equal(me.body.twoFactorEnabled, false);
  assert.equal((await expect(401, 'UNAUTHORIZED', 'GET', '/api/me')).headers.get('cache-control'), 'private, no-store');
  log('login-wala route: private, no-store');

  console.log('\nPhase 1: auth (endpoint 1-5a)');

  const { p, r: reg } = await register();
  assert.equal(reg.headers.get('cache-control'), 'private, no-store');
  assert.match(reg.body.devOtp, /^\d{6}$/);
  assert.match(reg.body.publicId, /^\d{10}$/);
  assert.equal(reg.body.mobile, `+880${'*'.repeat(7)}${p.mobile.slice(-3)}`);
  assert.equal(reg.body.otpExpiresInSec, 300);
  assert.equal(reg.body.resendAfterSec, 60);
  await expect(403, 'OTP_REQUIRED', 'POST', '/api/auth/login', { body: { username: p.username, password } });

  for (const left of [4, 3, 2, 1, 0]) {
    const w = await expect(422, 'INVALID_OTP', 'POST', '/api/auth/otp/verify', { body: { mobile: p.mobile, code: wrongCode(reg.body.devOtp) } });
    assert.equal(w.body.error.attemptsLeft, left);
  }
  const locked = await expect(429, 'RATE_LIMITED', 'POST', '/api/auth/otp/verify', { body: { mobile: p.mobile, code: reg.body.devOtp } });
  assert.ok(locked.body.error.retryAfterSeconds >= 1 && locked.body.error.retryAfterSeconds <= 60);
  assert.equal(locked.headers.get('retry-after'), String(locked.body.error.retryAfterSeconds));

  const cool = await expect(429, 'RATE_LIMITED', 'POST', '/api/auth/otp/resend', { body: { mobile: p.mobile } });
  assert.ok(cool.body.error.retryAfterSeconds <= 60);
  await ageOtp(p.mobile, 61);
  const resent = await expect(200, null, 'POST', '/api/auth/otp/resend', { body: { mobile: p.mobile } });
  assert.match(resent.body.devOtp, /^\d{6}$/);

  await prisma.otpCode.updateMany({ where: { user: { mobile: p.mobile }, consumedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
  await expect(422, 'OTP_EXPIRED', 'POST', '/api/auth/otp/verify', { body: { mobile: p.mobile, code: resent.body.devOtp } });

  // Ek ghonta-y 5 ta code
  for (let i = 0; i < 3; i++) {
    await ageOtp(p.mobile, 61);
    await expect(200, null, 'POST', '/api/auth/otp/resend', { body: { mobile: p.mobile } });
  }
  await ageOtp(p.mobile, 61);
  const hourly = await expect(429, 'RATE_LIMITED', 'POST', '/api/auth/otp/resend', { body: { mobile: p.mobile } });
  assert.ok(hourly.body.error.retryAfterSeconds > 60 && hourly.body.error.retryAfterSeconds <= 3600, JSON.stringify(hourly.body));
  log('register, wrong code (attemptsLeft), lock, resend cooldown + hourly limit, expired');

  // Abar register (ek-i username + mobile) = notun code
  const re = await register(p);
  const verified = await expect(200, null, 'POST', '/api/auth/otp/verify', { body: { mobile: p.mobile, code: re.r.body.devOtp } });
  keys(verified.body, 'tokenType accessToken expiresIn refreshToken user');
  assert.equal(verified.body.expiresIn, 900);
  keys(verified.body.user, USER_KEYS);
  assert.equal(verified.body.user.status, 'ACTIVE');
  await expect(404, 'REGISTRATION_NOT_FOUND', 'POST', '/api/auth/otp/verify', { body: { mobile: p.mobile, code: re.r.body.devOtp } });
  await expect(404, 'REGISTRATION_NOT_FOUND', 'POST', '/api/auth/otp/verify', { body: { mobile: newPerson().mobile, code: '123456' } });
  for (const mobile of [p.mobile, newPerson().mobile]) {
    const quiet = await expect(200, null, 'POST', '/api/auth/otp/resend', { body: { mobile } });
    assert.deepEqual([quiet.body.otpExpiresInSec, quiet.body.resendAfterSec, quiet.body.devOtp], [300, 60, null]);
  }
  await expect(409, 'USERNAME_TAKEN', 'POST', '/api/auth/register', { body: { ...newPerson(), username: p.username } });
  await expect(409, 'MOBILE_TAKEN', 'POST', '/api/auth/register', { body: { ...newPerson(), mobile: p.mobile } });

  const flood = newPerson();
  for (let i = 0; i < 5; i++) await register(flood);
  await expect(429, 'RATE_LIMITED', 'POST', '/api/auth/register', { body: { ...flood, mobile: flood.mobile.replace('+880', '0') } });
  log('verify -> TokenResponse, registration_not_found, taken, proti number-e register limit');

  // Ek shathe 20 ta bhul guess: 5 tar beshi code compare hoy na
  const target = await register();
  const guesses = await Promise.all(
    Array.from({ length: 20 }, () => call('POST', '/api/auth/otp/verify', { body: { mobile: target.p.mobile, code: wrongCode(target.r.body.devOtp) } })),
  );
  assert.equal(guesses.filter((g) => g.body.error.code === 'INVALID_OTP').length, 5, JSON.stringify(guesses.map((g) => g.body.error.code)));
  assert.equal(guesses.filter((g) => g.body.error.code === 'RATE_LIMITED').length, 15);
  log('parallel OTP guess: thik 5 ta');

  const login = (body: object, ip?: string) => call('POST', '/api/auth/login', { body, ip });
  const wrongPw = await login({ username: p.username, password: 'nope12345', role: 'USER' });
  const noUser = await login({ username: 'nobody_here', password, role: 'USER' });
  const wrongRole = await login({ username: p.username, password, role: 'ADMIN' });
  for (const x of [wrongPw, noUser, wrongRole]) {
    assert.equal(x.status, 401);
    assert.deepEqual(x.body, wrongPw.body);
    assert.equal(x.body.error.code, 'INVALID_CREDENTIALS');
  }
  const session = (await login({ username: p.username.toUpperCase(), password, role: 'USER' })).body;
  assert.equal(session.user.username, p.username);

  // Mobile number diye-o login: +88017…, 017… (local), ar purono `username` field-e number
  const local = p.mobile.replace(/^\+88/, '');
  for (const body of [{ identifier: p.mobile }, { identifier: local }, { identifier: ` ${local.slice(0, 5)}-${local.slice(5)} ` }, { username: local }]) {
    const viaMobile = await login({ ...body, password, role: 'USER' });
    assert.equal(viaMobile.status, 200, JSON.stringify(viaMobile.body));
    assert.equal(viaMobile.body.user.username, p.username);
  }
  assert.equal((await login({ identifier: p.username, password, role: 'USER' })).body.user.username, p.username);
  const wrongPwMobile = await login({ identifier: local, password: 'nope12345', role: 'USER' });
  assert.equal(wrongPwMobile.status, 401);
  assert.deepEqual(wrongPwMobile.body, wrongPw.body, 'mobile-e bhul password-o ek-i answer');
  assert.deepEqual((await login({ identifier: '01999999999', password, role: 'USER' })).body, wrongPw.body, 'ojana number-e ek-i answer');
  await expect(422, null, 'POST', '/api/auth/login', { body: { password } });
  log('login: username ba mobile (+88/local/space-dash), ek-i bhul answer');

  const rotated = await expect(200, null, 'POST', '/api/auth/refresh', { body: { refreshToken: session.refreshToken } });
  assert.notEqual(rotated.body.refreshToken, session.refreshToken);
  assert.equal(rotated.body.user.kycStatus, 'not_started');
  await expect(401, 'REFRESH_REUSED', 'POST', '/api/auth/refresh', { body: { refreshToken: session.refreshToken } });
  await expect(401, null, 'POST', '/api/auth/refresh', { body: { refreshToken: rotated.body.refreshToken } });
  for (const body of [{ refreshToken: 'short' }, {}]) await expect(401, 'REFRESH_INVALID', 'POST', '/api/auth/refresh', { body });
  const out = (await login({ username: p.username, password })).body;
  await expect(204, null, 'POST', '/api/auth/logout', { token: out.accessToken, body: { refreshToken: out.refreshToken } });
  await expect(401, null, 'POST', '/api/auth/refresh', { body: { refreshToken: out.refreshToken } });

  await prisma.user.update({ where: { username: p.username }, data: { status: 'SUSPENDED' } });
  assert.equal((await login({ username: p.username, password })).body.error.code, 'ACCOUNT_SUSPENDED');

  const ip = newIp();
  let limited = await login({ username: 'brute_me', password }, ip);
  for (let i = 0; i < 10; i++) limited = await login({ username: 'brute_me', password }, ip);
  assert.equal(limited.status, 429);
  assert.ok(limited.body.error.retryAfterSeconds >= 1);
  log('login, refresh rotation + reuse, logout, suspended, rate limit');

  console.log('\nPhase 1: public site (endpoint 9-15)');
  await cacheDel('vs:catalog', 'vs:live');

  const CARD = 'slug name initials logoUrl sector city country summary instrument projectedReturn termMonths minInvestmentCents targetRaiseCents raisedCents investorCount risk status opensAt closesAt';
  const list = await expect(200, null, 'GET', '/api/opportunities?status=open&sort=closing&limit=2');
  keys(list.body, 'summary data nextCursor');
  keys(list.body.summary, 'openCount targetTotalCents raisedTotalCents investorCount');
  assert.equal(list.body.data.length, 2, 'age `npm run vestora:seed` chalao');
  keys(list.body.data[0], CARD);
  const next = await expect(200, null, 'GET', `/api/opportunities?status=open&sort=closing&limit=2&cursor=${list.body.nextCursor}`);
  assert.ok(!list.body.data.some((d: Json) => d.slug === next.body.data[0].slug));
  await expect(422, 'validation_failed', 'GET', '/api/opportunities?cursor=broken');

  const slug = 'northwind-agritech';
  const anon = await expect(200, null, 'GET', `/api/opportunities/${slug}`);
  keys(anon.body, `${CARD} founded employees overview highlights risks useOfFunds financials quarterlyRevenue diligence documents`);
  assert.ok(anon.body.documents.length > 0 && anon.body.documents.every((d: Json) => d.locked === true));
  assert.equal((await expect(200, null, 'GET', `/api/opportunities/${slug}`, { token: 'garbage' })).body.documents[0].locked, true);
  await expect(404, 'not_found', 'GET', '/api/opportunities/no-such-slug');

  const investor = await signUp();
  const it = investor.tokens.accessToken as string;
  const docPath = `/api/opportunities/${slug}/documents/${anon.body.documents[0].id}`;
  await expect(401, 'UNAUTHORIZED', 'GET', docPath);
  await expect(401, 'TOKEN_INVALID', 'GET', docPath, { token: 'garbage' });
  await expect(403, 'kyc_required', 'GET', docPath, { token: it });
  await prisma.user.update({ where: { id: investor.tokens.user.id }, data: { kycStatus: 'approved' } });
  await invalidateAuthUser(investor.tokens.user.id);
  assert.equal((await expect(200, null, 'GET', `/api/opportunities/${slug}`, { token: it })).body.documents[0].locked, false);
  const link = await expect(200, null, 'GET', docPath, { token: it });
  keys(link.body, 'url expiresAt');
  assert.equal(link.headers.get('cache-control'), 'private, no-store');
  const signed = new URL(link.body.url);
  assert.equal((await fetch(main_.base + signed.pathname + signed.search)).status, 200);
  assert.equal(await prisma.auditLog.count({ where: { action: 'VESTORA_DOCUMENT_ACCESS', actorId: investor.tokens.user.id } }), 1);
  log('9-11: list, cursor, detail locked/unlocked, Bearer + KYC data room, signed download');

  const live = await expect(200, null, 'GET', '/api/live');
  assert.equal(live.headers.get('cache-control'), 'public, max-age=5');
  keys(live.body, 'updatedAt committedTodayCents investorsToday flow nextClosing events');
  assert.ok(live.body.events.length > 0);
  for (const event of live.body.events) keys(event, 'id type at investorCity amountCents text opportunity');
  const stats = await expect(200, null, 'GET', '/api/stats');
  keys(stats.body, 'asOf raisedTotalCents companiesFunded verifiedInvestors countries medianDaysOpen diligence');
  keys(stats.body.diligence, 'periodMonths funnel declineReasons');
  const platform = await expect(200, null, 'GET', '/api/platform');
  keys(platform.body, 'feePercentOfProfit currency legalName regulator licenceNumber escrowBank auditor supportEmail supportHours');
  assert.equal((await fetch(`${main_.base}/live`)).status, 200); // purono liveness probe
  log('12-14: live (null field shoho), stats, platform');

  const reg2 = `E2E-${run}`;
  const application = {
    company: { name: 'SunHarvest Ltd', country: 'BD', registrationNumber: reg2, website: null, sector: 'energy', annualRevenueBand: '1m_5m', raiseBand: '250k_1m' },
    contact: { fullName: 'Nadia Karim', jobTitle: 'CEO', email: `nadia-${run}@sunharvest.example`, phone: '+8801712345678' },
    confirmedAuthorised: true,
    acceptedTerms: true,
  };
  const applied = await expect(201, null, 'POST', '/api/companies/applications', { body: application });
  keys(applied.body, 'applicationId reference status');
  assert.equal(applied.body.status, 'received');
  await expect(409, 'duplicate_application', 'POST', '/api/companies/applications', { body: application });
  const invalid = await expect(422, 'validation_failed', 'POST', '/api/companies/applications', { body: { ...application, acceptedTerms: false } });
  assert.ok(invalid.body.error.fields.acceptedTerms);
  const fromOneIp = newIp();
  let capped = invalid;
  for (let i = 0; i < 6; i++) capped = await call('POST', '/api/companies/applications', { body: {}, ip: fromOneIp });
  assert.equal(capped.status, 429);
  assert.equal(capped.body.error.code, 'rate_limited');
  log('15: company application, duplicate, validation, rate limit');

  console.log('\nPhase 2: app shell (endpoint 6, 16, 17)');

  const shell = await signUp();
  const st = shell.tokens.accessToken as string;
  const shellId = shell.tokens.user.id as string;
  const myself = await expect(200, null, 'GET', '/api/me', { token: st });
  keys(myself.body, `${USER_KEYS} mobileVerifiedAt lastLoginAt`);
  for (const k of USER_KEYS.split(' ')) assert.deepEqual(myself.body[k], shell.tokens.user[k], k);
  assert.deepEqual([myself.body.accountStatus, myself.body.platformNotice, myself.body.actingAs], ['active', null, null]);
  await prisma.user.update({ where: { id: shellId }, data: { accountStatus: 'frozen' } });
  assert.equal((await expect(200, null, 'GET', '/api/me', { token: st })).body.accountStatus, 'frozen');
  log('6: /me = sign-in user, accountStatus, platformNotice, actingAs');

  const zero = await expect(200, null, 'GET', '/api/wallet/summary', { token: st });
  assert.equal(zero.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(zero.body, {
    currency: 'USD', totalCents: 0, availableCents: 0, lockedLowRiskCents: 0, inHighRiskCents: 0,
    pendingCents: 0, unwithdrawnProfitCents: 0, nextUnlockAt: null, nextPayoutAt: null,
  });
  // Purono BDT wallet-er taka USD balance-e ashe na
  await prisma.wallet.upsert({ where: { userId: shellId }, create: { userId: shellId, available: 99_900n }, update: { available: 99_900n } });
  assert.equal((await expect(200, null, 'GET', '/api/wallet/summary', { token: st })).body.totalCents, 0);
  await prisma.investorWallet.create({
    data: { userId: shellId, availableCents: 65_000n, lockedLowRiskCents: 400_000n, inHighRiskCents: 163_240n, pendingCents: 20_000n, unwithdrawnProfitCents: 1_990n },
  });
  const money = await expect(200, null, 'GET', '/api/wallet/summary', { token: st });
  assert.equal(money.body.totalCents, 648_240); // doc 02-er example
  assert.equal(money.body.unwithdrawnProfitCents, 1990);
  await assert.rejects(prisma.investorWallet.update({ where: { userId: shellId }, data: { availableCents: -1n } }));
  await expect(401, 'UNAUTHORIZED', 'GET', '/api/wallet/summary');
  log('16: USD summary (total = 4 ongsho), BDT wallet alada, negative balance DB-te atke');

  const other = await signUp();
  await expect(200, null, 'GET', '/api/notifications/unread-count', { token: st }).then((r) => assert.deepEqual(r.body, { count: 0 }));
  const first_ = await notify(prisma, { userId: shellId, type: 'platform_message', title: 'x'.repeat(90), body: 'y'.repeat(200), link: { kind: 'product', id: 'bad id!' } });
  assert.deepEqual([first_!.title.length, first_!.body.length, first_!.linkKind, first_!.linkId], [60, 140, 'none', null]);
  await notify(prisma, { userId: shellId, type: 'platform_message', title: 'Two' });
  assert.deepEqual((await expect(200, null, 'GET', '/api/notifications/unread-count', { token: st })).body, { count: 2 });
  assert.deepEqual((await expect(200, null, 'GET', '/api/notifications/unread-count', { token: other.tokens.accessToken })).body, { count: 0 });
  await prisma.notification.update({ where: { id: first_!.id }, data: { readAt: new Date() } });
  assert.deepEqual((await expect(200, null, 'GET', '/api/notifications/unread-count', { token: st })).body, { count: 1 });
  log('17: unread count (nijer, read bad)');

  const company = newPerson();
  const cr = await expect(201, null, 'POST', '/api/auth/register', { body: { ...company, role: 'COMPANY' } });
  const ct = (await expect(200, null, 'POST', '/api/auth/otp/verify', { body: { mobile: company.mobile, code: cr.body.devOtp } })).body.accessToken as string;
  for (const path of ['/api/wallet/summary', '/api/notifications/unread-count', '/api/kyc']) await expect(403, 'FORBIDDEN', 'GET', path, { token: ct });
  log('investor route shudhu USER-er');

  console.log('\nPhase 3: identity check (endpoint 18-23, admin A75-A78)');

  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(50)]);
  const webp = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBPVP8 '), Buffer.alloc(50)]);
  const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic\0\0\0\0mif1heic'), Buffer.alloc(50)]);
  const avif = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypavif\0\0\0\0mif1avif'), Buffer.alloc(50)]);
  const sized = (bytes: number) => Buffer.concat([jpg.subarray(0, 4), Buffer.alloc(bytes - 4)]);
  async function upload(token: string, path: string, fields: Record<string, string | Buffer>) {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) {
      if (typeof value === 'string') form.append(name, value);
      else form.append(name, new Blob([new Uint8Array(value)], { type: 'image/jpeg' }), `${name}.jpg`);
    }
    const r = await fetch(main_.base + path, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'x-forwarded-for': newIp() }, body: form });
    return { status: r.status, body: (await r.json()) as Json };
  }
  const filesOf = (userId: string) => {
    const dir = path.join(process.env.FILES_DIR!, 'kyc', userId);
    return existsSync(dir) ? readdirSync(dir).length : 0;
  };

  const k = await signUp();
  const kt = k.tokens.accessToken as string;
  const kid = k.tokens.user.id as string;
  const empty = await expect(200, null, 'GET', '/api/kyc', { token: kt });
  assert.deepEqual(empty.body, { status: 'not_started', rejection: null, personal: null, address: null, document: null, selfie: null, submittedAt: null, reviewedAt: null });
  await expect(401, 'UNAUTHORIZED', 'GET', '/api/kyc');
  await expect(422, 'kyc_incomplete', 'POST', '/api/kyc/submit', { token: kt });

  const personal = { fullName: 'Amina Rahman', dateOfBirth: '1990-04-21', nationality: 'BD' };
  const address = { line1: '12 Lake Road', line2: null, city: 'Dhaka', postcode: '1212', country: 'BD' };
  const none = await expect(422, 'validation_failed', 'PUT', '/api/kyc/personal', { token: kt, body: {} });
  keys(none.body.error.fields, 'fullName dateOfBirth nationality');
  const years = (n: number, extraDays = 0) => {
    const d = new Date();
    d.setUTCFullYear(d.getUTCFullYear() - n);
    d.setUTCDate(d.getUTCDate() + extraDays);
    return d.toISOString().slice(0, 10);
  };
  for (const dateOfBirth of [years(17), years(18, 1), '2001-02-30', '21-04-1990', '1899-12-31']) {
    const r = await expect(422, 'validation_failed', 'PUT', '/api/kyc/personal', { token: kt, body: { ...personal, dateOfBirth } });
    assert.ok(r.body.error.fields.dateOfBirth, dateOfBirth);
  }
  await expect(200, null, 'PUT', '/api/kyc/personal', { token: kt, body: { ...personal, dateOfBirth: years(18) } });
  const savedPersonal = await expect(200, null, 'PUT', '/api/kyc/personal', { token: kt, body: personal });
  keys(savedPersonal.body, KYC_KEYS);
  assert.deepEqual(savedPersonal.body.personal, personal);
  const badAddress = await expect(422, 'validation_failed', 'PUT', '/api/kyc/address', { token: kt, body: { ...address, line1: '', country: 'XX' } });
  keys(badAddress.body.error.fields, 'line1 country');
  const savedAddress = await expect(200, null, 'PUT', '/api/kyc/address', { token: kt, body: { ...address, line2: '  ' } });
  assert.deepEqual(savedAddress.body.address, address);
  log('18-20: empty state, validation fields, 18+, line2 null');

  const expectUpload = async (status: number, code: string | null, field: string | null, p: string, fields: Record<string, string | Buffer>) => {
    const r = await upload(kt, p, fields);
    const got = `${p} -> ${r.status} ${JSON.stringify(r.body)}`;
    assert.equal(r.status, status, got);
    if (code) assert.equal(r.body.error.code, code, got);
    if (field) assert.ok(r.body.error.fields[field], got);
    return r;
  };
  await expectUpload(422, 'validation_failed', 'type', '/api/kyc/document', { type: 'visa', front: jpg });
  await expectUpload(422, 'validation_failed', 'front', '/api/kyc/document', { type: 'passport' });
  await expectUpload(422, 'validation_failed', 'back', '/api/kyc/document', { type: 'national_id', front: jpg });
  await expectUpload(422, 'file_type_not_allowed', 'front', '/api/kyc/document', { type: 'passport', front: Buffer.from('%PDF-1.7 hello') });
  await expectUpload(422, 'file_type_not_allowed', 'back', '/api/kyc/document', { type: 'national_id', front: jpg, back: avif });
  await expectUpload(413, 'file_too_large', 'front', '/api/kyc/document', { type: 'passport', front: sized(10 * 1024 * 1024 + 1) });
  await expectUpload(413, 'file_too_large', 'front', '/api/kyc/document', { type: 'national_id', front: sized(11 * 1024 * 1024), back: sized(11 * 1024 * 1024) });
  await expectUpload(413, 'file_too_large', 'selfie', '/api/kyc/selfie', { selfie: sized(10 * 1024 * 1024 + 1) });
  await expectUpload(422, 'validation_failed', 'selfie', '/api/kyc/selfie', {});
  await expect(422, 'validation_failed', 'POST', '/api/kyc/selfie', { token: kt, body: {} });
  assert.equal(filesOf(kid), 0, 'bhul upload-e kono file thake na');

  const two = await expectUpload(200, null, null, '/api/kyc/document', { type: 'national_id', front: sized(10 * 1024 * 1024), back: png });
  assert.equal(two.body.document.type, 'national_id');
  keys(two.body.document, 'type uploadedAt');
  assert.equal(filesOf(kid), 2);
  await expectUpload(200, null, null, '/api/kyc/document', { type: 'passport', front: heic });
  assert.equal(filesOf(kid), 1, 'purono photo muche');
  const withSelfie = await expectUpload(200, null, null, '/api/kyc/selfie', { selfie: webp });
  keys(withSelfie.body.selfie, 'uploadedAt');
  assert.ok(!JSON.stringify(withSelfie.body).includes('kyc/'), 'photo/key ferot jay na');
  assert.equal(filesOf(kid), 2);
  log('21-22: type/size error field-e, JPEG PNG WebP HEIC, purono file muche');

  await expect(422, 'validation_failed', 'POST', '/api/kyc/submit', { token: kt, body: { returnProductSlug: 'bad slug!' } });
  const submits = await Promise.all(Array.from({ length: 5 }, () => call('POST', '/api/kyc/submit', { token: kt, body: { returnProductSlug: 'dhaka-tea-co-premium-blend' } })));
  assert.deepEqual(submits.map((r) => r.status).sort(), [200, 409, 409, 409, 409], JSON.stringify(submits.map((r) => r.body)));
  const pending = submits.find((r) => r.status === 200)!.body;
  assert.equal(pending.status, 'pending');
  assert.ok(pending.submittedAt && pending.reviewedAt === null);
  assert.equal((await expect(200, null, 'GET', '/api/me', { token: kt })).body.kycStatus, 'pending');
  await expect(409, 'kyc_locked', 'PUT', '/api/kyc/personal', { token: kt, body: personal });
  await expect(409, 'kyc_locked', 'PUT', '/api/kyc/address', { token: kt, body: address });
  await expectUpload(409, 'kyc_locked', null, '/api/kyc/selfie', { selfie: jpg });
  assert.equal(filesOf(kid), 2);
  log('23: submit (5 parallel = 1), pending, locked');

  const adminName = `admin_${randomInt(100_000, 999_999)}`;
  await prisma.user.create({
    data: {
      publicId: String(randomInt(1_000_000_000, 10_000_000_000)), username: adminName, mobile: newPerson().mobile,
      passwordHash: await hashPassword(password), role: 'ADMIN', status: 'ACTIVE', mobileVerifiedAt: new Date(),
    },
  });
  const { token: admin } = await staffSession(prisma, { name: adminName }); // admin app-er nijer session
  await expect(401, 'unauthenticated', 'GET', '/api/admin/kyc');
  await expect(401, 'unauthenticated', 'GET', '/api/admin/kyc', { token: kt });
  await expect(401, 'unauthenticated', 'POST', `/api/admin/kyc/${kid}/approve`, { token: kt });
  const queue = await expect(200, null, 'GET', '/api/admin/kyc?limit=100', { token: admin });
  keys(queue.body, 'data nextCursor total');
  assert.ok(queue.body.total >= 1);
  const item = queue.body.data.find((x: Json) => x.investorId === kid);
  keys(item, 'investorId fullName country documentType submittedAt waitingHours flags');
  // Search ar filter (A75): naam diye pawa jay, onno document/desh-e na
  const name = encodeURIComponent(String(item.fullName).slice(0, 4));
  assert.ok((await expect(200, null, 'GET', `/api/admin/kyc?limit=100&q=${name}`, { token: admin })).body.data.some((x: Json) => x.investorId === kid));
  assert.ok((await expect(200, null, 'GET', `/api/admin/kyc?limit=100&q=${kid}`, { token: admin })).body.data.some((x: Json) => x.investorId === kid));
  const otherDoc = item.documentType === 'passport' ? 'national_id' : 'passport';
  assert.ok(!(await expect(200, null, 'GET', `/api/admin/kyc?limit=100&documentType=${otherDoc}`, { token: admin })).body.data.some((x: Json) => x.investorId === kid));
  assert.ok(!(await expect(200, null, 'GET', '/api/admin/kyc?limit=100&q=zzzz-no-such-person', { token: admin })).body.data.length);
  await expect(422, 'validation_failed', 'GET', '/api/admin/kyc?documentType=selfie', { token: admin });
  const reasons = await expect(200, null, 'GET', '/api/admin/kyc/reject-reasons', { token: admin });
  assert.equal(reasons.body.length, 7);

  const seen = await expect(200, null, 'GET', `/api/admin/kyc/${kid}`, { token: admin });
  keys(seen.body, `${KYC_KEYS} images documentNumber ageYears returnProductSlug flags history`);
  keys(seen.body.images, 'documentFront documentBack selfie');
  assert.equal(seen.body.images.documentBack, null);
  const image = new URL(seen.body.images.documentFront.url);
  const shown = await fetch(main_.base + image.pathname + image.search);
  assert.equal(shown.status, 200);
  assert.match(shown.headers.get('content-disposition')!, /^inline;/);
  assert.equal(shown.headers.get('cross-origin-resource-policy'), 'cross-origin');
  assert.equal((await shown.arrayBuffer()).byteLength, heic.length);
  const ttl = Number(image.searchParams.get('expires')) - Date.now() / 1000;
  assert.ok(ttl > 280 && ttl <= 300, String(ttl));
  image.searchParams.delete('inline'); // signature-er bhitorer jinis bodlale link bhange
  assert.equal((await fetch(main_.base + image.pathname + image.search)).status, 403);
  assert.equal(await prisma.auditLog.count({ where: { action: 'kyc.view_images', entityId: kid } }), 1);
  log('A75, A76: queue, review, 5 minute inline photo link, audit');

  const noReason = await expect(422, 'validation_failed', 'POST', `/api/admin/kyc/${kid}/reject`, { token: admin, body: {} });
  keys(noReason.body.error.fields, 'reason redoStep');
  await expect(422, 'validation_failed', 'POST', `/api/admin/kyc/${kid}/reject`, { token: admin, body: { reason: 'x'.repeat(201), redoStep: 'selfie' } });
  const rejected = await expect(200, null, 'POST', `/api/admin/kyc/${kid}/reject`, { token: admin, body: { reasonCode: 'document_blurry', reason: null, redoStep: null } });
  assert.equal(rejected.body.status, 'rejected');
  await expect(409, 'kyc_not_pending', 'POST', `/api/admin/kyc/${kid}/approve`, { token: admin });
  await expect(404, 'not_found', 'POST', '/api/admin/kyc/nobody/approve', { token: admin });
  const mine = await expect(200, null, 'GET', '/api/kyc', { token: kt });
  assert.deepEqual(mine.body.rejection, { reason: 'The photo of your ID is blurry.', redoStep: 'document' });
  assert.ok(mine.body.personal && mine.body.address && mine.body.document && mine.body.selfie && mine.body.reviewedAt, 'answer thake');
  const bell = await prisma.notification.findFirstOrThrow({ where: { userId: kid, type: 'kyc_rejected' } });
  assert.deepEqual([bell.linkKind, bell.linkId], ['kyc', null]);

  await expectUpload(200, null, null, '/api/kyc/document', { type: 'passport', front: jpg });
  const resubmitted = await expect(200, null, 'POST', '/api/kyc/submit', { token: kt }); // body chhara
  assert.deepEqual([resubmitted.body.status, resubmitted.body.rejection, resubmitted.body.reviewedAt], ['pending', null, null]);
  assert.equal((await prisma.kycCheck.findUniqueOrThrow({ where: { userId: kid } })).returnProductSlug, null);
  const room = `/api/opportunities/${slug}/documents/${anon.body.documents[0].id}`;
  await expect(403, 'kyc_required', 'GET', room, { token: kt });
  const approved = await expect(200, null, 'POST', `/api/admin/kyc/${kid}/approve`, { token: admin });
  assert.equal(approved.body.status, 'approved');
  assert.deepEqual(approved.body.history.map((h: Json) => h.status), ['rejected', 'approved']);
  assert.equal(approved.body.history[0].by.name, adminName);
  assert.equal((await expect(200, null, 'GET', '/api/me', { token: kt })).body.kycStatus, 'approved');
  await expect(200, null, 'GET', room, { token: kt }); // cache sathe sathe bodlay
  await expect(409, 'kyc_locked', 'POST', '/api/kyc/submit', { token: kt });
  const yes = await prisma.notification.findFirstOrThrow({ where: { userId: kid, type: 'kyc_approved' } });
  assert.deepEqual([yes.linkKind, yes.linkId], ['none', null]);
  assert.deepEqual((await expect(200, null, 'GET', '/api/notifications/unread-count', { token: kt })).body, { count: 2 });
  log('A77, A78: reject -> shudhu oi step abar -> approve, notification, data room khole');

  // Product theke shuru hole approval notification oi product-e niye jay
  await prisma.user.update({ where: { id: kid }, data: { kycStatus: 'rejected' } });
  await expect(200, null, 'POST', '/api/kyc/submit', { token: kt, body: { returnProductSlug: 'dhaka-tea-co-premium-blend' } });
  await expect(200, null, 'POST', `/api/admin/kyc/${kid}/approve`, { token: admin });
  assert.ok(await prisma.notification.findFirst({ where: { userId: kid, linkKind: 'product', linkId: 'dhaka-tea-co-premium-blend' } }));
  log('returnProductSlug -> notification link product');

  console.log('\nPhase 4: browse (endpoint 24-27, 29-33)');
  // Disposable database: ager run-er bodlano demo data muche notun kore
  await prisma.listedInvestment.deleteMany({}); // event gulo cascade-e jay
  await prisma.platformLedgerEntry.deleteMany({});
  await prisma.campaign.deleteMany({});
  await prisma.listedProduct.deleteMany({});
  await prisma.listedCompany.deleteMany({});
  await seedBrowse();
  invalidateCatalog();
  await prisma.watchlistItem.deleteMany({});

  const approvedInvestor = async (fullName: string) => {
    const u = await signUp();
    const id = u.tokens.user.id as string;
    await prisma.user.update({ where: { id }, data: { kycStatus: 'approved' } });
    await prisma.kycCheck.create({ data: { userId: id, fullName } });
    await invalidateAuthUser(id);
    return { id, token: u.tokens.accessToken as string, mobile: u.p.mobile as string };
  };
  const amina = await approvedInvestor('Amina Rahman');
  const plain = await signUp();
  const pt = plain.tokens.accessToken as string;

  const SUMMARY = 'slug name imageUrl category company plans estimate unitsSold30d campaign watched';
  const DEMO = ['dhaka-tea-co-premium-blend', 'dhaka-tea-co-green-leaf', 'sylhet-crafts-cane-chair', 'sylhet-crafts-bamboo-lamp', 'nakshi-wear-kantha-scarf'];
  const get = async (p: string, token?: string) => (await expect(200, null, 'GET', p, { token })).body;
  const slugs = (b: Json) => b.data.map((x: Json) => x.slug) as string[];

  const all = await get('/api/products?limit=100');
  keys(all, 'data nextCursor facets');
  assert.equal(all.nextCursor, null);
  for (const s of DEMO) assert.ok(slugs(all).includes(s), s);
  assert.ok(!slugs(all).includes('nakshi-wear-winter-shawl'), 'scheduled list-e na');
  for (const item of all.data) {
    keys(item, SUMMARY);
    keys(item.company, 'slug name logoUrl countries');
    keys(item.campaign, 'status currency targetCapCents poolCents investorCount startsAt endsAt');
    keys(item.estimate, 'minPercent maxPercent basis');
    assert.ok(item.estimate.maxPercent >= item.estimate.minPercent);
    assert.equal(item.watched, false);
    assert.ok(['live', 'paused', 'fully_funded'].includes(item.campaign.status));
  }
  const bySlug = (s: string) => all.data.find((x: Json) => x.slug === s);
  assert.equal(bySlug('dhaka-tea-co-green-leaf').campaign.status, 'fully_funded');
  assert.equal(bySlug('sylhet-crafts-bamboo-lamp').campaign.status, 'paused');
  assert.equal(bySlug('dhaka-tea-co-premium-blend').estimate.basis, 'history_90d');
  assert.equal(bySlug('nakshi-wear-kantha-scarf').estimate.basis, 'company_forecast'); // 10 diner data
  assert.equal(bySlug('dhaka-tea-co-green-leaf').estimate.minPercent >= 0, true, 'low risk-e loss nai');

  const sorted = (values: number[]) => assert.deepEqual(values, [...values].sort((x, y) => x - y));
  sorted(all.data.map((x: Json) => Date.parse(x.campaign.endsAt)));
  sorted((await get('/api/products?sort=most_funded')).data.map((x: Json) => -x.campaign.poolCents / x.campaign.targetCapCents));
  sorted((await get('/api/products?sort=newest')).data.map((x: Json) => -Date.parse(x.campaign.startsAt)));
  sorted((await get('/api/products?sort=highest_estimate')).data.map((x: Json) => -x.estimate.maxPercent));
  assert.deepEqual(slugs(await get('/api/products?country=AE')), ['nakshi-wear-kantha-scarf']);
  assert.ok((await get('/api/products?category=clothing')).data.every((x: Json) => x.category === 'clothing'));
  assert.ok((await get('/api/products?plan=low_risk')).data.every((x: Json) => x.plans.includes('low_risk')));
  assert.deepEqual(slugs(await get('/api/products?q=LAMP')), ['sylhet-crafts-bamboo-lamp']);
  assert.equal((await get('/api/products?q=dhaka+tea')).data.length, 2);
  assert.equal((await get('/api/products?q=Home+and')).data.length, 2);
  const filtered = await get('/api/products?category=food_and_drink&country=AE');
  assert.deepEqual(filtered.data, []);
  assert.deepEqual(filtered.facets.categories, [{ id: 'clothing', label: 'Clothing', count: 1 }]); // sudhu country=AE mene
  assert.deepEqual(filtered.facets.countries.map((c: Json) => [c.code, c.count]), [['BD', 2], ['GB', 2]]); // sudhu category mene

  const walked: string[] = [];
  let cursor: string | null = null;
  do {
    const page: Json = await get(`/api/products?limit=2&sort=most_funded${cursor ? `&cursor=${cursor}` : ''}`);
    walked.push(...slugs(page));
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(new Set(walked).size, walked.length);
  assert.equal(walked.length, all.data.length);
  await expect(400, 'INVALID_CURSOR', 'GET', '/api/products?cursor=zzz');
  const first2 = await get('/api/products?limit=2');
  await expect(400, 'INVALID_CURSOR', 'GET', `/api/products?sort=newest&cursor=${first2.nextCursor}`);
  await expect(422, 'validation_failed', 'GET', '/api/products?sort=cheapest');
  log('24: shape, status, sort, filter, search, facets, cursor');

  const tea = 'dhaka-tea-co-premium-blend';
  const detail = await expect(200, null, 'GET', `/api/products/${tea}`);
  assert.equal(detail.headers.get('cache-control'), 'private, no-store');
  keys(detail.body, `${SUMMARY} description metrics investorSharePercent limits risks documents dataUpdatedAt live`);
  keys(detail.body.metrics, 'currency unitsSold30d revenue30dCents stockInMarket marginPercent priceCents');
  assert.equal(detail.body.limits.spaceLeftCents, 1_800_000);
  assert.equal(detail.body.live, true);
  assert.equal(detail.body.unitsSold30d, detail.body.metrics.unitsSold30d);
  keys(detail.body.documents[0], 'id title type sizeBytes');
  await expect(404, 'not_found', 'GET', '/api/products/nope');
  await prisma.salesRow.deleteMany({ where: { product: { slug: tea }, period: { gt: new Date(Date.now() - 6 * 3_600_000) } } });
  invalidateCatalog();
  assert.equal((await get(`/api/products/${tea}`)).live, false, 'late data');
  const docUrl = `/api/products/${tea}/documents/${detail.body.documents[0].id}`;
  await expect(401, 'UNAUTHORIZED', 'GET', docUrl);
  const productDoc = await get(docUrl, pt);
  keys(productDoc, 'url expiresAt');
  const docLink = new URL(productDoc.url);
  assert.equal((await fetch(main_.base + docLink.pathname + docLink.search)).status, 200);
  await expect(404, 'not_found', 'GET', `/api/products/${tea}/documents/none`, { token: pt });
  log('25, 25a: detail, space left, late -> live false, signed document link');

  for (const [range, interval, max] of [['1D', '1h', 24], ['7D', '1h', 168], ['1M', '1d', 31], ['6M', '1d', 183], ['ALL', '1d', 400]] as const) {
    const chart = await get(`/api/products/${tea}/unit-value?range=${range}`);
    keys(chart, 'range interval candles updatedAt');
    assert.deepEqual([chart.range, chart.interval], [range, interval]);
    assert.ok(chart.candles.length > 0 && chart.candles.length <= max, `${range} ${chart.candles.length}`);
    sorted(chart.candles.map((c: Json) => Date.parse(c.t)));
    assert.equal(new Set(chart.candles.map((c: Json) => c.t)).size, chart.candles.length);
    for (const c of chart.candles) assert.ok(c.l <= Math.min(c.o, c.c) && c.h >= Math.max(c.o, c.c), JSON.stringify(c));
  }
  assert.deepEqual((await get('/api/products/nakshi-wear-winter-shawl/unit-value?range=1M')).candles, []);
  await expect(422, 'validation_failed', 'GET', `/api/products/${tea}/unit-value?range=2Y`);
  for (const [range, interval, period] of [['30D', '1d', /^\d{4}-\d{2}-\d{2}$/], ['6M', '1mo', /^\d{4}-\d{2}$/], ['12M', '1mo', /^\d{4}-\d{2}$/]] as const) {
    const sales = await get(`/api/products/${tea}/sales?range=${range}`);
    keys(sales, 'range currency interval points');
    assert.equal(sales.interval, interval);
    assert.ok(sales.points.length > 0 && sales.points.length <= (range === '30D' ? 30 : range === '6M' ? 6 : 12));
    assert.deepEqual(sales.points.map((x: Json) => x.period), sales.points.map((x: Json) => x.period).sort());
    for (const x of sales.points) {
      keys(x, 'period unitsSold revenueCents profitCents paidToInvestorsCents');
      assert.match(x.period, period);
      assert.equal(x.paidToInvestorsCents, x.profitCents > 0 ? Math.floor((x.profitCents * 40) / 100) : 0);
    }
  }
  log('26, 27: candle (range onujayi, o h l c), sales point');

  const updates = await get(`/api/products/${tea}/updates`);
  keys(updates, 'data nextCursor');
  keys(updates.data[0], 'id title body postedAt editedAt');
  await prisma.listingQuestion.deleteMany({});
  const askPath = `/api/products/${tea}/questions`;
  await expect(401, 'UNAUTHORIZED', 'POST', askPath, { body: { body: 'Where is the tea packed?' } });
  await expect(403, 'kyc_required', 'POST', askPath, { token: pt, body: { body: 'Where is the tea packed?' } });
  const short = await expect(422, 'validation_failed', 'POST', askPath, { token: amina.token, body: { body: 'Why?' } });
  assert.ok(short.body.error.fields.body);
  await expect(422, 'validation_failed', 'POST', askPath, { token: amina.token, body: { body: 'x'.repeat(1001) } });
  const asked = await expect(201, null, 'POST', askPath, { token: amina.token, body: { body: 'Where is the tea packed?' } });
  keys(asked.body, 'id body askedBy askedAt answer');
  assert.deepEqual([asked.body.askedBy, asked.body.answer], ['Amina R.', null]);
  await prisma.listingQuestion.update({ where: { id: asked.body.id }, data: { answerBody: 'In Sylhet.', answeredAt: new Date() } });
  const answered = await get(askPath);
  keys(answered.data[0].answer, 'body answeredAt editedAt');
  await prisma.listingQuestion.update({ where: { id: asked.body.id }, data: { hiddenAt: new Date() } });
  assert.deepEqual((await get(askPath)).data, []);
  log('29, 30: updates, prosno (KYC, 10-1000, naam chhoto, hidden bad)');

  const profile = await get('/api/companies/dhaka-tea-co');
  keys(profile, 'slug name logoUrl verified category countries foundedYear employees about salesChannels currency valuationCents dailyRevenueCents paidToInvestorsCents investorCount revenue12m liveCampaigns trackRecord documents following');
  assert.equal(profile.liveCampaigns.length, 2);
  assert.ok(profile.dailyRevenueCents > 0);
  assert.equal(new Set(profile.revenue12m.map((m: Json) => m.month)).size, profile.revenue12m.length);
  keys(profile.revenue12m[0], 'month revenueCents');
  keys(profile.documents[0], 'id title type sizeBytes');
  assert.ok((await get('/api/companies/nakshi-wear')).liveCampaigns.some((x: Json) => x.campaign.status === 'scheduled'));
  await expect(404, 'not_found', 'GET', '/api/companies/nope');
  log('31: company detail');

  const wt = amina.token;
  await expect(401, 'UNAUTHORIZED', 'PUT', `/api/watchlist/${tea}`);
  await expect(404, 'not_found', 'PUT', '/api/watchlist/nope', { token: wt });
  for (const s of [DEMO[0], DEMO[0], DEMO[1], DEMO[2], DEMO[3]]) await expect(204, null, 'PUT', `/api/watchlist/${s}`, { token: wt });
  const w1 = await get('/api/watchlist?limit=2', wt);
  assert.deepEqual(slugs(w1), [DEMO[3], DEMO[2]]); // notun age
  assert.ok(w1.data.every((x: Json) => x.watched === true));
  await expect(204, null, 'PUT', `/api/watchlist/${DEMO[4]}`, { token: wt });
  await expect(204, null, 'DELETE', `/api/watchlist/${DEMO[3]}`, { token: wt });
  const w2 = await get(`/api/watchlist?limit=2&cursor=${w1.nextCursor}`, wt);
  assert.deepEqual([slugs(w2), w2.nextCursor], [[DEMO[1], DEMO[0]], null]);
  await expect(204, null, 'DELETE', `/api/watchlist/${DEMO[3]}`, { token: wt });
  assert.equal((await get(`/api/products/${tea}`, wt)).watched, true);
  assert.equal((await get(`/api/products/${tea}`, pt)).watched, false);
  await expect(400, 'INVALID_CURSOR', 'GET', '/api/watchlist?cursor=bad', { token: wt });
  const home = await get('/api/home', wt);
  keys(home, 'returningSoon suggested');
  assert.deepEqual(home.returningSoon, []);
  assert.ok(home.suggested.length > 0 && home.suggested.length <= 6);
  assert.ok(home.suggested.every((x: Json) => x.campaign.status === 'live' && x.campaign.poolCents < x.campaign.targetCapCents));
  sorted(home.suggested.map((x: Json) => Date.parse(x.campaign.endsAt)));
  await expect(401, 'UNAUTHORIZED', 'GET', '/api/home');
  log('32, 33: watchlist (idempotent, majhe bodol-eo duplicate na), home');

  console.log('\nPhase 5: wallet (endpoint 34-43, admin A87-A95)');
  await prisma.networkSetting.updateMany({ data: { depositsOpen: true, withdrawalsOpen: true, minDepositCents: 2000n, minWithdrawalCents: 2000n } });
  await prisma.networkSetting.update({ where: { asset_network: { asset: 'USDT', network: 'TRC20' } }, data: { networkFeeCents: 100n } });
  const codes = new Map<string, string[]>();
  notifyHooks.sms = (phone, code) => void codes.set(phone, [...(codes.get(phone) ?? []), code]);

  const rich = await approvedInvestor('Rahim Uddin');
  const rt = rich.token;
  const lastCode = () => codes.get(rich.mobile)!.at(-1)!;
  const smsCount = () => codes.get(rich.mobile)?.length ?? 0;
  const balance = () => get('/api/wallet/summary', rt);
  const withKey = (key: string = randomUUID()) => ({ 'idempotency-key': key });

  const options = await get('/api/wallet/deposit-options', rt);
  keys(options, 'currency options');
  assert.equal(options.options.length, 6);
  keys(options.options[0], 'asset network depositsOpen withdrawalsOpen minDepositCents minWithdrawalCents networkFeeCents confirmationsRequired typicalMinutes');
  await expect(401, 'unauthenticated', 'PUT', '/api/admin/settings/networks/USDT/BEP20', { token: rt, body: { reason: 'x', depositsOpen: false } });
  const noWhy = await expect(422, 'validation_failed', 'PUT', '/api/admin/settings/networks/USDC/BEP20', { token: admin, body: { depositsOpen: false } });
  assert.ok(noWhy.body.error.fields.reason);
  await expect(422, 'validation_failed', 'PUT', '/api/admin/settings/networks/USDC/BEP20', { token: admin, body: { reason: 'low', minDepositCents: 1000 } });
  const closedPair = await expect(200, null, 'PUT', '/api/admin/settings/networks/USDC/BEP20', { token: admin, body: { reason: 'maintenance', depositsOpen: false, withdrawalsOpen: false } });
  assert.deepEqual([closedPair.body.depositsOpen, closedPair.body.updatedBy.name], [false, adminName]);
  assert.equal((await get('/api/admin/settings/networks', admin)).length, 6);
  const shownPair = (await get('/api/wallet/deposit-options', rt)).options.find((o: Json) => o.asset === 'USDC' && o.network === 'BEP20');
  assert.deepEqual([shownPair.depositsOpen, shownPair.withdrawalsOpen], [false, false]);
  log('36, A94, A95: options, admin pair bondho kore');

  const addressUrl = (asset: string, network: string) => `/api/wallet/deposit-address?asset=${asset}&network=${network}`;
  await expect(403, 'kyc_required', 'GET', addressUrl('USDT', 'TRC20'), { token: pt });
  await expect(409, 'deposits_paused', 'GET', addressUrl('USDC', 'BEP20'), { token: rt });
  await expect(422, 'validation_failed', 'GET', addressUrl('DAI', 'TRC20'), { token: rt });
  const parallelAddress = await Promise.all(Array.from({ length: 5 }, () => get(addressUrl('USDT', 'TRC20'), rt)));
  assert.equal(new Set(parallelAddress.map((a: Json) => a.address)).size, 1);
  const trc = parallelAddress[0];
  keys(trc, 'asset network address memo minDepositCents confirmationsRequired');
  assert.ok(isValidAddress('TRC20', trc.address), trc.address);
  const erc = await get(addressUrl('USDT', 'ERC20'), rt);
  assert.ok(isValidAddress('ERC20', erc.address));
  log('37: kyc, paused, ek-i address, format thik');

  const hook = async (event: object, secret = process.env.CRYPTO_WEBHOOK_SECRET!) => {
    const raw = JSON.stringify(event);
    return call('POST', '/api/webhooks/crypto', { raw, headers: { 'x-webhook-signature': signWebhook(secret, raw) } });
  };
  const hash = () => randomUUID().replaceAll('-', '');
  const dep = (over: Record<string, unknown> = {}) => ({ type: 'deposit', eventId: randomUUID(), status: 'confirmed', address: trc.address, asset: 'USDT', network: 'TRC20', amount: '100', txHash: hash(), ...over });
  const outcome = async (event: object, want: string) => {
    const r = await hook(event);
    assert.deepEqual([r.status, r.body.outcome], [200, want], JSON.stringify([event, r.body]));
  };
  const TXN = 'id type status currency amountCents feeCents reference investmentId createdAt completedAt crypto';

  assert.equal((await hook(dep(), 'wrong-secret')).status, 400);
  assert.equal((await call('POST', '/api/webhooks/crypto', { raw: JSON.stringify(dep()) })).status, 400);
  const big = hash();
  const seenEvent = dep({ status: 'pending', amount: '1019.904512', txHash: big, confirmations: 3, confirmationsRequired: 20 });
  await outcome(seenEvent, 'applied');
  await outcome(seenEvent, 'duplicate');
  let bal = await balance();
  assert.deepEqual([bal.pendingCents, bal.availableCents, bal.totalCents], [101_990, 0, 101_990]);
  let history = await get('/api/wallet/transactions?limit=5', rt);
  keys(history.data[0], TXN);
  keys(history.data[0].crypto, 'asset network address txHash explorerUrl confirmations confirmationsRequired');
  assert.deepEqual([history.data[0].status, history.data[0].completedAt, history.data[0].crypto.confirmations], ['pending', null, 3]);
  await outcome(dep({ status: 'confirmed', amount: '1019.904512', txHash: big, explorerUrl: 'https://tronscan.org/#/transaction/' + big }), 'applied');
  await outcome(dep({ status: 'pending', amount: '1019.904512', txHash: big }), 'ignored');
  await outcome(dep({ status: 'confirmed', amount: '1019.904512', txHash: big }), 'ignored');
  bal = await balance();
  assert.deepEqual([bal.pendingCents, bal.availableCents], [0, 101_990]);
  const credited = (await get('/api/wallet/transactions?type=deposit', rt)).data[0];
  assert.deepEqual([credited.status, credited.amountCents, !!credited.completedAt], ['completed', 101_990, true]);
  assert.ok(await prisma.notification.findFirst({ where: { userId: rich.id, type: 'deposit_received', linkKind: 'transaction', linkId: credited.id } }));

  await outcome(dep({ amount: '19.99' }), 'applied'); // $20-er kom
  await outcome(dep({ address: erc.address, network: 'BEP20', amount: '500' }), 'applied'); // bhul network
  await outcome(dep({ asset: 'DAI', amount: '500' }), 'applied'); // bhul coin
  await outcome(dep({ address: tronAddress(Buffer.alloc(20, 9)) }), 'ignored');
  assert.equal((await balance()).availableCents, 101_990);
  const failedOnes = (await get('/api/wallet/transactions?type=deposit', rt)).data.filter((t: Json) => t.status === 'failed');
  assert.deepEqual(failedOnes.map((t: Json) => t.amountCents).sort((x: number, y: number) => x - y), [1999, 50_000, 50_000]);

  const same = hash();
  await Promise.all(Array.from({ length: 6 }, () => hook(dep({ amount: '25', txHash: same }))));
  assert.equal((await balance()).availableCents, 104_490, 'ek payment ekbar');
  const reorg = hash();
  await outcome(dep({ status: 'pending', amount: '40', txHash: reorg }), 'applied');
  await outcome(dep({ status: 'failed', amount: '40', txHash: reorg }), 'applied');
  assert.deepEqual([(await balance()).pendingCents, (await balance()).availableCents], [0, 104_490]);
  history = await get('/api/wallet/transactions?limit=2', rt);
  const older = await get(`/api/wallet/transactions?limit=2&cursor=${history.nextCursor}`, rt);
  assert.ok(!older.data.some((t: Json) => history.data.some((h: Json) => h.id === t.id)));
  assert.deepEqual(await get(`/api/wallet/transactions/${credited.id}`, rt), credited);
  await expect(404, 'not_found', 'GET', `/api/wallet/transactions/${credited.id}`, { token: amina.token });
  log('webhook deposit: signature, pending -> completed, duplicate, <$20, bhul network, ek payment ekbar');

  const good = tronAddress(Buffer.alloc(20, 7));
  const addBody = { label: 'My Trust Wallet', asset: 'USDT', network: 'TRC20', address: good };
  walletLimits.codesPerHour = 1000; // limit niche alada kore dekha hoy
  await expect(422, 'IDEMPOTENCY_KEY_REQUIRED', 'POST', '/api/withdrawal-addresses', { token: rt, body: addBody });
  const typo = good.slice(0, -1) + (good.endsWith('A') ? 'B' : 'A');
  for (const address of [typo, 'T123', erc.address]) {
    const r = await expect(422, 'invalid_address', 'POST', '/api/withdrawal-addresses', { token: rt, body: { ...addBody, address }, headers: withKey() });
    assert.ok(r.body.error.fields.address);
  }
  await expect(409, 'withdrawals_paused', 'POST', '/api/withdrawal-addresses', { token: rt, body: { label: 'a', asset: 'USDC', network: 'BEP20', address: erc.address }, headers: withKey() });
  const addKey = randomUUID();
  const added = await expect(201, null, 'POST', '/api/withdrawal-addresses', { token: rt, body: addBody, headers: withKey(addKey) });
  keys(added.body, 'id');
  const sms = smsCount();
  assert.deepEqual((await expect(201, null, 'POST', '/api/withdrawal-addresses', { token: rt, body: addBody, headers: withKey(addKey) })).body, added.body);
  assert.equal(smsCount(), sms, 'replay-te notun SMS na');
  assert.deepEqual((await get('/api/withdrawal-addresses', rt)).data, [], 'confirm-er age list-e na');
  const confirmUrl = `/api/withdrawal-addresses/${added.body.id}/confirm`;
  const wrong = await expect(422, 'invalid_otp', 'POST', confirmUrl, { token: rt, body: { code: wrongCode(lastCode()) } });
  assert.equal(wrong.body.error.attemptsLeft, 4);
  await expect(404, 'not_found', 'POST', confirmUrl, { token: amina.token, body: { code: lastCode() } });
  const confirmedAddress = await expect(200, null, 'POST', confirmUrl, { token: rt, body: { code: lastCode() } });
  keys(confirmedAddress.body, 'id label asset network address status readyAt createdAt');
  assert.equal(confirmedAddress.body.status, 'cooling_off');
  assert.ok(Math.abs(Date.parse(confirmedAddress.body.readyAt) - Date.now() - 86_400_000) < 60_000);
  await expect(200, null, 'POST', confirmUrl, { token: rt, body: { code: lastCode() } });
  await expect(409, 'duplicate_address', 'POST', '/api/withdrawal-addresses', { token: rt, body: addBody, headers: withKey() });
  const evm = '0xAbCdEf0123456789aBcDeF0123456789abcdef01';
  const evmAdd = await expect(201, null, 'POST', '/api/withdrawal-addresses', { token: rt, body: { label: 'evm', asset: 'USDT', network: 'ERC20', address: evm }, headers: withKey() });
  await expect(200, null, 'POST', `/api/withdrawal-addresses/${evmAdd.body.id}/confirm`, { token: rt, body: { code: lastCode() } });
  await expect(409, 'duplicate_address', 'POST', '/api/withdrawal-addresses', { token: rt, body: { label: 'evm2', asset: 'USDT', network: 'ERC20', address: evm.toLowerCase() }, headers: withKey() });
  await expect(204, null, 'DELETE', `/api/withdrawal-addresses/${evmAdd.body.id}`, { token: rt });
  await expect(404, 'not_found', 'DELETE', `/api/withdrawal-addresses/${evmAdd.body.id}`, { token: rt });
  assert.equal((await get('/api/withdrawal-addresses', rt)).data.length, 1);
  const lapsed = await expect(201, null, 'POST', '/api/withdrawal-addresses', { token: rt, body: { ...addBody, address: tronAddress(Buffer.alloc(20, 8)) }, headers: withKey() });
  await prisma.withdrawalAddress.update({ where: { id: lapsed.body.id }, data: { codeExpiresAt: new Date(Date.now() - 1000) } });
  await expect(422, 'otp_expired', 'POST', `/api/withdrawal-addresses/${lapsed.body.id}/confirm`, { token: rt, body: { code: lastCode() } });
  log('41-43: format (checksum), SMS code, idempotency, duplicate, cooling off, delete');

  const wa = added.body.id as string;
  const quoteUrl = (cents: number, id = wa) => `/api/wallet/withdrawals/quote?amountCents=${cents}&addressId=${id}`;
  await expect(409, 'address_cooling_off', 'GET', quoteUrl(5000), { token: rt });
  await prisma.withdrawalAddress.update({ where: { id: wa }, data: { readyAt: new Date(Date.now() - 1000) } });
  assert.equal((await get('/api/withdrawal-addresses', rt)).data[0].status, 'ready');
  const noProfit = await get(quoteUrl(5000), rt);
  assert.deepEqual([noProfit.profitPartCents, noProfit.feeCents, noProfit.networkFeeCents, noProfit.receiveCents], [0, 0, 100, 4900]);
  await prisma.investorWallet.update({ where: { userId: rich.id }, data: { unwithdrawnProfitCents: 1990n } });
  const quote = await get(quoteUrl(101_990), rt);
  keys(quote, 'quoteId currency amountCents profitPartCents feeCents networkFeeCents receiveCents asset network arrivesBy expiresAt');
  assert.deepEqual([quote.profitPartCents, quote.feeCents, quote.networkFeeCents, quote.receiveCents], [1990, 49, 100, 101_841]); // doc 05-er example
  const low = await expect(422, 'below_minimum', 'GET', quoteUrl(1999), { token: rt });
  assert.equal(low.body.error.fields.amount, 'The smallest withdrawal is $20.00');
  await expect(422, 'insufficient_funds', 'GET', quoteUrl(104_491), { token: rt });
  await expect(404, 'not_found', 'GET', quoteUrl(5000, 'none'), { token: rt });
  await expect(404, 'not_found', 'GET', quoteUrl(5000), { token: amina.token });
  await expect(422, 'validation_failed', 'GET', '/api/wallet/withdrawals/quote?amountCents=1.5&addressId=x', { token: rt });
  log('38: fee 2.5% (niche round), doc example, minimum, balance, cooling off');

  const send = (body: object, key = randomUUID()) => call('POST', '/api/wallet/withdrawals', { token: rt, body, headers: withKey(key) });
  const bodyFor = (q: Json) => ({ amountCents: q.amountCents, addressId: wa, quoteId: q.quoteId });
  assert.equal((await send({ ...bodyFor(quote), amountCents: 5000 })).body.error.code, 'quote_expired');
  await prisma.withdrawalQuote.update({ where: { id: noProfit.quoteId }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await send(bodyFor(noProfit))).body.error.code, 'quote_expired');
  const beforeSms = smsCount();
  const wdKey = randomUUID();
  const wd = await send(bodyFor(quote), wdKey);
  assert.equal(wd.status, 201, JSON.stringify(wd.body));
  keys(wd.body, 'id');
  assert.deepEqual((await send(bodyFor(quote), wdKey)).body, wd.body);
  assert.equal(smsCount(), beforeSms + 1);
  assert.equal((await send(bodyFor(quote))).body.error.code, 'quote_expired', 'quote ekbar');
  bal = await balance();
  assert.deepEqual([bal.availableCents, bal.pendingCents, bal.unwithdrawnProfitCents], [2500, 101_990, 0]);
  assert.deepEqual((await get('/api/wallet/transactions?type=withdrawal', rt)).data, [], 'code-er age history-te na');
  const wdConfirm = (id: string, code: string, token = rt) => call('POST', `/api/wallet/withdrawals/${id}/confirm`, { token, body: { code } });
  const bad1 = await wdConfirm(wd.body.id, wrongCode(lastCode()));
  assert.deepEqual([bad1.status, bad1.body.error.code, bad1.body.error.attemptsLeft], [422, 'invalid_otp', 4]);
  assert.equal((await wdConfirm(wd.body.id, lastCode(), amina.token)).status, 404);
  const confirmed = await wdConfirm(wd.body.id, lastCode());
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  keys(confirmed.body, TXN);
  assert.deepEqual([confirmed.body.type, confirmed.body.status, confirmed.body.amountCents, confirmed.body.crypto.txHash], ['withdrawal', 'pending', -101_841, null]);
  assert.deepEqual((await wdConfirm(wd.body.id, lastCode())).body, confirmed.body);
  const rowsOf = async (reference: string) => (await get('/api/wallet/transactions?limit=100', rt)).data.filter((t: Json) => t.reference === reference);
  const three = await rowsOf(confirmed.body.reference);
  assert.deepEqual(three.map((t: Json) => t.type).sort(), ['network_fee', 'withdrawal', 'withdrawal_fee']);
  assert.equal(three.reduce((n: number, t: Json) => n + t.amountCents, 0), -101_990);
  assert.ok(three.every((t: Json) => t.feeCents === 0 && (t.type === 'withdrawal_fee') === (t.crypto === null)));
  log('39, 40: hold, idempotency, quote ekbar, code, 3 ta transaction');

  const fund = async (amount: string) => outcome(dep({ amount }), 'applied');
  await fund('1000');
  const start = async (cents: number) => {
    const q = await get(quoteUrl(cents), rt);
    const r = await send(bodyFor(q));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.id as string;
  };
  const avail = async () => (await balance()).availableCents as number;
  const before = await avail();
  const abandoned = await start(5000);
  await prisma.cryptoWithdrawal.update({ where: { id: abandoned }, data: { codeExpiresAt: new Date(Date.now() - 1000) } });
  assert.equal(await avail(), before, 'code meyad shesh -> hold ferot');
  assert.equal((await wdConfirm(abandoned, lastCode())).body.error.code, 'otp_expired');
  const guessed = await start(5000);
  const real = lastCode();
  for (let i = 0; i < 5; i++) assert.equal((await wdConfirm(guessed, wrongCode(real))).body.error.code, 'invalid_otp');
  assert.equal((await wdConfirm(guessed, real)).body.error.code, 'otp_expired');
  assert.equal(await avail(), before);
  const part = Math.floor(before * 0.6);
  const [q1, q2] = [await get(quoteUrl(part), rt), await get(quoteUrl(part), rt)];
  const race = await Promise.all([send(bodyFor(q1)), send(bodyFor(q2))]);
  assert.deepEqual(race.map((r) => r.status).sort(), [201, 422], JSON.stringify(race.map((r) => r.body)));
  assert.equal(await avail(), before - part);
  await prisma.cryptoWithdrawal.updateMany({ where: { userId: rich.id, state: 'awaiting_code' }, data: { codeExpiresAt: new Date(Date.now() - 1000) } });
  assert.equal(await avail(), before);
  log('hold chere dewa (meyad, 5 bhul), parallel withdraw balance chharay na');

  const base = '/api/admin/withdrawals';
  await expect(401, 'unauthenticated', 'GET', base, { token: rt });
  const wq = await get(`${base}?limit=100`, admin);
  keys(wq, 'data nextCursor total');
  const row = wq.data.find((x: Json) => x.id === wd.body.id);
  keys(row, `${TXN} investor reviewStatus address quote flags history decidedBy decidedAt rejectionReason holdNote`);
  assert.ok(row.flags.some((f: Json) => f.code === 'large_amount') && row.flags.some((f: Json) => f.code === 'first_withdrawal_7d'));
  assert.equal(row.investor.name, 'Rahim Uddin');
  const sentOut: Json[] = [];
  testProviderHooks.send = async (w) => {
    sentOut.push(w);
    return { accepted: true, providerRef: `ref_${w.id}` };
  };
  const approve = (id: string, key = randomUUID()) => call('POST', `${base}/${id}/approve`, { token: admin, body: {}, headers: withKey(key) });
  await expect(422, 'IDEMPOTENCY_KEY_REQUIRED', 'POST', `${base}/${wd.body.id}/approve`, { token: admin, body: {} });
  await expect(200, null, 'POST', `${base}/${wd.body.id}/hold`, { token: admin, body: { note: 'Checking' } });
  assert.equal((await approve(wd.body.id)).body.error.code, 'not_awaiting_review');
  await expect(200, null, 'POST', `${base}/${wd.body.id}/release-hold`, { token: admin });
  await prisma.user.update({ where: { id: rich.id }, data: { accountStatus: 'frozen' } });
  assert.equal((await approve(wd.body.id)).body.error.code, 'investor_frozen');
  for (const [method, url, body] of [
    ['GET', addressUrl('USDT', 'TRC20'), undefined],
    ['GET', quoteUrl(5000), undefined],
    ['POST', '/api/wallet/withdrawals', bodyFor(q1)],
    ['POST', '/api/withdrawal-addresses', addBody],
  ] as const) await expect(403, 'account_frozen', method, url, { token: rt, body, headers: withKey() });
  assert.ok((await balance()).totalCents > 0, 'frozen holeo porte pare');
  await prisma.user.update({ where: { id: rich.id }, data: { accountStatus: 'active' } });

  const approveKey = randomUUID();
  const approvedWd = await approve(wd.body.id, approveKey);
  assert.deepEqual([approvedWd.status, approvedWd.body.reviewStatus, approvedWd.body.decidedBy.name], [200, 'approved', adminName], JSON.stringify(approvedWd.body));
  assert.equal((await approve(wd.body.id, approveKey)).status, 200);
  assert.equal((await approve(wd.body.id)).body.error.code, 'not_awaiting_review');
  assert.equal(sentOut.length, 1, 'ekbar pathay');
  assert.equal(sentOut[0].receiveCents, 101_841n, 'fee bad diye coin jay');
  const wh = (withdrawalId: string, status: string, over: object = {}) => ({ type: 'withdrawal', eventId: randomUUID(), withdrawalId, status, ...over });
  const chainHash = hash();
  await outcome(wh(wd.body.id, 'broadcast', { txHash: chainHash, explorerUrl: 'https://tronscan.org/#/transaction/' + chainHash }), 'applied');
  assert.equal((await rowsOf(confirmed.body.reference)).find((t: Json) => t.type === 'withdrawal').crypto.txHash, chainHash);
  const pendingBefore = (await balance()).pendingCents;
  await outcome(wh(wd.body.id, 'completed'), 'applied');
  await outcome(wh(wd.body.id, 'completed'), 'ignored');
  await outcome(wh(wd.body.id, 'failed'), 'ignored');
  assert.equal((await balance()).pendingCents, pendingBefore - 101_990);
  assert.ok((await rowsOf(confirmed.body.reference)).every((t: Json) => t.status === 'completed' && t.completedAt));
  assert.ok(await prisma.notification.findFirst({ where: { userId: rich.id, type: 'withdrawal_sent', linkId: confirmed.body.id } }));
  log('A87-A92 approve -> provider (ekbar) -> broadcast -> completed; frozen');

  await prisma.investorWallet.update({ where: { userId: rich.id }, data: { unwithdrawnProfitCents: 3000n } });
  const reviewable = async (cents: number) => {
    const id = await start(cents);
    const r = await wdConfirm(id, lastCode());
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return { id, reference: r.body.reference as string };
  };
  const snapshot = async () => {
    const x = await balance();
    return [x.availableCents, x.pendingCents, x.unwithdrawnProfitCents];
  };
  const returned = async (reference: string, snap: number[]) => {
    assert.deepEqual(await snapshot(), snap);
    assert.ok((await rowsOf(reference)).every((t: Json) => t.status === 'failed'));
  };
  let snap = await snapshot();
  const refused = await reviewable(10_000);
  const reason = "We couldn't confirm this address belongs to you.";
  const missingReason = await expect(422, 'validation_failed', 'POST', `${base}/${refused.id}/reject`, { token: admin, body: {}, headers: withKey() });
  assert.ok(missingReason.body.error.fields.reason);
  const rejectedWd = await expect(200, null, 'POST', `${base}/${refused.id}/reject`, { token: admin, body: { reason }, headers: withKey() });
  assert.deepEqual([rejectedWd.body.reviewStatus, rejectedWd.body.rejectionReason], ['rejected', reason]);
  await returned(refused.reference, snap);
  assert.ok(await prisma.notification.findFirst({ where: { userId: rich.id, type: 'withdrawal_rejected', body: reason } }));
  await expect(409, 'not_awaiting_review', 'POST', `${base}/${refused.id}/reject`, { token: admin, body: { reason }, headers: withKey() });

  testProviderHooks.send = async () => ({ accepted: false, reason: 'INTERNAL: hot wallet empty' });
  const declined = await reviewable(10_000);
  assert.equal((await approve(declined.id)).body.reviewStatus, 'failed');
  await returned(declined.reference, snap);

  testProviderHooks.send = async () => {
    throw new Error('timeout');
  };
  const unknown = await reviewable(10_000);
  assert.equal((await approve(unknown.id)).body.reviewStatus, 'approved');
  assert.equal((await balance()).pendingCents, snap[1]! + 10_000, 'obostha ojana: taka atka thake');
  await outcome(wh(unknown.id, 'failed', { reason: 'The network refused it.' }), 'applied');
  await returned(unknown.reference, snap);
  await outcome(wh('missing', 'completed'), 'ignored');
  testProviderHooks.send = undefined;
  log('reject, provider "na", timeout (taka atke thake), chain fail -> puro ferot');

  // Hisab: balance = history-r jog
  const ledger = await prisma.investorWallet.findUniqueOrThrow({ where: { userId: rich.id } });
  const txns = await prisma.walletTransaction.findMany({ where: { userId: rich.id } });
  const total = txns.reduce((n, t) => {
    if (t.type === 'deposit') return t.status === 'failed' ? n : n + t.amountCents;
    return t.status === 'completed' ? n + t.amountCents : n;
  }, 0n);
  assert.equal(ledger.availableCents + ledger.pendingCents, total);
  assert.equal(ledger.pendingCents, 0n);
  log('ledger: available + pending = history-r jog');

  walletLimits.codesPerHour = 10;
  const tooMany = await send(bodyFor(await get(quoteUrl(5000), rt)));
  assert.deepEqual([tooMany.status, tooMany.body.error.code], [429, 'rate_limited'], JSON.stringify(tooMany.body));
  assert.ok(tooMany.body.error.retryAfterSeconds > 0 && tooMany.body.error.retryAfterSeconds <= 3600);
  assert.equal((await balance()).pendingCents, 0, 'limit-e kono taka atkay na');
  log('SMS code limit (ghonta-y 10)');

  await investChecks({ call, expect, approvedInvestor, admin, plainToken: pt });
  await accountChecks({ base: main_.base, call, expect, signUp, admin });
  await demoChecks({ call, expect, signUp, approvedInvestor, newPerson, admin });
  await adminChecks({ base: main_.base, call, expect, approvedInvestor });

  console.log('\n  ALL /api CHECKS PASSED\n');
  main_.server.close();
  probeServer.server.close();
  await prisma.$disconnect();
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
