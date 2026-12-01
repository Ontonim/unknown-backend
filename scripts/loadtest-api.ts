/**
 * Investor API-r load test (doc 09): alada process-e server chalu kore onek ek shathe request. SHUDHU local database-e:
 *
 *   DATABASE_URL=postgresql://postgres@localhost:5432/testdb DIRECT_URL=... npm run db:migrate
 *   DATABASE_URL=... npm run loadtest:api          (CONNECTIONS=50 DURATION=8 default)
 */
import 'dotenv/config';
import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import autocannon from 'autocannon';

const dbUrl = process.env.DATABASE_URL ?? '';
if (!dbUrl || /supabase|pooler|amazonaws|neon\.tech/i.test(dbUrl) || !/localhost|127\.0\.0\.1/.test(dbUrl)) {
  console.error('Refusing to run: DATABASE_URL must point to a LOCAL disposable database (localhost).');
  process.exit(1);
}

const PORT = Number(process.env.LOADTEST_PORT ?? 4999);
const connections = Number(process.env.CONNECTIONS ?? 50);
const duration = Number(process.env.DURATION ?? 8);
const base = `http://127.0.0.1:${PORT}`;

async function main() {
  const server = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    stdio: 'ignore',
    env: {
      ...process.env,
      PORT: String(PORT),
      NODE_ENV: 'test',
      SCHEDULER_ENABLED: 'false',
      REDIS_URL: '',
      DEMO_OTP: '',
      RATE_LIMIT_POINTS: '1000000', // limit na, server-er khomota mapa
    },
  });
  const stop = () => void server.kill();
  process.on('exit', stop);

  const { prisma } = await import('../src/lib/prisma.js');
  const { hashPassword } = await import('../src/lib/password.js');
  const { seedBrowse } = await import('./seed-browse.js');
  await seedBrowse();

  const n = String(randomInt(10_000_000, 99_999_999));
  const password = 'Passw0rd!x';
  const user = await prisma.user.create({
    data: { publicId: `7${n}1`, username: `load${n}`, mobile: `+88016${n}`, passwordHash: await hashPassword(password), status: 'ACTIVE', kycStatus: 'approved' },
  });

  let up = false;
  for (let i = 0; i < 100 && !up; i++) {
    up = await fetch(`${base}/live`).then((r) => r.ok, () => false);
    if (!up) await new Promise((r) => setTimeout(r, 200));
  }
  if (!up) throw new Error('server did not start');
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: user.username, password }),
  });
  const { accessToken } = (await login.json()) as { accessToken: string };

  console.log(`\n${connections} connection, protita ${duration} second\n`);
  console.log(`${'endpoint'.padEnd(40)}  req/s    p50  p97.5    p99   non-2xx  errors`);
  let bad = 0;
  for (const path of ['/api/me', '/api/wallet/summary', '/api/notifications/unread-count', '/api/home', '/api/products', '/api/portfolio/summary', '/api/opportunities']) {
    const r = await autocannon({ url: base + path, connections, duration, headers: { authorization: `Bearer ${accessToken}`, 'accept-encoding': 'br, gzip' } });
    bad += r.non2xx + r.errors;
    const cell = (v: number, w = 7) => String(Math.round(v)).padStart(w);
    console.log(`${path.padEnd(40)}${cell(r.requests.average)}${cell(r.latency.p50)}${cell(r.latency.p97_5)}${cell(r.latency.p99)}${cell(r.non2xx, 10)}${cell(r.errors, 8)}`);
  }

  stop();
  await prisma.$disconnect();
  console.log(bad ? `\n${bad} ta request fail` : '\nShob request 2xx (latency ms-e)');
  process.exit(bad ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
