/**
 * Vestora /v1 end-to-end test: spec-er 20 ta endpoint, response field ar error code.
 * Shudhu LOCAL disposable database-e (data banay):
 *
 *   DATABASE_URL=postgresql://postgres@localhost:5432/testdb DIRECT_URL=... npm run db:migrate
 *   DATABASE_URL=postgresql://postgres@localhost:5432/testdb npm run e2e:v1
 */
import 'dotenv/config';
// .env-er DEMO_OTP test-e na: test-er code gulo random hote hobe
process.env.DEMO_OTP = '';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { randomInt } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';

const dbUrl = process.env.DATABASE_URL ?? '';
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl)) {
  console.error('Refusing to run: DATABASE_URL must point to a LOCAL disposable database (localhost).');
  process.exit(1);
}
const filesDir = mkdtempSync(path.join(tmpdir(), 'vestora-e2e-'));
process.env.FILES_DIR = filesDir;
process.env.WEB_ORIGINS = 'http://localhost:3000';
process.env.CORS_ORIGIN = '*';
process.env.TURNSTILE_SECRET_KEY = '';
process.env.COOKIE_DOMAIN = '';
process.env.COOKIE_SECURE = 'true';
process.env.REDIS_URL = '';

type Json = any;
let step = 0;
const log = (m: string) => console.log(`  ✓ ${++step}. ${m}`);
const keys = (o: object, expected: string) => assert.deepEqual(Object.keys(o).sort(), expected.split(' ').sort());
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;

async function main() {
  const { createApp } = await import('../src/app.js');
  const { prisma } = await import('../src/lib/prisma.js');
  const { cacheDel } = await import('../src/lib/cache.js');
  const { notifyHooks } = await import('../src/modules/vestora/core/notify.js');
  const analyst = await import('../src/modules/vestora/analyst.js');
  const { cleanupExpired } = await import('../src/modules/vestora/cleanup.js');
  const { saveFile, signedUrl } = await import('../src/modules/vestora/core/storage.js');

  const codes = new Map<string, string>();
  const mails: { to: string; subject: string; text: string }[] = [];
  notifyHooks.sms = (phone, code) => void codes.set(phone, code);
  notifyHooks.email = (mail) => void mails.push(mail);

  const server = http.createServer(createApp());
  await new Promise<void>((r) => server.listen(0, r));
  const origin = `http://localhost:${(server.address() as AddressInfo).port}`;

  let ipCounter = 0;
  /** Protita client alada IP (rate limit alada), cookie jar shoho */
  function client() {
    const ip = `10.${randomInt(250)}.${randomInt(250)}.${++ipCounter}`;
    const c = {
      cookie: '',
      async call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
        const isForm = body instanceof FormData;
        const r = await fetch(`${origin}/v1${url}`, {
          method,
          headers: {
            'x-forwarded-for': ip,
            ...(c.cookie ? { cookie: c.cookie } : {}),
            ...(body !== undefined && !isForm ? { 'content-type': 'application/json' } : {}),
            ...headers,
          },
          body: body === undefined ? undefined : isForm ? body : typeof body === 'string' ? body : JSON.stringify(body),
        });
        const setCookie = r.headers.get('set-cookie');
        if (setCookie) c.cookie = /vestora_session=;/.test(setCookie) ? '' : setCookie.split(';')[0]!;
        const text = await r.text();
        return { status: r.status, headers: r.headers, setCookie, body: (text ? JSON.parse(text) : null) as Json };
      },
      async ok(method: string, url: string, body?: unknown, status = 200) {
        const r = await c.call(method, url, body);
        assert.equal(r.status, status, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
        return r;
      },
      async fail(method: string, url: string, body: unknown, status: number, code: string) {
        const r = await c.call(method, url, body);
        assert.equal(r.status, status, `${method} ${url} expected ${status} ${code}, got ${r.status} ${JSON.stringify(r.body)}`);
        assert.equal(r.body?.error?.code, code, JSON.stringify(r.body));
        assert.equal(typeof r.body.error.message, 'string');
        return r.body.error as Json;
      },
    };
    return c;
  }

  const run = String(Date.now()).slice(-7);
  const email = `investor${run}@example.com`;
  const phone = `+88017${run}1`;
  const password = 'Testpass1!';
  const registerBody = {
    accountType: 'individual', fullName: 'Test Investor', entityName: null, country: 'BD', email, phone, password,
    acceptedRiskWarning: true, acceptedTerms: true,
  };
  const wrong = (code: string) => (code === '000000' ? '111111' : '000000');
  /** Cooldown opekkha na kore: pathanor shomoy pichiye dao */
  const ageSend = (id: string) =>
    prisma.vRegistration.update({ where: { id }, data: { codeSentAt: new Date(Date.now() - 61_000) } });

  try {
    // Ager majhpothe bondho howa run-er test commitment muche felo
    await prisma.vCommitment.deleteMany({ where: { paymentReference: { startsWith: 'E2E-' } } });

    /* ---------------- 1-3: registration ---------------- */
    const inv = client();
    const bad = await inv.fail('POST', '/auth/register', { ...registerBody, email: 'nope', password: 'short', acceptedTerms: false }, 422, 'validation_failed');
    assert.ok(bad.fields.email && bad.fields.password && bad.fields.acceptedTerms);
    const inst = await inv.fail('POST', '/auth/register', { ...registerBody, accountType: 'institutional' }, 422, 'validation_failed');
    assert.ok(inst.fields.entityName);
    await inv.fail('POST', '/auth/register', '{bad json', 422, 'validation_failed');

    const reg = await inv.ok('POST', '/auth/register', registerBody, 201);
    keys(reg.body, 'registrationId phone');
    keys(reg.body.phone, 'masked codeLength expiresAt resendAvailableAt');
    assert.match(reg.body.registrationId, /^reg_/);
    assert.equal(reg.body.phone.masked, `+880 •••• •••${phone.slice(-3)}`);
    assert.match(reg.body.phone.expiresAt, ISO);
    assert.equal(Date.parse(reg.body.phone.expiresAt) - Date.parse(reg.body.phone.resendAvailableAt), 540_000);
    const code1 = codes.get(phone)!;
    assert.match(code1, /^\d{6}$/);
    assert.ok(!JSON.stringify(reg.body).includes(code1));
    const stored = await prisma.vRegistration.findUniqueOrThrow({ where: { id: reg.body.registrationId } });
    assert.ok(!JSON.stringify(stored).includes(`"${code1}"`) && stored.passwordHash.startsWith('scrypt$'));
    assert.ok(stored.termsAcceptedAt && stored.termsVersion);
    log('register: validation + 201 shape, code hashed, never in response');

    const id = reg.body.registrationId as string;
    const soon = await inv.fail('POST', `/auth/register/${id}/otp/resend`, undefined, 429, 'resend_too_soon');
    assert.ok(soon.retryAfterSeconds > 0 && soon.retryAfterSeconds <= 60);
    const first = await inv.fail('POST', `/auth/register/${id}/otp/verify`, { code: wrong(code1) }, 400, 'otp_invalid');
    assert.equal(first.attemptsLeft, 4);
    for (const left of [3, 2, 1]) {
      assert.equal((await inv.fail('POST', `/auth/register/${id}/otp/verify`, { code: wrong(code1) }, 400, 'otp_invalid')).attemptsLeft, left);
    }
    const locked = await inv.fail('POST', `/auth/register/${id}/otp/verify`, { code: wrong(code1) }, 423, 'otp_locked');
    assert.equal(typeof locked.retryAfterSeconds, 'number');
    await inv.fail('POST', `/auth/register/${id}/otp/verify`, { code: code1 }, 423, 'otp_locked');
    log('otp: attemptsLeft, lock after 5, resend_too_soon');

    await ageSend(id);
    const resent = await inv.ok('POST', `/auth/register/${id}/otp/resend`);
    keys(resent.body, 'phone');
    await prisma.vRegistration.update({ where: { id }, data: { codeExpiresAt: new Date(Date.now() - 1000) } });
    await inv.fail('POST', `/auth/register/${id}/otp/verify`, { code: codes.get(phone) }, 410, 'otp_expired');
    for (let i = 0; i < 3; i++) {
      await ageSend(id);
      await inv.ok('POST', `/auth/register/${id}/otp/resend`);
    }
    await ageSend(id);
    const capped = await inv.fail('POST', `/auth/register/${id}/otp/resend`, undefined, 429, 'rate_limited');
    assert.ok(capped.retryAfterSeconds > 3000);
    log('otp: expired -> 410, resend works, 5 sends per hour');

    const verified = await inv.ok('POST', `/auth/register/${id}/otp/verify`, { code: codes.get(phone) });
    keys(verified.body, 'user');
    keys(verified.body.user, 'id accountType fullName entityName email emailVerified phone phoneVerified country kycStatus createdAt');
    assert.equal(verified.body.user.phoneVerified, true);
    assert.equal(verified.body.user.kycStatus, 'not_started');
    assert.match(verified.body.user.createdAt, ISO);
    assert.match(verified.setCookie!, /vestora_session=.+HttpOnly.*Secure.*SameSite=Lax/);
    assert.doesNotMatch(verified.setCookie!, /Max-Age|Expires/);
    await inv.fail('POST', `/auth/register/${id}/otp/verify`, { code: codes.get(phone) }, 404, 'registration_not_found');
    await inv.fail('POST', '/auth/register/reg_nope/otp/resend', undefined, 404, 'registration_not_found');
    await client().fail('POST', '/auth/register', { ...registerBody, phone: `+88018${run}1` }, 409, 'email_taken');
    await client().fail('POST', '/auth/register', { ...registerBody, email: `x${email}` }, 409, 'phone_taken');
    log('verify -> user + cookie; completed/taken errors');

    /* ---------------- 4-6: session ---------------- */
    assert.deepEqual((await inv.ok('GET', '/me')).body, verified.body);
    await client().fail('GET', '/me', undefined, 401, 'unauthenticated');
    const oldCookie = inv.cookie;
    const out = await inv.ok('POST', '/auth/logout', undefined, 204);
    assert.match(out.setCookie!, /vestora_session=;/);
    inv.cookie = oldCookie;
    await inv.fail('GET', '/me', undefined, 401, 'unauthenticated');
    await client().fail('POST', '/auth/logout', undefined, 401, 'unauthenticated');

    const a = await inv.fail('POST', '/auth/login', { email, password: 'Wrongpass1!' }, 401, 'invalid_credentials');
    const b = await client().fail('POST', '/auth/login', { email: `ghost${run}@example.com`, password }, 401, 'invalid_credentials');
    assert.equal(a.message, b.message);
    const remembered = await inv.ok('POST', '/auth/login', { email: email.toUpperCase(), password, remember: true });
    assert.match(remembered.setCookie!, /Max-Age=2592000/);
    log('me, logout, login (same error, remember 30 days)');

    const brute = client();
    const target = `brute${run}@example.com`;
    for (let i = 0; i < 10; i++) await brute.fail('POST', '/auth/login', { email: target, password }, 401, 'invalid_credentials');
    const lock = await brute.fail('POST', '/auth/login', { email: target, password }, 423, 'account_locked');
    assert.ok(lock.retryAfterSeconds > 800);
    const limited = client();
    let sawLimit: Json;
    for (let i = 0; i < 25 && !sawLimit; i++) {
      const r = await limited.call('POST', '/auth/login', { email: `r${i}${run}@example.com`, password });
      if (r.status === 429) sawLimit = r;
    }
    assert.equal(sawLimit.body.error.code, 'rate_limited');
    assert.ok(sawLimit.body.error.retryAfterSeconds > 0 && sawLimit.headers.get('retry-after'));
    log('account_locked after 10, rate_limited with Retry-After');

    /* ---------------- 7-8: password reset ---------------- */
    const other = client();
    await other.ok('POST', '/auth/login', { email, password });
    mails.length = 0;
    await client().ok('POST', '/auth/password/forgot', { email: `ghost${run}@example.com` }, 202);
    await client().ok('POST', '/auth/password/forgot', { email }, 202);
    for (let i = 0; i < 100 && !mails.length; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(mails.length, 1);
    const token = /#token=([A-Za-z0-9_-]+)/.exec(mails[0]!.text)![1]!;
    const anon = client();
    const weak = await anon.fail('POST', '/auth/password/reset', { token, password: 'weak' }, 422, 'validation_failed');
    assert.ok(weak.fields.password);
    await anon.fail('POST', '/auth/password/reset', { token: 'nonsense', password: 'Newpass2!' }, 400, 'token_invalid');
    await anon.ok('POST', '/auth/password/reset', { token, password: 'Newpass2!' }, 204);
    await anon.fail('POST', '/auth/password/reset', { token, password: 'Newpass2!' }, 400, 'token_invalid');
    await other.fail('GET', '/me', undefined, 401, 'unauthenticated');
    await inv.fail('GET', '/me', undefined, 401, 'unauthenticated');
    await inv.ok('POST', '/auth/login', { email, password: 'Newpass2!' });
    mails.length = 0;
    await client().ok('POST', '/auth/password/forgot', { email }, 202);
    for (let i = 0; i < 100 && !mails.length; i++) await new Promise((r) => setTimeout(r, 50));
    const token2 = /#token=([A-Za-z0-9_-]+)/.exec(mails[0]!.text)![1]!;
    await prisma.vAuthToken.updateMany({ where: { usedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await anon.fail('POST', '/auth/password/reset', { token: token2, password: 'Newpass3!' }, 410, 'token_expired');
    log('forgot always 202; reset ends sessions; invalid/expired token');

    /* ---------------- 9-11: opportunities ---------------- */
    await cacheDel('vs:catalog', 'vs:live');
    const listed = await client().ok('GET', '/opportunities');
    keys(listed.body, 'summary data nextCursor');
    keys(listed.body.summary, 'openCount targetTotalCents raisedTotalCents investorCount');
    assert.ok(listed.body.data.length >= 6, 'Run `npm run vestora:seed` on this database first');
    const card = listed.body.data.find((d: Json) => d.slug === 'northwind-agritech');
    keys(card, 'slug name initials logoUrl sector city country summary instrument projectedReturn termMonths minInvestmentCents targetRaiseCents raisedCents investorCount risk status opensAt closesAt');
    assert.equal(card.raisedCents, 91_200_000);
    assert.equal(card.investorCount, 418);
    assert.deepEqual(listed.body.summary, { openCount: 6, targetTotalCents: 1_030_000_000, raisedTotalCents: 607_300_000, investorCount: 2356 });
    assert.equal(listed.body.data[0].slug, 'tidewater-logistics');
    for (const sort of ['closing', 'funded', 'minimum', 'newest']) {
      const full = (await client().ok('GET', `/opportunities?sort=${sort}`)).body.data.map((d: Json) => d.slug);
      const paged: string[] = [];
      let cursor = '';
      do {
        const page = (await client().ok('GET', `/opportunities?sort=${sort}&limit=4${cursor ? `&cursor=${cursor}` : ''}`)).body;
        paged.push(...page.data.map((d: Json) => d.slug));
        assert.equal(page.summary.openCount, 6);
        cursor = page.nextCursor;
      } while (cursor);
      assert.deepEqual(paged, full, `pagination ${sort}`);
    }
    assert.equal((await client().ok('GET', '/opportunities?sector=energy')).body.data[0].slug, 'lumen-solar');
    assert.equal((await client().ok('GET', '/opportunities?q=kenya')).body.data[0].slug, 'northwind-agritech');
    assert.equal((await client().ok('GET', '/opportunities?risk=high')).body.data.length, 1);
    assert.deepEqual((await client().ok('GET', '/opportunities?status=closed')).body.data, []);
    await client().fail('GET', '/opportunities?sort=nope', undefined, 422, 'validation_failed');
    await client().fail('GET', '/opportunities?cursor=garbage', undefined, 422, 'validation_failed');
    log('list: summary, fields, filters, 4 sorts, cursor pagination');

    const detail = await client().ok('GET', '/opportunities/northwind-agritech');
    for (const k of 'founded employees overview highlights risks useOfFunds financials quarterlyRevenue diligence documents'.split(' ')) {
      assert.ok(k in detail.body, k);
    }
    keys(detail.body.documents[0], 'id title type sizeBytes locked');
    keys(detail.body.diligence[0], 'stage result completedAt');
    keys(detail.body.quarterlyRevenue[0], 'period revenueCents audited');
    assert.equal(detail.body.useOfFunds.reduce((n: number, u: Json) => n + u.percent, 0), 100);
    assert.ok(detail.body.documents.every((d: Json) => d.locked === true));
    await client().fail('GET', '/opportunities/nope', undefined, 404, 'not_found');
    await prisma.vOpportunity.update({ where: { slug: 'kite-learning' }, data: { publishedAt: null } });
    await cacheDel('vs:catalog');
    await client().fail('GET', '/opportunities/kite-learning', undefined, 404, 'not_found');
    await prisma.vOpportunity.update({ where: { slug: 'kite-learning' }, data: { publishedAt: new Date(Date.now() - 1000) } });
    await cacheDel('vs:catalog');

    const docPath = `/opportunities/northwind-agritech/documents/${detail.body.documents[0].id}`;
    await client().fail('GET', docPath, undefined, 401, 'unauthenticated');
    await inv.fail('GET', docPath, undefined, 403, 'kyc_required');
    await analyst.setKycStatus(prisma, email, 'approved');
    assert.equal((await inv.ok('GET', '/opportunities/northwind-agritech')).body.documents[0].locked, false);
    const link = await inv.ok('GET', docPath);
    keys(link.body, 'url expiresAt');
    assert.match(link.body.url, /signature=/);
    const minutes = (Date.parse(link.body.expiresAt) - Date.now()) / 60_000;
    assert.ok(minutes > 14 && minutes <= 15);
    const linkUrl = new URL(link.body.url);
    // Ei test-er nijer temp FILES_DIR, tai file-ta ekhane rakhi
    await saveFile(decodeURIComponent(linkUrl.pathname.replace('/v1/files/', '')), Buffer.from('%PDF-1.4\n% e2e\n'));
    const file = await fetch(origin + linkUrl.pathname + linkUrl.search);
    assert.equal(file.status, 200);
    assert.ok((await file.text()).startsWith('%PDF-'));
    linkUrl.searchParams.set('expires', String(Number(linkUrl.searchParams.get('expires')) + 999));
    assert.equal((await fetch(origin + linkUrl.pathname + linkUrl.search)).status, 403);
    const traversal = new URL(signedUrl('../package.json', 'x.json').url);
    assert.equal((await fetch(origin + traversal.pathname + traversal.search)).status, 404);
    await inv.fail('GET', '/opportunities/helix-diagnostics/documents/' + detail.body.documents[0].id, undefined, 404, 'not_found');
    assert.ok(await prisma.auditLog.findFirst({ where: { action: 'VESTORA_DOCUMENT_ACCESS', actorId: verified.body.user.id } }));
    log('detail locked/unlocked; signed download; tamper blocked; audit logged');

    /* ---------------- 12-14: homepage ---------------- */
    const demoUser = 'usr_DEMO000000';
    const opp = await prisma.vOpportunity.findUniqueOrThrow({ where: { slug: 'northwind-agritech' } });
    await prisma.vCommitment.create({
      data: {
        id: `cmt_${run}`, eventId: `evt_${run}`, userId: demoUser, opportunityId: opp.id, amountCents: 52_400n,
        status: 'in_escrow', paymentReference: `E2E-${run}`, investorCity: 'Dhaka', fundedAt: new Date(),
      },
    });
    await cacheDel('vs:catalog', 'vs:live');
    const live = await client().ok('GET', '/live');
    assert.equal(live.headers.get('cache-control'), 'public, max-age=5');
    keys(live.body, 'updatedAt committedTodayCents investorsToday flow nextClosing events');
    assert.equal(live.body.flow.intervalSeconds, 5);
    assert.equal(live.body.flow.pointsCents.length, 36);
    assert.ok(live.body.flow.pointsCents.slice(-2).includes(52_400));
    assert.ok(live.body.committedTodayCents >= 52_400 && live.body.investorsToday >= 1);
    keys(live.body.nextClosing, 'slug name closesAt fundedPercent');
    assert.equal(live.body.nextClosing.slug, 'tidewater-logistics');
    assert.equal(live.body.nextClosing.fundedPercent, 97);
    assert.equal(live.body.events.length, 3);
    keys(live.body.events[0], 'id type at investorCity amountCents opportunity');
    assert.equal(live.body.events[0].amountCents, 50_000);
    assert.ok(!JSON.stringify(live.body).includes('Demo Investor') && !JSON.stringify(live.body).includes(demoUser));
    await prisma.vCommitment.delete({ where: { id: `cmt_${run}` } });
    await cacheDel('vs:catalog', 'vs:live');

    await prisma.vStatsSnapshot.deleteMany({});
    const stats = await client().ok('GET', '/stats');
    assert.equal(stats.headers.get('cache-control'), 'public, max-age=3600');
    keys(stats.body, 'asOf raisedTotalCents companiesFunded verifiedInvestors countries medianDaysOpen diligence');
    keys(stats.body.diligence, 'periodMonths funnel declineReasons');
    assert.equal(stats.body.diligence.funnel.length, 5);
    assert.ok(stats.body.diligence.funnel.every((f: Json) => f.count >= 6));
    assert.equal(stats.body.countries, 2);
    const platform = await client().ok('GET', '/platform');
    assert.equal(platform.headers.get('cache-control'), 'public, max-age=86400');
    keys(platform.body, 'feePercentOfProfit currency legalName regulator licenceNumber escrowBank auditor supportEmail supportHours');
    assert.equal(platform.body.feePercentOfProfit, 2.5);
    log('live (36 points, rounded, anonymous), stats, platform');

    /* ---------------- 15: application ---------------- */
    const applicant = {
      company: {
        name: 'Northwind Agritech Ltd', country: 'KE', registrationNumber: `PVT-${run}`, website: '', sector: 'agriculture',
        annualRevenueBand: '1m_5m', raiseBand: '1m_3m',
      },
      contact: { fullName: 'Amina Otieno', jobTitle: 'CEO', email: `amina${run}@northwind.example`, phone: `+25471${run}` },
      confirmedAuthorised: true,
      acceptedTerms: true,
    };
    mails.length = 0;
    const company = client();
    const applied = await company.ok('POST', '/companies/applications', applicant, 201);
    keys(applied.body, 'applicationId reference status');
    assert.match(applied.body.reference, /^APP-\d{4}-\d{4,}$/);
    assert.equal(applied.body.status, 'received');
    assert.ok(mails[0]!.text.includes(applied.body.reference));
    await company.fail('POST', '/companies/applications', applicant, 409, 'duplicate_application');
    const missing = await company.fail('POST', '/companies/applications', { ...applicant, company: { ...applicant.company, sector: 'x' } }, 422, 'validation_failed');
    assert.ok(missing.fields['company.sector']);
    log('company application: reference, email, duplicate');

    /* ---------------- 16-17: invitation ---------------- */
    const reference = applied.body.reference as string;
    const invite = await analyst.inviteCompany(prisma, reference, { analystName: 'Farhan Rahman', analystEmail: 'farhan@vestora.example' });
    const shown = await company.ok('GET', `/company-invitations/${invite.token}`);
    keys(shown.body, 'companyName email expiresAt');
    await company.fail('GET', '/company-invitations/nope', undefined, 404, 'invite_invalid');
    const accept = { fullName: 'Amina Otieno', phone: applicant.contact.phone, password, acceptedTerms: true };
    await company.fail('POST', `/company-invitations/${invite.token}/accept`, { ...accept, password: 'x' }, 422, 'validation_failed');
    const accepted = await company.ok('POST', `/company-invitations/${invite.token}/accept`, accept, 201);
    keys(accepted.body, 'registrationId phone');
    const joined = await company.ok('POST', `/auth/register/${accepted.body.registrationId}/otp/verify`, { code: codes.get(applicant.contact.phone) });
    assert.equal(joined.body.user.accountType, 'company');
    assert.match(joined.body.user.companyId, /^cmp_/);
    await company.fail('GET', `/company-invitations/${invite.token}`, undefined, 409, 'invite_used');
    await company.fail('POST', `/company-invitations/${invite.token}/accept`, accept, 409, 'invite_used');
    const second = await client().ok('POST', '/companies/applications', { ...applicant, company: { ...applicant.company, registrationNumber: `EXP-${run}` }, contact: { ...applicant.contact, email: `late${run}@example.com` } }, 201);
    const expired = await analyst.inviteCompany(prisma, second.body.reference);
    await prisma.vInvitation.updateMany({ where: { email: `late${run}@example.com` }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await company.fail('GET', `/company-invitations/${expired.token}`, undefined, 410, 'invite_expired');
    log('invitation: view, accept, OTP -> company user; invalid/used/expired');

    /* ---------------- 18-20: company account ---------------- */
    await client().fail('GET', '/company/application', undefined, 401, 'unauthenticated');
    await inv.fail('GET', '/company/application', undefined, 403, 'forbidden');
    const tracker = await company.ok('GET', '/company/application');
    keys(tracker.body, 'reference status stages analyst opportunitySlug');
    assert.equal(tracker.body.status, 'in_review');
    assert.deepEqual(tracker.body.stages.map((s: Json) => s.state), ['done', 'current', 'next', 'next', 'next', 'next']);
    assert.match(tracker.body.stages[0].note, /^Received \d+ \w+/);
    assert.equal(tracker.body.stages[1].note, '0 of 7 uploaded');

    const checklist = await company.ok('GET', '/company/documents');
    assert.equal(checklist.body.data.length, 7);
    keys(checklist.body.data[0], 'type title status uploadedAt note');
    assert.equal(checklist.body.data[0].status, 'missing');
    const form = (type: string, bytes: Uint8Array<ArrayBuffer>, name = 'f.pdf') => {
      const f = new FormData();
      f.set('type', type);
      f.set('file', new Blob([bytes]), name);
      return f;
    };
    const pdf = new TextEncoder().encode('%PDF-1.4\n% test\n');
    const uploaded = await company.ok('POST', '/company/documents', form('audited_accounts', pdf), 201);
    keys(uploaded.body, 'type title status uploadedAt note');
    assert.equal(uploaded.body.status, 'submitted');
    await company.fail('POST', '/company/documents', form('audited_accounts', new TextEncoder().encode('hello')), 415, 'file_type_not_allowed');
    await company.fail('POST', '/company/documents', form('nope', pdf), 422, 'validation_failed');
    await company.fail('POST', '/company/documents', { type: 'cap_table' }, 422, 'validation_failed');
    const big = new Uint8Array(25 * 1024 * 1024 + 10);
    big.set(pdf);
    await company.fail('POST', '/company/documents', form('cap_table', big), 413, 'file_too_large');
    const huge = new Uint8Array(26 * 1024 * 1024);
    await company.fail('POST', '/company/documents', form('cap_table', huge), 413, 'file_too_large');
    const max = new Uint8Array(25 * 1024 * 1024);
    max.set(pdf);
    await company.ok('POST', '/company/documents', form('cap_table', max), 201);
    await analyst.reviewDocument(prisma, reference, 'audited_accounts', 'needs_changes', 'FY24 is missing the signature page');
    const after = (await company.ok('GET', '/company/documents')).body.data.find((d: Json) => d.type === 'audited_accounts');
    assert.equal(after.status, 'needs_changes');
    assert.equal(after.note, 'FY24 is missing the signature page');
    log('tracker + documents: checklist, upload, 413/415/422, review');

    await company.fail('GET', '/company/round', undefined, 404, 'not_found');
    await analyst.updateApplication(prisma, reference, { stage: 'diligence', note: 'Financial review in progress' });
    const diligence = await company.ok('GET', '/company/application');
    assert.equal(diligence.body.stages[2].state, 'current');
    assert.equal(diligence.body.stages[2].note, 'Financial review in progress');
    await prisma.vCompanyApplication.updateMany({ where: { opportunityId: opp.id }, data: { opportunityId: null } });
    await analyst.updateApplication(prisma, reference, { status: 'approved', opportunitySlug: 'northwind-agritech' });
    const round = await company.ok('GET', '/company/round');
    keys(round.body, 'opportunitySlug targetRaiseCents committedCents investorCount closesAt status fundsArriveAs firstReportDue');
    assert.equal(round.body.committedCents, 91_200_000);
    assert.equal(round.body.firstReportDue, '2027-06-30');
    const liveTracker = await company.ok('GET', '/company/application');
    assert.equal(liveTracker.body.status, 'live');
    assert.equal(liveTracker.body.opportunitySlug, 'northwind-agritech');
    assert.equal(liveTracker.body.stages[4].state, 'current');
    await analyst.updateApplication(prisma, reference, { status: 'declined', declineStage: 'financial_review', declineReason: 'Financials did not reconcile to bank records' });
    const declined = await company.ok('GET', '/company/application');
    assert.equal(declined.body.status, 'declined');
    assert.equal(declined.body.declineStage, 'financial_review');
    assert.ok(declined.body.declineReason);
    await prisma.vCompanyApplication.updateMany({ where: { reference }, data: { opportunityId: null } });
    log('round 404 -> published; tracker live/declined');

    /* ---------------- cross-cutting ---------------- */
    const preflight = await fetch(`${origin}/v1/auth/login`, { method: 'OPTIONS', headers: { origin: 'http://localhost:3000', 'access-control-request-method': 'POST' } });
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://localhost:3000');
    assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');
    const evil = await fetch(`${origin}/v1/platform`, { headers: { origin: 'https://evil.example' } });
    assert.equal(evil.headers.get('access-control-allow-origin'), null);
    const csrf = await inv.call('POST', '/auth/logout', undefined, { origin: 'https://evil.example' });
    assert.equal(csrf.status, 403);
    assert.equal(csrf.body.error.code, 'forbidden');
    await inv.ok('GET', '/me');
    await client().fail('GET', '/does-not-exist', undefined, 404, 'not_found');
    const spec = await (await fetch(`${origin}/openapi.v1.json`)).json() as Json;
    const operations = Object.values(spec.paths).reduce((n: number, p: any) => n + Object.keys(p).length, 0);
    assert.equal(operations, 21); // 20 endpoint; #19 = GET + POST
    assert.equal((await fetch(`${origin}/live`)).status, 200); // purono liveness probe
    const oldApi = await fetch(`${origin}/api/nope`);
    assert.equal(((await oldApi.json()) as Json).error.code, 'NOT_FOUND');
    await cleanupExpired();
    log('CORS, CSRF origin check, 404, Scalar spec (21 operations), old API untouched');

    console.log('\n  ALL /v1 CHECKS PASSED\n');
  } finally {
    server.closeAllConnections();
    server.close();
    await prisma.$disconnect();
    rmSync(filesDir, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error('\n  ✗ FAILED:', e);
  process.exit(1);
});
