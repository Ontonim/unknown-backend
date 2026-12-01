/**
 * Doc 09, section 1: prottek endpoint-er p95 (network chhara, API-te). SHUDHU local disposable database-e:
 *
 *   DATABASE_URL=postgresql://postgres@localhost:5432/testdb DIRECT_URL=... npm run db:migrate
 *   DATABASE_URL=... npm run perf:api            (RUNS=100 default)
 *
 * Durer database (Supabase) ba beshi user-er chap eta mape na: production-e abar mapte hobe.
 */
import 'dotenv/config';
// .env-er DEMO_OTP test-e na: test-er code gulo random hote hobe
process.env.DEMO_OTP = '';
import type { AddressInfo } from 'node:net';
import { randomInt, randomUUID } from 'node:crypto';
import http from 'node:http';

const dbUrl = process.env.DATABASE_URL ?? '';
if (!dbUrl || /supabase|pooler|amazonaws|neon\.tech/i.test(dbUrl) || !/localhost|127\.0\.0\.1/.test(dbUrl)) {
  console.error('Refusing to run: DATABASE_URL must point to a LOCAL disposable database (localhost).');
  process.exit(1);
}
process.env.NODE_ENV = 'test';
process.env.SCHEDULER_ENABLED = 'false';
process.env.CRYPTO_PROVIDER = 'test';
process.env.CRYPTO_WEBHOOK_SECRET = 'perf-webhook-secret-0000000000000000000';

const RUNS = Number(process.env.RUNS ?? 100);
const DAY = 86_400_000;
const HOUR = 3_600_000;
type Json = any;

async function main() {
  const { createApp } = await import('../src/app.js');
  const { prisma } = await import('../src/lib/prisma.js');
  const { logger } = await import('../src/lib/logger.js');
  const { hashPassword } = await import('../src/lib/password.js');
  const { seedBrowse } = await import('./seed-browse.js');
  const { catalog, invalidateCatalog } = await import('../src/modules/browse/catalog.js');
  const { walletLimits } = await import('../src/modules/investor-wallet/core.js');
  const { tronAddress } = await import('../src/modules/investor-wallet/chain.js');
  const { notifyHooks } = await import('../src/modules/vestora/core/notify.js');
  logger.level = 'silent';
  walletLimits.codesPerHour = 1_000_000;
  notifyHooks.sms = () => undefined;

  /* ---------------------------------- data ---------------------------------- */
  await seedBrowse();
  const main_ = await prisma.listedProduct.findUniqueOrThrow({ where: { slug: 'dhaka-tea-co-premium-blend' }, include: { campaigns: true } });
  // Chart-er "ALL" ar company page-er jonno ek bochorer beshi hourly data
  const thisHour = Math.floor(Date.now() / HOUR) * HOUR;
  const old = [];
  for (let t = thisHour - 420 * DAY; t < thisHour - 96 * DAY; t += HOUR) {
    old.push({ productId: main_.id, period: new Date(t), interval: '1h', unitsSold: 5, revenueCents: 2_500n, profitCents: 100n, poolCents: 3_200_000n });
  }
  await prisma.salesRow.createMany({ data: old, skipDuplicates: true });
  await prisma.campaign.update({ where: { id: main_.campaigns[0]!.id }, data: { targetCapCents: 1_000_000_000n, endsAt: new Date(Date.now() + 30 * DAY) } });
  invalidateCatalog();

  const password = 'Passw0rd!x';
  const n = String(randomInt(10_000_000, 99_999_999));
  const user = await prisma.user.create({
    data: { publicId: `9${n}1`, username: `perf${n}`, mobile: `+88019${n}`, passwordHash: await hashPassword(password), status: 'ACTIVE', kycStatus: 'approved' },
  });
  await prisma.investorWallet.create({ data: { userId: user.id, availableCents: 1_000_000_000n, inHighRiskCents: 1_000_000n } });
  await prisma.walletTransaction.createMany({
    data: Array.from({ length: 500 }, (_, i) => ({ userId: user.id, type: 'deposit' as const, status: 'completed' as const, amountCents: 5_000n, reference: `DEP-${randomUUID()}`, createdAt: new Date(Date.now() - i * HOUR), completedAt: new Date(Date.now() - i * HOUR) })),
  });
  await prisma.listedInvestment.createMany({
    data: Array.from({ length: 100 }, (_, i) => ({
      userId: user.id,
      productId: main_.id,
      campaignId: main_.campaigns[0]!.id,
      plan: 'high_risk',
      lockDays: 1,
      amountCents: 10_000n,
      autoRenew: false,
      acceptedRiskAt: new Date(),
      startUnitValue: 100,
      feePercent: 2.5,
      createdAt: new Date(Date.now() - i * 60_000),
      maturesAt: new Date(Date.now() + DAY - i * 60_000),
      cancellableUntil: new Date(Date.now() - 1),
    })),
  });
  await prisma.notification.createMany({ data: Array.from({ length: 200 }, (_, i) => ({ userId: user.id, type: 'payout', title: `Payout ${i}` })) });
  await prisma.watchlistItem.createMany({
    data: (await prisma.listedProduct.findMany({ take: 25, select: { id: true } })).map((p) => ({ userId: user.id, productId: p.id })),
    skipDuplicates: true,
  });
  const address = await prisma.withdrawalAddress.create({
    data: { userId: user.id, label: 'perf', asset: 'USDT', network: 'TRC20', address: tronAddress(Buffer.alloc(20, 3)), confirmedAt: new Date(), readyAt: new Date(Date.now() - 1000) },
  });

  const server = http.createServer(createApp());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let token = '';
  async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const r = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', 'accept-encoding': 'br, gzip', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    if (r.status >= 400) throw new Error(`${method} ${path} -> ${r.status} ${text}`);
    return (text ? JSON.parse(text) : null) as Json;
  }
  token = (await call('POST', '/api/auth/login', { username: user.username, password })).accessToken;

  invalidateCatalog();
  let started = performance.now();
  await catalog();
  console.log(`\ncatalog cold load (server start-e ekbar): ${Math.round(performance.now() - started)} ms`);
  console.log(`\n${'endpoint'.padEnd(46)}  p50     p95     max   budget`);

  let failed = 0;
  async function measure(name: string, budget: number, run: (i: number) => Promise<unknown>, runs = RUNS) {
    const times: number[] = [];
    for (let i = 0; i < runs; i++) {
      started = performance.now();
      await run(i);
      times.push(performance.now() - started);
    }
    times.sort((a, b) => a - b);
    const at = (q: number) => times[Math.min(times.length - 1, Math.floor(q * times.length))]!;
    const ok = at(0.95) < budget;
    if (!ok) failed++;
    const cell = (v: number) => v.toFixed(1).padStart(6);
    console.log(`${name.padEnd(46)}${cell(at(0.5))}  ${cell(at(0.95))}  ${cell(times.at(-1)!)}  ${String(budget).padStart(5)}  ${ok ? '' : 'OVER'}`);
  }
  const read = (path: string, budget: number) => measure(path, budget, () => call('GET', path));

  for (const path of ['/api/me', '/api/wallet/summary', '/api/notifications/unread-count']) await read(path, 150);
  const slug = main_.slug;
  const investmentId = (await call('GET', '/api/investments?status=active&limit=1')).data[0].id;
  for (const path of [
    '/api/home', '/api/products', `/api/products/${slug}`, '/api/companies/dhaka-tea-co', '/api/watchlist', '/api/portfolio/summary',
    '/api/investments?status=active', `/api/investments/${investmentId}`, '/api/wallet/transactions', '/api/withdrawal-addresses', '/api/notifications', '/api/kyc',
    `/api/products/${slug}/estimate?plan=low_risk&lockDays=15&amountCents=100000`,
  ]) await read(path, 300);
  for (const path of [
    `/api/products/${slug}/unit-value?range=ALL`, `/api/products/${slug}/sales?range=12M`, `/api/products/${slug}/updates`,
    `/api/products/${slug}/questions`, `/api/investments/${investmentId}/events`, '/api/statements',
  ]) await read(path, 500);

  const key = () => ({ 'idempotency-key': randomUUID() });
  const ids: string[] = [];
  const runs = Math.min(RUNS, 50);
  await measure('POST /api/investments', 1000, async () => {
    const r = await call('POST', '/api/investments', { productSlug: slug, plan: 'high_risk', lockDays: 1, amountCents: 5_000, autoRenew: false, acceptedRisk: true }, key());
    ids.push(r.id);
  }, runs);
  await measure('POST /api/investments/{id}/cancel', 1000, (i) => call('POST', `/api/investments/${ids[i]}/cancel`, undefined, key()), runs);
  await measure('POST /api/withdrawals (quote + hold)', 1000, async () => {
    const q = await call('GET', `/api/wallet/withdrawals/quote?amountCents=5000&addressId=${address.id}`);
    await call('POST', '/api/wallet/withdrawals', { amountCents: 5000, addressId: address.id, quoteId: q.quoteId }, key());
  }, runs);
  await measure('POST /api/withdrawal-addresses', 1000, (i) => {
    const bytes = Buffer.alloc(20, 11);
    bytes.writeUInt32BE(randomInt(1, 2 ** 31), 0);
    return call('POST', '/api/withdrawal-addresses', { label: `a${i}`, asset: 'USDT', network: 'TRC20', address: tronAddress(bytes) }, key());
  }, runs);

  server.close();
  await prisma.$disconnect();
  console.log(failed ? `\n${failed} ta endpoint budget-er baire` : '\nShob endpoint budget-er bhitore (local)');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
