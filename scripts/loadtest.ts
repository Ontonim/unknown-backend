import autocannon from 'autocannon';

// Usage: npm run loadtest            (default: 100 connections, 15s)
//        CONNECTIONS=500 DURATION=30 TARGET=http://localhost:4000 npm run loadtest
const target = process.env.TARGET ?? 'http://localhost:4000';
const connections = Number(process.env.CONNECTIONS ?? 100);
const duration = Number(process.env.DURATION ?? 15);

async function run(path: string) {
  console.log(`\n=== GET ${path}  (${connections} connections, ${duration}s) ===`);
  const r = await autocannon({ url: target + path, connections, duration, pipelining: 1 });
  console.log(`req/s avg: ${Math.round(r.requests.average)}   total: ${r.requests.total}`);
  console.log(`latency  avg: ${r.latency.average}ms  p99: ${r.latency.p99}ms  max: ${r.latency.max}ms`);
  console.log(`2xx: ${r['2xx']}   non-2xx: ${r.non2xx}   errors: ${r.errors}   timeouts: ${r.timeouts}`);
}

(async () => {
  await run('/live'); // pure Node/Express speed (no DB)
  await run('/health'); // DB + Supabase + cache check path
})();
