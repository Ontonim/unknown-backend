/**
 * End-to-end test: puro flow ekta DISPOSABLE database-e cholay (deposit -> company -> product -> invest ->
 * daily accrual -> release -> repayment -> auto payout -> cash out -> cancel/refund, concurrency).
 *
 *   DATABASE_URL=postgresql://postgres@localhost:5432/testdb DIRECT_URL=... npm run db:migrate
 *   DATABASE_URL=postgresql://postgres@localhost:5432/testdb npm run e2e
 *
 * Supabase/production database-e KOKHONO chalaio na (data/taka toiri kore). Script supabase URL dekhle ashe-i na.
 */
import 'dotenv/config';
// .env-er DEMO_OTP test-e na: test-er code gulo random hote hobe
process.env.DEMO_OTP = '';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { randomInt } from 'node:crypto';
import http from 'node:http';

const dbUrl = process.env.DATABASE_URL ?? '';
if (!dbUrl || /supabase|pooler|amazonaws|neon\.tech/i.test(dbUrl) || !/localhost|127\.0\.0\.1/.test(dbUrl)) {
  console.error('Refusing to run: DATABASE_URL must point to a LOCAL disposable database (localhost).');
  process.exit(1);
}
process.env.SCHEDULER_ENABLED = 'false'; // tick amra nijera chalabo

type Json = any;
const log = (m: string) => console.log(`  ✓ ${m}`);

async function main() {
  const { createApp } = await import('../src/app.js');
  const { prisma } = await import('../src/lib/prisma.js');
  const { hashPassword } = await import('../src/lib/password.js');

  const { initRealtime } = await import('../src/lib/realtime.js');
  const srv = http.createServer(createApp());
  initRealtime(srv);
  srv.listen(0);
  const base = `http://localhost:${(srv.address() as AddressInfo).port}`;

  async function call(method: string, path: string, token?: string, body?: unknown): Promise<{ status: number; body: Json }> {
    const r = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null };
  }
  const ok = async (method: string, path: string, token?: string, body?: unknown, expect = 200): Promise<Json> => {
    const r = await call(method, path, token, body);
    assert.equal(r.status, expect, `${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  const fail = async (method: string, path: string, token: string | undefined, body: unknown, status: number, code: string) => {
    const r = await call(method, path, token, body);
    assert.equal(r.status, status, `${method} ${path} expected ${status}, got ${r.status} ${JSON.stringify(r.body)}`);
    assert.equal(r.body?.error?.code, code, `${method} ${path} expected code ${code}, got ${JSON.stringify(r.body)}`);
  };

  const suffix = String(Date.now()).slice(-6);
  const pw = 'Passw0rd!x';
  const mk = async (name: string, role: 'USER' | 'COMPANY' | 'MODERATOR' | 'ADMIN') => {
    const username = `${name}_${suffix}`;
    await prisma.user.create({
      data: {
        publicId: String(randomInt(1_000_000_000, 10_000_000_000)),
        username,
        mobile: `+88017${String(randomInt(10_000_000, 99_999_999))}`,
        passwordHash: await hashPassword(pw),
        role: role as any,
        status: 'ACTIVE',
        mobileVerifiedAt: new Date(),
      },
    });
    const s = await ok('POST', '/api/auth/login', undefined, { username, password: pw });
    return { token: s.accessToken as string, id: s.user.id as string };
  };

  const admin = await mk('adm', 'ADMIN');
  const mod = await mk('mod', 'MODERATOR');
  const comp = await mk('comp', 'COMPANY');
  const u1 = await mk('usr1', 'USER');
  const u2 = await mk('usr2', 'USER');
  const u3 = await mk('usr3', 'USER');
  let trx = 0;
  const fund = async (who: { token: string }, amount: number) => {
    const d = await ok('POST', '/api/deposits', who.token, { amount, method: 'BKASH', trxId: `E2E${suffix}${++trx}X` }, 201);
    await ok('POST', `/api/legacy/admin/deposits/${d.id}/approve`, admin.token);
  };
  const wallet = (who: { token: string }) => ok('GET', '/api/wallet', who.token);
  const balanced = async (when: string) => {
    const s = await ok('GET', '/api/legacy/admin/finance/summary', admin.token);
    assert.equal(s.balanced, true, `books not balanced ${when}: ${JSON.stringify(s)}`);
  };

  console.log('1. Permissions');
  await fail('POST', '/api/legacy/company/apply', u1.token, { name: 'x', address: 'abcde' }, 403, 'FORBIDDEN');
  await fail('POST', '/api/legacy/products/x/invest', comp.token, { amount: 100 }, 403, 'FORBIDDEN');
  await fail('GET', '/api/legacy/admin/products', u1.token, undefined, 403, 'FORBIDDEN');
  log('role guards');

  console.log('2. Company approval + funding wallets');
  await fail('POST', '/api/legacy/company/products', comp.token, {}, 422, 'VALIDATION_FAILED');
  const app = await ok('POST', '/api/legacy/company/apply', comp.token, { name: `Apple ${suffix}`, address: 'Mirpur 10, Dhaka' }, 201);
  await fail('POST', '/api/legacy/company/products', comp.token, productBody(), 403, 'COMPANY_NOT_APPROVED');
  await fail('POST', `/api/legacy/admin/companies/${app.id}/approve`, mod.token, undefined, 403, 'FORBIDDEN');
  await ok('POST', `/api/legacy/admin/companies/${app.id}/approve`, admin.token);
  await fund(comp, 5000);
  await fund(u1, 2000);
  await fund(u2, 500);
  await fund(u3, 1000);
  assert.equal((await wallet(comp)).available, 5000);
  await balanced('after deposits');
  log('company approved, wallets funded');

  console.log('3. Product create -> submit (reserve) -> admin approve');
  await fail('POST', '/api/legacy/company/products', comp.token, productBody({ minInvest: 500, maxInvest: 100 }), 400, 'INVALID_PRODUCT');
  const prod = await ok('POST', '/api/legacy/company/products', comp.token, productBody(), 201);
  assert.equal(prod.status, 'DRAFT');
  assert.equal(prod.reserveRequired, 150); // 3000 * 5%
  const edited = await ok('PATCH', `/api/legacy/company/products/${prod.id}`, comp.token, { title: 'Red Apple Premium' });
  assert.equal(edited.title, 'Red Apple Premium');
  await fail('POST', `/api/legacy/admin/products/${prod.id}/approve`, admin.token, undefined, 409, 'INVALID_STATE');
  const sub = await ok('POST', `/api/legacy/company/products/${prod.id}/submit`, comp.token);
  assert.equal(sub.status, 'PENDING_REVIEW');
  assert.equal((await wallet(comp)).available, 4850);
  await fail('PATCH', `/api/legacy/company/products/${prod.id}`, comp.token, { title: 'nope nope' }, 409, 'NOT_EDITABLE');
  await fail('POST', `/api/legacy/admin/products/${prod.id}/approve`, mod.token, undefined, 403, 'FORBIDDEN');
  const opened = await ok('POST', `/api/legacy/admin/products/${prod.id}/approve`, admin.token);
  assert.equal(opened.status, 'OPEN');
  const list = await ok('GET', '/api/legacy/products');
  assert.ok(list.items.some((p: Json) => p.id === prod.id), 'visible in marketplace');
  await balanced('after product open');
  log('reserve 150 locked, product OPEN, public marketplace shows it');

  console.log('4. Invest rules');
  await fail('POST', `/api/legacy/products/${prod.id}/invest`, u1.token, { amount: 50 }, 400, 'BELOW_MIN');
  await fail('POST', `/api/legacy/products/${prod.id}/invest`, u1.token, { amount: 1300 }, 400, 'ABOVE_MAX');
  await fail('POST', `/api/legacy/products/${prod.id}/invest`, u1.token, { amount: 100.123 }, 422, 'VALIDATION_FAILED');
  const i1 = await ok('POST', `/api/legacy/products/${prod.id}/invest`, u1.token, { amount: 1000 }, 201);
  assert.equal(i1.payableAmount, 1050);
  assert.equal(i1.dailyAmount, 150);
  assert.equal(i1.accruedSoFar, 0);
  const i2 = await ok('POST', `/api/legacy/products/${prod.id}/invest`, u2.token, { amount: 500 }, 201);
  assert.equal(i2.payableAmount, 525);
  await fail('POST', `/api/legacy/products/${prod.id}/invest`, u1.token, { amount: 1200 }, 400, 'INSUFFICIENT_FUNDS');
  assert.equal((await wallet(u1)).available, 1000);
  const pub = await ok('GET', `/api/legacy/products/${prod.id}`);
  assert.equal(pub.raisedAmount, 1500); // failed invest rolled back
  assert.equal(pub.fundedPercent, 50);
  await balanced('after invests');
  log('min/max/balance rules, 1000 -> 1050 (150/day), failed invest fully rolled back');

  console.log('5. Daily accrual + portfolio (demo clock)');
  let ps = await ok('GET', '/api/legacy/portfolio/summary', u1.token);
  assert.equal(ps.hold.accruedSoFar, 0);
  assert.equal(ps.hold.payableAtMaturity, 1050);
  assert.equal(ps.accountTotal, 1000);
  await ok('POST', '/api/legacy/admin/demo/advance-time', admin.token, { days: 3 });
  ps = await ok('GET', '/api/legacy/portfolio/summary', u1.token);
  assert.equal(ps.hold.accruedSoFar, 450); // 150 x 3
  assert.equal(ps.hold.remaining, 600);
  assert.equal(ps.hold.dailyIncrease, 150);
  assert.equal(ps.accountTotal, 1450); // 1000 available + 450 jomeche
  assert.equal(ps.projectedTotal, 2050);
  const sch = await ok('GET', `/api/legacy/investments/${i1.id}/schedule`, u1.token);
  assert.equal(sch.days.length, 7);
  assert.equal(sch.days.filter((d: Json) => d.earned).length, 3);
  assert.equal(sch.days[6].cumulative, 1050);
  const w3 = await wallet(u1);
  assert.equal(w3.available, 1000, 'accrued is hold, not withdrawable');
  await fail('POST', '/api/withdrawals', u1.token, { amount: 1500, method: 'NAGAD', accountNumber: '01712345678' }, 400, 'INSUFFICIENT_FUNDS');
  log('day 3: 450 jomeche, available unchanged, cannot cash out hold');

  console.log('6. Release -> shortfall -> at-risk -> repayment -> auto payout');
  const rel = await ok('POST', `/api/legacy/admin/products/${prod.id}/release`, admin.token, {});
  assert.equal(rel.releasedAmount, 1500);
  assert.equal((await wallet(comp)).available, 6350);
  assert.equal(rel.finance.shortfall, 1425); // obligations 1575 - escrow 150(reserve)
  await fail('POST', `/api/legacy/admin/products/${prod.id}/release`, admin.token, { amount: 1 }, 400, 'EXCEEDS_RELEASABLE');
  await balanced('after release');
  await ok('POST', '/api/legacy/admin/demo/advance-time', admin.token, { days: 4 }); // day 7: matured
  const risky = await ok('GET', `/api/legacy/admin/products/${prod.id}`, admin.token);
  assert.equal(risky.atRisk, true);
  assert.equal(risky.finance.activeInvestments, 2, 'unpaid because escrow short');
  assert.equal((await wallet(u1)).available, 1000);
  const dash = await ok('GET', '/api/legacy/admin/finance/dashboard', admin.token);
  assert.ok(dash.atRiskProducts.some((p: Json) => p.id === prod.id));
  await balanced('at risk');
  await ok('POST', `/api/legacy/company/products/${prod.id}/fund-repayment`, comp.token, { amount: 1425 });
  const t1 = await ok('POST', '/api/legacy/admin/settlement/run', admin.token);
  assert.equal(t1.paid, 2);
  assert.equal((await wallet(u1)).available, 2050);
  assert.equal((await wallet(u2)).available, 525);
  const t2 = await ok('POST', '/api/legacy/admin/settlement/run', admin.token);
  assert.equal(t2.paid, 0, 'idempotent: no double payout');
  assert.equal((await wallet(u1)).available, 2050);
  const paid = await ok('GET', `/api/legacy/investments/${i1.id}`, u1.token);
  assert.equal(paid.status, 'PAID');
  assert.equal(paid.accruedSoFar, 1050);
  ps = await ok('GET', '/api/legacy/portfolio/summary', u1.token);
  assert.equal(ps.lifetime.profitEarned, 50);
  assert.equal(ps.hold.runningInvestments, 0);
  await ok('POST', `/api/legacy/admin/products/${prod.id}/close`, admin.token);
  const t3 = await ok('POST', '/api/legacy/admin/settlement/run', admin.token);
  assert.equal(t3.settledProducts, 1);
  const done = await ok('GET', `/api/legacy/admin/products/${prod.id}`, admin.token);
  assert.equal(done.status, 'SETTLED');
  assert.equal(done.escrow, 0);
  assert.equal(done.atRisk, false);
  assert.equal((await wallet(comp)).available, 4925); // 5000 - 75 profit cost
  await balanced('after settlement');
  log('shortfall blocked payout, company repaid, auto payout idempotent, product SETTLED, company cost = 75 profit');

  console.log('7. Cash out');
  const wd = await ok('POST', '/api/withdrawals', u1.token, { amount: 500, method: 'NAGAD', accountNumber: '01712345678' }, 201);
  await fail('POST', '/api/withdrawals', u1.token, { amount: 100, method: 'NAGAD', accountNumber: '01712345678' }, 409, 'PENDING_EXISTS');
  let w = await wallet(u1);
  assert.equal(w.available, 1550);
  assert.equal(w.pendingCashOut, 500);
  await ok('POST', `/api/legacy/admin/withdrawals/${wd.id}/pay`, admin.token, { trxId: 'PAYOUT12345' });
  await fail('POST', `/api/legacy/admin/withdrawals/${wd.id}/pay`, admin.token, { trxId: 'PAYOUT12345' }, 409, 'ALREADY_REVIEWED');
  w = await wallet(u1);
  assert.equal(w.total, 1550);
  await balanced('after cash out');
  log('cash out locks, pays once, books balanced');

  console.log('8. Concurrency: 10 parallel invests of 300 with only 1000 balance');
  const prod2 = await ok('POST', '/api/legacy/company/products', comp.token, productBody({ title: 'Mango Box', targetAmount: 2000, durationDays: 5, profitPercent: 4 }), 201);
  await ok('POST', `/api/legacy/company/products/${prod2.id}/submit`, comp.token);
  await ok('POST', `/api/legacy/admin/products/${prod2.id}/approve`, admin.token);
  const results = await Promise.all(Array.from({ length: 10 }, () => call('POST', `/api/legacy/products/${prod2.id}/invest`, u3.token, { amount: 300 })));
  const okCount = results.filter((r) => r.status === 201).length;
  assert.equal(okCount, 3, `expected exactly 3 successes, got ${okCount}`);
  assert.equal((await wallet(u3)).available, 100);
  const p2 = await ok('GET', `/api/legacy/products/${prod2.id}`);
  assert.equal(p2.raisedAmount, 900);
  await balanced('after concurrent invests');
  log('exactly 3 succeeded, balance 100, never negative');

  console.log('9. Freeze, cancel + refund');
  await ok('POST', `/api/legacy/admin/products/${prod2.id}/freeze`, admin.token, { reason: 'checking documents' });
  await fail('POST', `/api/legacy/products/${prod2.id}/invest`, u3.token, { amount: 100 }, 400, 'PRODUCT_FROZEN');
  await ok('POST', `/api/legacy/admin/products/${prod2.id}/unfreeze`, admin.token, { reason: 'all good' });
  await ok('POST', `/api/legacy/admin/products/${prod2.id}/release`, admin.token, { amount: 900 });
  await fail('POST', `/api/legacy/admin/products/${prod2.id}/cancel`, admin.token, { reason: 'company fraud' }, 409, 'ESCROW_SHORTFALL');
  await ok('POST', `/api/legacy/company/products/${prod2.id}/fund-repayment`, comp.token, { amount: 900 });
  const cancelled = await ok('POST', `/api/legacy/admin/products/${prod2.id}/cancel`, admin.token, { reason: 'company fraud' });
  assert.equal(cancelled.status, 'CANCELLED');
  assert.equal(cancelled.refundedInvestments, 3);
  assert.equal((await wallet(u3)).available, 1000, 'principal fully refunded');
  const inv3 = await ok('GET', '/api/legacy/investments?status=REFUNDED', u3.token);
  assert.equal(inv3.items.length, 3);
  await balanced('after cancel');
  log('frozen blocks invest, cancel needs escrow, refunds principal, books balanced');

  console.log('10. Reject returns reserve + audit');
  const prod3 = await ok('POST', '/api/legacy/company/products', comp.token, productBody({ title: 'Banana Farm' }), 201);
  const before = (await wallet(comp)).available;
  await ok('POST', `/api/legacy/company/products/${prod3.id}/submit`, comp.token);
  assert.equal((await wallet(comp)).available, before - 150);
  await ok('POST', `/api/legacy/admin/products/${prod3.id}/reject`, admin.token, { reason: 'photos missing' });
  assert.equal((await wallet(comp)).available, before);
  const audits = await ok('GET', '/api/legacy/admin/finance/audit?limit=100', admin.token);
  for (const a of ['PRODUCT_APPROVED', 'PRODUCT_REJECTED', 'FUNDS_RELEASED', 'PRODUCT_CANCELLED', 'PRODUCT_FROZEN']) {
    assert.ok(audits.items.some((x: Json) => x.action === a), `audit has ${a}`);
  }
  await balanced('end');
  log('reserve returned on reject, audit log written');

  console.log('11. Realtime (socket)');
  const { io: ioc } = await import('socket.io-client');
  type Sock = ReturnType<typeof ioc>;
  const connect = (token?: string) =>
    new Promise<Sock>((resolve, reject) => {
      const s = ioc(base, { auth: token ? { token } : {}, transports: ['websocket'], reconnection: false });
      s.on('connect', () => resolve(s));
      s.on('connect_error', (e) => reject(e));
    });
  await assert.rejects(connect(), /UNAUTHORIZED/, 'no token must be rejected');
  await assert.rejects(connect('garbage.token.value'), /UNAUTHORIZED/, 'bad token must be rejected');
  const sU1 = await connect(u1.token);
  const sU2 = await connect(u2.token);
  const sAdm = await connect(admin.token);
  const sComp = await connect(comp.token);
  const seen = new Map<string, Json[]>();
  for (const [name, sock] of [['u1', sU1], ['u2', sU2], ['adm', sAdm], ['comp', sComp]] as const) {
    for (const ev of ['user', 'staff', 'market', 'all']) sock.on(ev, (p) => seen.set(name, [...(seen.get(name) ?? []), { ev, ...p }]));
  }
  const got = async (name: string, ev: string, type: string, ms = 4000) => {
    const start = Date.now();
    while (Date.now() - start < ms) {
      const hit = (seen.get(name) ?? []).find((e) => e.ev === ev && e.type === type);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`${name} never got ${ev}/${type}. Seen: ${JSON.stringify(seen.get(name))}`);
  };
  const quiet = async (name: string, type: string) => {
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(!(seen.get(name) ?? []).some((e) => e.type === type), `${name} must NOT receive ${type}`);
  };

  const dep = await ok('POST', '/api/deposits', u1.token, { amount: 250, method: 'BKASH', trxId: `RT${suffix}1X` }, 201);
  assert.match((await got('adm', 'staff', 'deposit:new')).message, /250/);
  await quiet('u2', 'deposit:new');
  await ok('POST', `/api/legacy/admin/deposits/${dep.id}/approve`, admin.token);
  const approved = await got('u1', 'user', 'deposit:approved');
  assert.equal(approved.level, 'success');
  assert.match(approved.message, /250/);
  await quiet('u2', 'deposit:approved'); // onner user pay na
  await quiet('comp', 'deposit:approved');
  log('staff sees new deposit, only the owner sees approval, others get nothing');

  const prod4 = await ok('POST', '/api/legacy/company/products', comp.token, productBody({ title: 'Live Product' }), 201);
  await ok('POST', `/api/legacy/company/products/${prod4.id}/submit`, comp.token);
  await got('adm', 'staff', 'product:submitted');
  await ok('POST', `/api/legacy/admin/products/${prod4.id}/approve`, admin.token);
  await got('comp', 'user', 'product:approved');
  await got('u2', 'market', 'product:approved'); // marketplace live
  await ok('POST', `/api/legacy/products/${prod4.id}/invest`, u1.token, { amount: 100 }, 201);
  await got('comp', 'user', 'invest:new'); // company-ke investment-er khobor
  await got('u2', 'market', 'product:raised'); // onno user raised amount live dekhe
  await got('adm', 'staff', 'invest:new');
  log('product approved + investment broadcast to owner, staff and marketplace');

  await ok('POST', '/api/legacy/admin/demo/advance-time', admin.token, { days: 1 });
  await got('u2', 'all', 'clock');
  log('demo clock broadcast to everyone');

  for (const sck of [sU1, sU2, sAdm, sComp]) sck.close();

  await ok('POST', '/api/legacy/admin/demo/reset-time', admin.token);
  console.log('\nALL E2E CHECKS PASSED');
  srv.close();
  await prisma.$disconnect();
  process.exit(0);
}

function productBody(over: Record<string, unknown> = {}) {
  return {
    title: 'Red Apple',
    description: 'Fresh red apples from our own orchard.',
    images: ['https://example.com/apple.jpg'],
    minInvest: 100,
    maxInvest: 1200,
    targetAmount: 3000,
    profitPercent: 5,
    durationDays: 7,
    ...over,
  };
}

main().catch((e) => {
  console.error('\nE2E FAILED:', e instanceof Error ? e.stack : e);
  process.exit(1);
});
