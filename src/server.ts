// Password hash (scrypt) libuv thread pool e chole; default 4 thread, beshi dile login parallel e fast hoy
process.env.UV_THREADPOOL_SIZE ??= '8';

import http from 'node:http';
import { env } from './config/env';
import { logger } from './lib/logger';
import { disconnectPrisma } from './lib/prisma';
import { redis, cacheMode } from './lib/cache';
import { initRealtime, closeRealtime } from './lib/realtime';
import { createApp } from './app';
import { startScheduler, stopScheduler } from './jobs/settlement';
import { startVestoraCleanup, stopVestoraCleanup } from './modules/vestora/cleanup';
import { startWalletCleanup, stopWalletCleanup } from './modules/investor-wallet/cleanup';
import { startAuthCleanup, stopAuthCleanup } from './modules/auth/cleanup';
import { catalog } from './modules/browse/catalog';
import { startChainWatcher, stopChainWatcher } from './modules/chain/watcher';
import { startTelegram, stopTelegram } from './modules/telegram/bot';

const app = createApp();
const server = http.createServer(app);
initRealtime(server);

// Load balancer er idle timeout (usually 60s) er cheye boro, nahole random 502 ashe
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
server.requestTimeout = 120_000; // slow network-e 25 MB document upload-er jonno

server.listen(env.PORT, () => {
  logger.info(`API ready on http://localhost:${env.PORT}  (cache: ${cacheMode})`);
  startScheduler(); // maturity auto-payout
  startVestoraCleanup(); // meyad shesh session/registration muche
  startWalletCleanup(); // confirm na kora withdraw-er hold ferot
  startAuthCleanup(); // meyad shesh refresh token muche (ghonta-y)
  startChainWatcher(); // CRYPTO_PROVIDER=chain: TRC20 + BEP20 chain theke deposit/withdraw milano
  startTelegram(); // TELEGRAM_BOT_TOKEN thakle: admin-ke withdraw-er khobor ar confirm
  void catalog().catch((err) => logger.warn({ err }, 'catalog warm-up failed'));
});

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`${signal} received, shutting down gracefully...`);
  await stopScheduler().catch((err) => logger.warn({ err }, 'scheduler lease release failed'));
  stopVestoraCleanup();
  stopWalletCleanup();
  stopAuthCleanup();
  stopChainWatcher();
  stopTelegram();
  const force = setTimeout(() => process.exit(1), 10_000);
  force.unref();
  server.close(async () => {
    await closeRealtime().catch(() => undefined);
    await disconnectPrisma().catch(() => undefined);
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
