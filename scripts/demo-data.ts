/**
 * Frontend developer-er jonno DEMO data: nijei API hit kore kore account, KYC, deposit, invest, payout, withdraw,
 * notification banay, ar prottek answer `DEMO_API_RESPONSES.md`-e, login `TEST_CREDENTIALS.local.md`-e rakhe.
 *
 *   npm run demo:data                      # shudhu localhost database
 *   npm run demo:data -- --allow-remote    # jene-shune remote (demo/test) database-e
 *
 * Age `npm run vestora:seed` (public site). `.env`-e DEMO_OTP ar CRYPTO_PROVIDER=test lage.
 * Shudhu NOTUN row jog kore; ager kono account ba data bodlay na, muche na. `demo_admin` thakle abar chole na.
 * Scheduler chalu hoy na (purono BDT investment-e haat pore na). Nokol taka: asol user-er database-e chalaio na.
 */
import 'dotenv/config';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { deflateSync } from 'node:zlib';

const dbUrl = process.env.DATABASE_URL ?? '';
const local = /@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl);
if (!dbUrl || (!local && !process.argv.includes('--allow-remote'))) {
  console.error('DATABASE_URL localhost na. Jene-shune remote (demo/test) database-e chalate: --allow-remote');
  process.exit(1);
}
const OTP = process.env.DEMO_OTP ?? '';
if (!/^\d{6}$/.test(OTP) || process.env.CRYPTO_PROVIDER !== 'test' || process.env.NODE_ENV === 'production') {
  console.error('.env-e DEMO_OTP (6 digit), CRYPTO_PROVIDER=test lage, ar NODE_ENV production hole cholbe na.');
  process.exit(1);
}
process.env.SCHEDULER_ENABLED = 'false';

const CREDENTIALS = process.env.DEMO_CREDENTIALS_FILE ?? 'TEST_CREDENTIALS.local.md';
const RESPONSES = process.env.DEMO_RESPONSES_FILE ?? 'DEMO_API_RESPONSES.md';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
type Json = any;

/* ------------------------------- recording ------------------------------- */

const sections: { title: string; entries: string[] }[] = [];
const section = (title: string) => {
  sections.push({ title, entries: [] });
  console.log(`\n${title}`);
};

const SECRET_KEYS = /^(accessToken|refreshToken|password|confirmPassword|currentPassword|newPassword)$/;
/** Token, password ar signed link file-e jay na; lomba list choto kora */
function clean(value: Json): Json {
  if (Array.isArray(value)) {
    const shown = value.slice(0, 3).map(clean);
    return value.length > 3 ? [...shown, `... aro ${value.length - 3} ta ei shape-er`] : shown;
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET_KEYS.test(k) && typeof v === 'string' ? `<${k}>` : clean(v)]));
  }
  if (typeof value === 'string') {
    return value
      .replace(/(statement-files\/)[^/]+/, '$1<signed-token>')
      .replace(/((signature|sig)=)[A-Za-z0-9_-]+/, '$1<signature>');
  }
  return value;
}
const block = (value: Json) => '```json\n' + JSON.stringify(clean(value), null, 2) + '\n```';

type Call = { token?: string; body?: unknown; form?: FormData; key?: boolean; userAgent?: string; expect?: number; show?: string; ip?: string };

async function main() {
  const { createApp } = await import('../src/app.js');
  const { prisma } = await import('../src/lib/prisma.js');
  const { logger } = await import('../src/lib/logger.js');
  const { hashPassword } = await import('../src/lib/password.js');
  const { demoDelays } = await import('../src/modules/investor-wallet/test.js');
  const { tronAddress } = await import('../src/modules/investor-wallet/chain.js');
  const { runPayoutTick } = await import('../src/modules/invest/payout.js');
  const { sendClosingSoon } = await import('../src/modules/notifications/jobs.js');
  const { invalidateCatalog } = await import('../src/modules/browse/catalog.js');
  const { notifyHooks } = await import('../src/modules/vestora/core/notify.js');
  const { seedBrowse } = await import('./seed-browse.js');
  logger.level = 'silent';
  notifyHooks.email = () => undefined;

  if (await prisma.user.findUnique({ where: { username: 'demo_admin' }, select: { id: true } })) {
    console.error('demo_admin age thekei ache: demo data age banano hoyeche. Kichu kora holo na.');
    process.exit(1);
  }

  const server = http.createServer(createApp());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const ip = () => `10.${randomInt(1, 250)}.${randomInt(1, 250)}.${randomInt(1, 250)}`;
  let calls = 0;

  async function api(method: string, path: string, o: Call = {}) {
    const headers: Record<string, string> = { 'x-forwarded-for': o.ip ?? ip(), 'user-agent': o.userAgent ?? CHROME };
    if (o.token) headers.authorization = `Bearer ${o.token}`;
    if (o.body !== undefined) headers['content-type'] = 'application/json';
    if (o.key) headers['idempotency-key'] = randomUUID();
    const res = await fetch(base + path, { method, headers, body: o.form ?? (o.body === undefined ? undefined : JSON.stringify(o.body)) });
    const text = await res.text();
    const body = (text ? JSON.parse(text) : null) as Json;
    calls++;
    const expected = o.expect ? res.status === o.expect : res.status < 300;
    if (!expected) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 300)}`);
    if (o.show) {
      const request: string[] = [];
      if (o.token) request.push('`Authorization: Bearer <accessToken>`');
      if (o.key) request.push('`Idempotency-Key: <uuid>`');
      sections.at(-1)!.entries.push(
        [
          `### ${o.show}`,
          '',
          `\`${method} ${clean(path)}\`${request.length ? `  \n${request.join(' · ')}` : ''}`,
          o.body !== undefined ? `\nRequest:\n\n${block(o.body)}` : '',
          o.form ? `\nRequest: \`multipart/form-data\` (${[...o.form.keys()].join(', ')})` : '',
          `\nResponse \`${res.status}\`${body === null ? ' (body nai)' : `:\n\n${block(body)}`}`,
          '',
        ].join('\n'),
      );
    }
    return body;
  }
  const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
  const SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1';
  const step = (m: string) => console.log(`  - ${m}`);

  /* ------------------------------- products -------------------------------- */
  section('Products (database-e seed)');
  await seedBrowse();
  invalidateCatalog();

  /* ------------------------------- accounts -------------------------------- */
  const newPassword = () => `Demo-${randomBytes(6).toString('base64url')}7a`;
  type Account = { username: string; password: string; mobile: string; role: string; what: string; id: string; token: string; refresh: string };
  const accounts: Account[] = [];

  const freeMobile = async (n: number) => {
    for (let i = n; i < n + 500; i += 10) {
      const mobile = `+88017000${String(i).padStart(5, '0')}`;
      if (!(await prisma.user.findUnique({ where: { mobile }, select: { id: true } }))) return mobile;
    }
    throw new Error('no free demo mobile number');
  };

  section('1-3. Sign-up (investor)');
  async function register(username: string, what: string, n: number, show = false): Promise<Account> {
    const password = newPassword();
    const mobile = await freeMobile(n);
    await api('POST', '/api/auth/register', { body: { username, password, confirmPassword: password, mobile, role: 'USER' }, show: show ? '1. Register' : undefined });
    const v = await api('POST', '/api/auth/otp/verify', { body: { mobile, code: OTP }, show: show ? '2. OTP verify (TokenResponse)' : undefined });
    const account = { username, password, mobile, role: 'USER', what, id: v.user.id, token: v.accessToken, refresh: v.refreshToken };
    accounts.push(account);
    step(username);
    return account;
  }
  const investor = await register('demo_investor', 'Shob data: balance, investment (active, calculating, paid, renewed, cancelled), history, notification, statement, watchlist', 201, true);
  const second = await register('demo_second', 'Approved, kichu balance; notun invest / withdraw nijer hate test korar jonno', 202);
  const fresh = await register('demo_new', 'Notun account: identity check shuru hoyni, shob faka', 203);
  const pending = await register('demo_pending', 'Identity check joma, admin review-er opekkhay', 204);
  const rejected = await register('demo_rejected', 'Identity check rejected: ID photo abar dite hobe', 205);
  const twofa = await register('demo_2fa', 'Two-step sign-in chalu: login-er por code', 206);
  const frozen = await register('demo_frozen', 'Account frozen: invest, deposit, withdraw 403 account_frozen', 207);

  const adminPassword = newPassword();
  const adminMobile = await freeMobile(299);
  const adminUser = await prisma.user.create({
    data: { publicId: String(randomInt(1_000_000_000, 10_000_000_000)), username: 'demo_admin', passwordHash: await hashPassword(adminPassword), mobile: adminMobile, role: 'ADMIN', status: 'ACTIVE', mobileVerifiedAt: new Date() },
  });
  const adminLogin = await api('POST', '/api/auth/login', { body: { username: 'demo_admin', password: adminPassword } });
  const admin = adminLogin.accessToken as string;
  accounts.push({ username: 'demo_admin', password: adminPassword, mobile: adminMobile, role: 'ADMIN', what: 'Admin API: KYC review, withdraw approve, payout, message, test control', id: adminUser.id, token: admin, refresh: adminLogin.refreshToken });

  section('4, 5, 6. Sign-in ar session');
  const login = (a: Account, o: Call = {}) => api('POST', '/api/auth/login', { body: { username: a.username, password: a.password, role: a.role }, ...o });
  const extra = await login(investor, { show: '4. Login' });
  const refreshed = await api('POST', '/api/auth/refresh', { body: { refreshToken: extra.refreshToken }, show: '5. Refresh' });
  await api('POST', '/api/auth/logout', { body: { refreshToken: refreshed.refreshToken }, show: '5a. Logout' });
  await api('GET', '/api/me', { token: investor.token, show: '6. Me' });
  await api('POST', '/api/auth/login', { body: { username: investor.username, password: 'WrongPass1' }, expect: 401, show: 'Error udahoron: bhul password' });
  await api('POST', '/api/auth/register', { body: {}, expect: 422, show: 'Error udahoron: validation' });

  /* --------------------------------- public -------------------------------- */
  section('9-15. Public site');
  const opps = await api('GET', '/api/opportunities?status=open&sort=closing&limit=50', { show: '9. Opportunities' });
  if (opps.data.length) await api('GET', `/api/opportunities/${opps.data[0].slug}`, { show: '10. Opportunity detail' });
  else console.log('  ! opportunities faka: age `npm run vestora:seed -- --allow-remote` chalao');
  await api('GET', '/api/live', { show: '12. Live panel' });
  await api('GET', '/api/stats', { show: '13. Stats' });
  await api('GET', '/api/platform', { show: '14. Platform' });
  await api('POST', '/api/companies/applications', {
    body: {
      company: { name: 'Demo SunHarvest Ltd', country: 'BD', registrationNumber: `DEMO-${randomInt(100_000, 999_999)}`, website: 'https://sunharvest.example', sector: 'energy', annualRevenueBand: '1m_5m', raiseBand: '250k_1m' },
      contact: { fullName: 'Nadia Karim', jobTitle: 'CEO', email: `demo${randomInt(1000, 9999)}@example.com`, phone: '+8801700000999' },
      confirmedAuthorised: true,
      acceptedTerms: true,
    },
    show: '15. Company application',
  });

  /* ----------------------------------- KYC --------------------------------- */
  section('18-23. Identity check');
  const png = (r: number, g: number, b: number) => {
    const crc = (buf: Buffer) => {
      let c = 0xffffffff;
      for (const x of buf) {
        c ^= x;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (type: string, data: Buffer) => {
      const head = Buffer.alloc(4);
      head.writeUInt32BE(data.length);
      const tail = Buffer.alloc(4);
      tail.writeUInt32BE(crc(Buffer.concat([Buffer.from(type), data])));
      return Buffer.concat([head, Buffer.from(type), data, tail]);
    };
    const [w, h] = [320, 200];
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr.set([8, 2, 0, 0, 0], 8);
    const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => [r, g, b]).flat())]);
    const image = deflateSync(Buffer.concat(Array.from({ length: h }, () => row)));
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', image), chunk('IEND', Buffer.alloc(0))]);
  };
  const photo = (r: number, g: number, b: number) => new Blob([new Uint8Array(png(r, g, b))], { type: 'image/png' });
  const slug = 'dhaka-tea-co-premium-blend';

  async function kyc(a: Account, fullName: string, show = false) {
    if (show) await api('GET', '/api/kyc', { token: a.token, show: '18. KYC (shuru-te)' });
    await api('PUT', '/api/kyc/personal', { token: a.token, body: { fullName, dateOfBirth: '1992-04-21', nationality: 'BD' }, show: show ? '19. Personal' : undefined });
    await api('PUT', '/api/kyc/address', { token: a.token, body: { line1: '12 Lake Road', line2: null, city: 'Dhaka', postcode: '1212', country: 'BD' }, show: show ? '20. Address' : undefined });
    const doc = new FormData();
    doc.append('type', 'national_id');
    doc.append('front', photo(40, 110, 200), 'front.png');
    doc.append('back', photo(30, 80, 150), 'back.png');
    await api('POST', '/api/kyc/document', { token: a.token, form: doc, show: show ? '21. Document' : undefined });
    const selfie = new FormData();
    selfie.append('selfie', photo(200, 150, 120), 'selfie.png');
    await api('POST', '/api/kyc/selfie', { token: a.token, form: selfie, show: show ? '22. Selfie' : undefined });
    await api('POST', '/api/kyc/submit', { token: a.token, body: { returnProductSlug: slug }, show: show ? '23. Submit' : undefined });
  }
  await kyc(investor, 'Amina Rahman', true);
  await kyc(second, 'Bashir Ahmed');
  await kyc(pending, 'Chaiti Das');
  await kyc(rejected, 'Dipu Karim');
  await kyc(twofa, 'Esha Sultana');
  await kyc(frozen, 'Farid Hasan');
  section('Admin: identity check review (A75-A78)');
  await api('GET', '/api/admin/kyc?status=pending', { token: admin, show: 'A75. Queue' });
  await api('GET', '/api/admin/kyc/reject-reasons', { token: admin, show: 'Reject reasons' });
  await api('GET', `/api/admin/kyc/${investor.id}`, { token: admin, show: 'A76. Review' });
  for (const a of [investor, second, twofa, frozen]) {
    await api('POST', `/api/admin/kyc/${a.id}/approve`, { token: admin, body: {}, show: a === investor ? 'A77. Approve' : undefined });
  }
  await api('POST', `/api/admin/kyc/${rejected.id}/reject`, { token: admin, body: { reasonCode: 'document_blurry' }, show: 'A78. Reject' });
  await api('GET', '/api/kyc', { token: rejected.token, show: '18. KYC (rejected obostha, demo_rejected)' });
  await api('GET', '/api/kyc', { token: investor.token, show: '18. KYC (approved)' });
  const documentOpp = opps.data[0]?.slug;
  if (documentOpp) {
    const detail = await api('GET', `/api/opportunities/${documentOpp}`, { token: investor.token });
    if (detail.documents?.length) await api('GET', `/api/opportunities/${documentOpp}/documents/${detail.documents[0].id}`, { token: investor.token, show: '11. Data room document (approved KYC)' });
  }
  step('KYC: 4 approved, 1 pending, 1 rejected');

  /* --------------------------------- wallet -------------------------------- */
  section('36, 37, A105. Deposit');
  await api('POST', '/api/admin/test/networks/open', { token: admin, show: 'Test: shob coin pair khola (admin)' });
  await api('GET', '/api/wallet/summary', { token: fresh.token, show: '16. Wallet summary (faka)' });
  await api('GET', '/api/wallet/deposit-options', { token: investor.token, show: '36. Deposit options' });
  await api('GET', '/api/wallet/deposit-address?asset=USDT&network=BEP20', { token: investor.token, show: '37. Deposit address (BNB Chain)' });
  await api('GET', '/api/wallet/deposit-address?asset=USDC&network=TRC20', { token: investor.token });
  await api('GET', '/api/wallet/deposit-address?asset=USDT&network=BEP20', { token: fresh.token, expect: 403, show: 'Error udahoron: kyc_required' });
  demoDelays.depositMs = 300;
  const deposit = (a: Account, amountCents: number, show?: string, asset = 'USDT', network = 'BEP20') =>
    api('POST', `/api/admin/test/investors/${a.id}/fake-deposit`, { token: admin, body: { asset, network, amountCents }, show });
  await deposit(investor, 1_000_000, 'A105. Fake deposit $10,000');
  await deposit(investor, 150_000, undefined, 'USDC', 'TRC20');
  await deposit(investor, 1_500, undefined); // $20-er kom: failed
  await deposit(second, 200_000);
  await deposit(twofa, 100_000);
  await deposit(frozen, 50_000);
  await new Promise((r) => setTimeout(r, 6_000));
  demoDelays.depositMs = 3_600_000; // script shesh porjonto "pending"-ei thake
  await deposit(investor, 25_000);
  step('deposit: completed, failed, pending');

  /* --------------------------------- browse -------------------------------- */
  section('24-33. Browse');
  const t = investor.token;
  for (const s of [slug, 'nakshi-wear-kantha-scarf', 'sylhet-crafts-cane-chair', 'sylhet-crafts-bamboo-lamp']) {
    await api('PUT', `/api/watchlist/${s}`, { token: t, show: s === slug ? '32. Watchlist save' : undefined });
  }
  await api('PUT', `/api/watchlist/${slug}`, { token: second.token });
  await api('PUT', '/api/watchlist/nakshi-wear-kantha-scarf', { token: second.token });
  await api('GET', '/api/products', { token: t, show: '24. Products' });
  await api('GET', '/api/products?category=food_and_drink&plan=low_risk&sort=most_funded', { token: t, show: '24. Products (filter)' });
  const product = await api('GET', `/api/products/${slug}`, { token: t, show: '25. Product detail' });
  if (product.documents.length) await api('GET', `/api/products/${slug}/documents/${product.documents[0].id}`, { token: t, show: '25a. Document link' });
  for (const range of ['1D', '1M']) await api('GET', `/api/products/${slug}/unit-value?range=${range}`, { token: t, show: `26. Unit value ${range}` });
  for (const range of ['30D', '6M']) await api('GET', `/api/products/${slug}/sales?range=${range}`, { token: t, show: `27. Sales ${range}` });
  section('29, 30, A63. Update ar prosno');
  await api('POST', `/api/admin/products/${slug}/updates`, { token: admin, body: { title: 'Winter harvest is in', body: 'We collected the winter harvest this week.\nPacking starts on Monday.' }, show: 'A63. Company update post (admin)' });
  await api('GET', `/api/products/${slug}/updates`, { token: t, show: '29. Updates' });
  await api('POST', `/api/products/${slug}/questions`, { token: t, body: { body: 'Where is the tea packed?' }, show: '30a. Ask a question' });
  const asked = await api('POST', `/api/products/${slug}/questions`, { token: second.token, body: { body: 'How often are the sales numbers updated?' } });
  // Uttor deyar admin route ekhono nai
  await prisma.listingQuestion.update({ where: { id: asked.id }, data: { answerBody: 'Every hour, as the shops report their sales.', answeredAt: new Date() } });
  await api('GET', `/api/products/${slug}/questions`, { token: t, show: '30. Questions' });
  await api('GET', '/api/companies/dhaka-tea-co', { token: t, show: '31. Company' });
  await api('GET', '/api/watchlist', { token: t, show: '32a. Watchlist' });

  /* --------------------------------- invest -------------------------------- */
  section('28, 44-46. Invest');
  await api('GET', `/api/products/${slug}/estimate?plan=low_risk&lockDays=15&amountCents=100000`, { token: t, show: '28. Estimate (low risk)' });
  await api('GET', `/api/products/${slug}/estimate?plan=high_risk&lockDays=1&amountCents=100000`, { token: t, show: '28. Estimate (high risk)' });
  const invest = (a: Account, productSlug: string, plan: 'high_risk' | 'low_risk', lockDays: number, amountCents: number, autoRenew = false, show?: string) =>
    api('POST', '/api/investments', { token: a.token, key: true, body: { productSlug, plan, lockDays, amountCents, autoRenew, acceptedRisk: true }, show });
  const payNow = async (id: string, factor: number, show?: string) => {
    const current = await api('GET', `/api/investments/${id}`, { token: t });
    return api('POST', `/api/admin/test/investments/${id}/pay-out-now`, { token: admin, body: { endUnitValue: Number((current.startUnitValue * factor).toFixed(6)) }, show });
  };
  const profit = await invest(investor, slug, 'high_risk', 1, 100_000, false, '44. Invest');
  await payNow(profit.id, 1.03, 'A104. Test: ekhuni payout (labh)');
  const loss = await invest(investor, slug, 'high_risk', 1, 50_000);
  await payNow(loss.id, 0.985);
  const floor = await invest(investor, 'sylhet-crafts-cane-chair', 'low_risk', 7, 40_000);
  await payNow(floor.id, 0.97);
  const renewing = await invest(investor, slug, 'high_risk', 1, 30_000, true);
  await payNow(renewing.id, 1.02);
  // Auto-renew bad: campaign pause thaka obosthay payout
  const skipped = await invest(investor, 'nakshi-wear-kantha-scarf', 'high_risk', 1, 20_000, true);
  await api('POST', '/api/admin/products/nakshi-wear-kantha-scarf/campaign/pause', { token: admin, body: { reason: 'Demo: short pause.' }, show: 'A42. Campaign pause (admin)' });
  await api('POST', '/api/investments', { token: second.token, key: true, expect: 409, body: { productSlug: 'nakshi-wear-kantha-scarf', plan: 'high_risk', lockDays: 1, amountCents: 10_000, autoRenew: false, acceptedRisk: true }, show: 'Error udahoron: campaign_paused' });
  await payNow(skipped.id, 1.01);
  await api('POST', '/api/admin/products/nakshi-wear-kantha-scarf/campaign/resume', { token: admin, body: { reason: 'Demo: open again.' }, show: 'A43. Campaign resume (admin)' });

  const locked = await invest(investor, slug, 'low_risk', 15, 80_000, true);
  await api('PATCH', `/api/investments/${locked.id}`, { token: t, body: { autoRenew: false }, show: '46. Auto-renew off' });
  await api('PATCH', `/api/investments/${locked.id}`, { token: t, body: { autoRenew: true } });
  await invest(investor, slug, 'high_risk', 1, 20_000);
  await invest(investor, 'sylhet-crafts-cane-chair', 'low_risk', 7, 25_000);
  const cancel = await invest(investor, slug, 'high_risk', 1, 15_000);
  await api('POST', `/api/investments/${cancel.id}/cancel`, { token: t, key: true, show: '45. Cancel (15 minute-er moddhe)' });
  await invest(second, slug, 'low_risk', 7, 50_000);
  await invest(twofa, slug, 'high_risk', 1, 20_000);
  await api('POST', '/api/investments', { token: second.token, key: true, expect: 422, body: { productSlug: slug, plan: 'high_risk', lockDays: 1, amountCents: 100, autoRenew: false, acceptedRisk: true }, show: 'Error udahoron: below_minimum' });
  await api('POST', '/api/investments', { token: second.token, key: true, expect: 422, body: { productSlug: slug, plan: 'high_risk', lockDays: 1, amountCents: 400_000, autoRenew: false, acceptedRisk: true }, show: 'Error udahoron: insufficient_funds' });

  // "calculating": timer shesh, kintu ekta sales period flag kora
  const stuck = await invest(investor, 'nakshi-wear-kantha-scarf', 'high_risk', 1, 25_000);
  const past = new Date(Date.now() - 30 * HOUR);
  const matured = new Date(past.getTime() + DAY);
  await prisma.listedInvestment.update({ where: { id: stuck.id }, data: { createdAt: past, maturesAt: matured, cancellableUntil: new Date(past.getTime() + 15 * 60_000) } });
  await prisma.listedInvestmentEvent.updateMany({ where: { investmentId: stuck.id }, data: { at: past } });
  const scarf = await prisma.listedProduct.findUniqueOrThrow({ where: { slug: 'nakshi-wear-kantha-scarf' } });
  const hourStart = (ms: number) => new Date(Math.floor(ms / HOUR) * HOUR);
  const flaggedPeriod = hourStart(past.getTime() + 3 * HOUR);
  const released = hourStart(past.getTime() - 20 * HOUR);
  await prisma.salesRow.updateMany({ where: { productId: scarf.id, period: { in: [flaggedPeriod, released] } }, data: { flag: 'unusual_value' } });
  await runPayoutTick();
  step('investment: paid (labh, loss, floor), renewed, renew skipped, active, cancelled, calculating');

  section('47-50. Portfolio');
  await api('GET', '/api/wallet/summary', { token: t, show: '16. Wallet summary' });
  await api('GET', '/api/portfolio/summary', { token: t, show: '47. Portfolio summary' });
  const active = await api('GET', '/api/investments?status=active', { token: t, show: '48. Active' });
  await api('GET', '/api/investments?status=completed', { token: t, show: '48. Completed' });
  await api('GET', '/api/investments?status=cancelled', { token: t, show: '48. Cancelled' });
  await api('GET', `/api/investments/${renewing.id}`, { token: t, show: '49. Investment (paid out + renewed)' });
  await api('GET', `/api/investments/${stuck.id}`, { token: t, show: '49. Investment (calculating)' });
  await api('GET', `/api/investments/${renewing.id}/events`, { token: t, show: '50. Events' });
  await api('GET', '/api/home', { token: t, show: '33. Home' });
  if (!active.data.length) throw new Error('no active investment');

  section('Admin: payout (A54, A99-A101, A103)');
  await api('GET', '/api/admin/payouts/stuck', { token: admin, show: 'A99. Stuck payouts' });
  await api('POST', `/api/admin/investments/${stuck.id}/payout`, { token: admin, body: { reason: 'Demo preview.', useLatestData: true, dryRun: true }, expect: 200, show: 'A100. Payout preview (dryRun)' });
  await api('POST', `/api/admin/products/nakshi-wear-kantha-scarf/sales/${released.toISOString()}/release`, { token: admin, body: { reason: 'Checked with the company.' }, show: 'A54. Flag kora sales period release' });
  const toMature = await invest(second, slug, 'high_risk', 1, 10_000);
  await api('POST', `/api/admin/test/investments/${toMature.id}/mature`, { token: admin, show: 'A103. Test: timer shesh' });
  const toCancel = await invest(second, slug, 'high_risk', 1, 10_000);
  await api('POST', `/api/admin/investments/${toCancel.id}/cancel`, { token: admin, body: { reason: 'Asked by phone.' }, show: 'A101. Admin cancel' });
  await api('POST', `/api/admin/investments/${profit.id}/adjust`, { token: admin, body: { endUnitValue: 104, reason: 'Demo correction preview.', dryRun: true }, show: 'Payout correction preview' });

  /* ------------------------------- withdrawals ----------------------------- */
  section('38-43. Withdrawal address ar withdraw');
  const addAddress = async (label: string, seed: number, show?: string) => {
    const made = await api('POST', '/api/withdrawal-addresses', { token: t, key: true, body: { label, asset: 'USDT', network: 'TRC20', address: tronAddress(randomBytes(20).fill(seed, 0, 2)) }, show: show ? '42. Add address' : undefined });
    await api('POST', `/api/withdrawal-addresses/${made.id}/confirm`, { token: t, body: { code: OTP }, show: show ? '42a. Confirm address' : undefined });
    return made.id as string;
  };
  const ready = await addAddress('My Trust Wallet', 1, 'show');
  await prisma.withdrawalAddress.update({ where: { id: ready }, data: { readyAt: new Date(Date.now() - 1000) } }); // 24 ghonta cooling off paar
  await addAddress('New exchange address', 2);
  await api('GET', '/api/withdrawal-addresses', { token: t, show: '41. Saved addresses (ready + cooling_off)' });
  const throwaway = await addAddress('Old wallet', 3);
  await api('DELETE', `/api/withdrawal-addresses/${throwaway}`, { token: t, show: '43. Remove address' });
  const withdraw = async (amountCents: number, show = false) => {
    const quote = await api('GET', `/api/wallet/withdrawals/quote?amountCents=${amountCents}&addressId=${ready}`, { token: t, show: show ? '38. Quote' : undefined });
    const made = await api('POST', '/api/wallet/withdrawals', { token: t, key: true, body: { amountCents, addressId: ready, quoteId: quote.quoteId }, show: show ? '39. Withdraw (SMS code)' : undefined });
    await api('POST', `/api/wallet/withdrawals/${made.id}/confirm`, { token: t, body: { code: OTP }, show: show ? '40. Confirm code' : undefined });
    return made.id as string;
  };
  const sent = await withdraw(20_000, true);
  const refused = await withdraw(5_000);
  await withdraw(7_500); // admin review-er opekkhay thake
  const held = await withdraw(6_000);
  section('Admin: withdrawal review (A87-A95)');
  await api('GET', '/api/admin/crypto/withdrawals?reviewStatus=awaiting_review', { token: admin, show: 'A87. Review queue' });
  await api('GET', `/api/admin/crypto/withdrawals/${sent}`, { token: admin, show: 'A88. Review' });
  await api('POST', `/api/admin/crypto/withdrawals/${sent}/approve`, { token: admin, key: true, body: { reason: 'Checked.' }, show: 'A89. Approve' });
  await api('POST', `/api/admin/test/withdrawals/${sent}/complete`, { token: admin, body: { status: 'completed' }, show: 'Test: withdraw shesh' });
  await api('POST', `/api/admin/crypto/withdrawals/${refused}/reject`, { token: admin, key: true, body: { reason: "We couldn't confirm this address belongs to you." }, show: 'A91. Reject' });
  await api('POST', `/api/admin/crypto/withdrawals/${held}/hold`, { token: admin, body: { note: 'Checking with the investor.' }, show: 'A92. Hold' });
  await api('GET', '/api/admin/settings/networks', { token: admin, show: 'A94. Coin settings' });
  await api('PUT', '/api/admin/settings/networks/USDC/ERC20', { token: admin, body: { reason: 'Demo: typical time.', typicalMinutes: 10 }, show: 'A95. Coin setting change' });
  const history = await api('GET', '/api/wallet/transactions?limit=100', { token: t, show: '34. History' });
  await api('GET', `/api/wallet/transactions/${history.data.find((x: Json) => x.type === 'withdrawal' && x.status === 'completed').id}`, { token: t, show: '35. Transaction' });
  step('withdraw: completed, rejected, awaiting review, on hold');

  /* ------------------------------ statements ------------------------------- */
  // Statement shudhu shesh howa mash-er: prothom deposit ar prothom payout-ke ager mash-e nei
  const now = new Date();
  const lastMonth = (day: number, hour = 10) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, day, hour));
  const firstDeposit = await prisma.walletTransaction.findFirstOrThrow({ where: { userId: investor.id, type: 'deposit', status: 'completed' }, orderBy: { createdAt: 'asc' } });
  await prisma.walletTransaction.update({ where: { id: firstDeposit.id }, data: { createdAt: lastMonth(5), completedAt: lastMonth(5, 11) } });
  const [start, end] = [lastMonth(10), lastMonth(11)];
  await prisma.listedInvestment.update({ where: { id: profit.id }, data: { createdAt: start, maturesAt: end, cancellableUntil: new Date(start.getTime() + 15 * 60_000), paidOutAt: end } });
  await prisma.walletTransaction.updateMany({ where: { investmentId: profit.id, type: 'invest' }, data: { createdAt: start, completedAt: start } });
  await prisma.walletTransaction.updateMany({ where: { investmentId: profit.id, type: { in: ['payout', 'transaction_fee'] } }, data: { createdAt: end, completedAt: end } });
  for (const type of ['invested', 'started', 'paid_out'] as const) {
    await prisma.listedInvestmentEvent.updateMany({ where: { investmentId: profit.id, type }, data: { at: type === 'paid_out' ? end : start } });
  }

  /* ----------------------------- notifications ----------------------------- */
  section('closing_soon, A111 message');
  const closing = await prisma.listedProduct.create({
    data: {
      slug: 'nakshi-wear-eid-collection',
      name: 'Eid collection',
      companyId: scarf.companyId,
      category: 'clothing',
      description: 'A short demo round that closes within a day.',
      plans: ['high_risk'],
      investorSharePercent: 40,
      minInvestmentCents: 5_000n,
      maxInvestmentCents: 200_000n,
      forecastMinPercent: 0,
      forecastMaxPercent: 4,
      publishedAt: new Date(Date.now() - 2 * DAY),
      campaigns: { create: { status: 'live', targetCapCents: 1_000_000n, startsAt: new Date(Date.now() - 2 * DAY), endsAt: new Date(Date.now() + 22 * HOUR) } },
      formulas: { create: { effectiveFrom: new Date(Date.now() - 2 * DAY) } },
    },
  });
  invalidateCatalog();
  await api('PUT', `/api/watchlist/${closing.slug}`, { token: t });
  await sendClosingSoon();
  const message = { audience: { type: 'investors', investorIds: accounts.filter((a) => a.role === 'USER').map((a) => a.id) }, title: 'Welcome to the demo', body: 'This is a test account. The money here is not real.', link: { kind: 'none' } };
  await api('POST', '/api/admin/messages', { token: admin, key: true, body: { ...message, dryRun: true }, show: 'A111. Message preview (dryRun)' });
  await api('POST', '/api/admin/messages', { token: admin, key: true, body: message, show: 'A111. Message send' });
  await api('GET', '/api/admin/messages', { token: admin, show: 'A111. Sent messages' });

  section('51-53. Notification');
  await login(investor, { userAgent: SAFARI }); // notun device: new_device notification
  await api('GET', '/api/notifications/unread-count', { token: t, show: '17. Unread count' });
  const notes = await api('GET', '/api/notifications?limit=50', { token: t, show: '51. Notifications' });
  await api('POST', '/api/notifications/read', { token: t, body: { ids: notes.data.slice(-3).map((n: Json) => n.id) }, show: '52. Mark read' });
  await api('GET', '/api/me/notification-settings', { token: t, show: '53. Email settings' });
  await api('PUT', '/api/me/notification-settings', { token: t, body: { email: { investments: true, wallet: true, watchlist: false, companyUpdates: true } }, show: '53. Email settings save' });

  section('54, 55. Statement');
  const statements = await api('GET', '/api/statements', { token: t, show: '54. Statements' });
  if (statements.length) await api('GET', `/api/statements/${statements[0].id}/download`, { token: t, show: '55. Download link (5 minute)' });

  section('56-59. Security');
  const phone = await login(second, { userAgent: SAFARI });
  const devices = await api('GET', '/api/me/devices', { token: second.token, show: '56. Devices' });
  const other = devices.find((d: Json) => !d.current);
  if (other && phone) await api('DELETE', `/api/me/devices/${other.id}`, { token: second.token, show: '56. Sign out a device' });
  const setup = await api('POST', '/api/me/2fa/setup', { token: twofa.token, show: '57. Two-step setup' });
  await api('POST', '/api/me/2fa/confirm', { token: twofa.token, body: { id: setup.id, code: OTP }, show: '57. Two-step confirm' });
  const challenge = await login(twofa, { show: '59. Login (two-step chalu: challenge)' });
  await api('POST', '/api/auth/login/2fa', { body: { challengeId: challenge.twoFactor.challengeId, code: OTP }, show: '59. Login code' });
  const temporary = newPassword();
  await api('PUT', '/api/me/password', { token: second.token, body: { currentPassword: second.password, newPassword: temporary }, show: '58. Password change' });
  await api('PUT', '/api/me/password', { token: second.token, body: { currentPassword: temporary, newPassword: second.password } });
  await api('POST', '/api/auth/password/forgot', { body: { mobile: fresh.mobile }, show: '7. Password forgot' });
  await api('POST', '/api/auth/password/reset', { body: { mobile: fresh.mobile, code: OTP, password: fresh.password }, show: '8. Password reset' });

  section('Frozen account');
  await prisma.user.update({ where: { id: frozen.id }, data: { accountStatus: 'frozen' } }); // freeze-er admin route (A70) ekhono nai
  await api('GET', '/api/me', { token: frozen.token, show: '6. Me (frozen)' });
  await api('POST', '/api/investments', { token: frozen.token, key: true, expect: 403, body: { productSlug: slug, plan: 'high_risk', lockDays: 1, amountCents: 10_000, autoRenew: false, acceptedRisk: true }, show: 'Error udahoron: account_frozen' });
  await runPayoutTick();

  /* --------------------------------- files --------------------------------- */
  const today = new Date().toISOString().slice(0, 10);
  writeFileSync(
    CREDENTIALS,
    [
      '# Demo login (git-e jay na)',
      '',
      `Banano: ${today}. Nokol account, nokol taka. Shob SMS code: \`.env\`-er \`DEMO_OTP\` (**${OTP}**).`,
      '',
      'Login: `POST /api/auth/login` `{ "username", "password", "role" }`. Website-e username ar password.',
      '',
      '| Username | Password | Mobile | Role | Ki dekhte parbe |',
      '| --- | --- | --- | --- | --- |',
      ...accounts.map((a) => `| \`${a.username}\` | \`${a.password}\` | \`${a.mobile}\` | ${a.role} | ${a.what} |`),
      '',
      'demo_2fa: password-er por code chay. demo_admin shudhu admin API-te (website investor app admin account nei na).',
      '',
    ].join('\n'),
  );
  writeFileSync(
    RESPONSES,
    [
      '# API response udahoron (demo data theke)',
      '',
      `Banano: ${today}, \`npm run demo:data\`. Prottek-ta asol request ar answer. Token, password ar signed link lukano; lomba list-er prothom 3 ta.`,
      '',
      'Base URL `<server>/api`. Money integer USD cents. Somoy ISO 8601 UTC. Puro endpoint list: server-er `/docs`.',
      '',
      '## Suchi',
      '',
      ...sections.filter((s) => s.entries.length).flatMap((s) => [`- **${s.title}**`, ...s.entries.map((e) => `  - ${e.split('\n')[0]!.replace('### ', '')}`)]),
      '',
      ...sections.filter((s) => s.entries.length).flatMap((s) => [`## ${s.title}`, '', ...s.entries]),
    ].join('\n'),
  );

  server.close();
  await prisma.$disconnect();
  console.log(`\n${calls} ta API call safol. Login: ${CREDENTIALS}  Response: ${RESPONSES}`);
  process.exit(0);
}

main().catch((e) => {
  console.error('\nTHEME GECHE:', e instanceof Error ? e.message : e);
  process.exit(1);
});
