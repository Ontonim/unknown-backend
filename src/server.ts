// Password hash (scrypt) libuv thread pool e chole; default 4 thread, beshi dile login parallel e fast hoy
process.env.UV_THREADPOOL_SIZE ??= '8';

import http from 'node:http';
import { env } from './config/env';
import { logger } from './lib/logger';
import { prisma } from './lib/prisma';
import { redis, cacheMode } from './lib/cache';
import { initRealtime, closeRealtime } from './lib/realtime';
import { createApp } from './app';
import { startScheduler, stopScheduler } from './jobs/settlement';

const app = createApp();
const server = http.createServer(app);
initRealtime(server);

// Load balancer er idle timeout (usually 60s) er cheye boro, nahole random 502 ashe
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
server.requestTimeout = 30_000;

server.listen(env.PORT, () => {
  logger.info(`API ready on http://localhost:${env.PORT}  (cache: ${cacheMode})`);
  startScheduler(); // maturity auto-payout
});

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`${signal} received, shutting down gracefully...`);
  stopScheduler();
  const force = setTimeout(() => process.exit(1), 10_000);
  force.unref();
  server.close(async () => {
    await closeRealtime().catch(() => undefined);
    await prisma.$disconnect().catch(() => undefined);
    redis?.disconnect();
    process.exit(0);
  });
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (err) => logger.error({ err }, 'unhandledRejection'));
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'uncaughtException');
  void shutdown('uncaughtException');
});
