/** SMS code confirm na kora withdraw-er atkano taka ferot (balance porar age-o hoy; eta baki sobar jonno) */
import { logger } from '../../lib/logger';
import { asJob } from '../../lib/prisma';
import { releaseExpired } from './withdrawals';

let timer: NodeJS.Timeout | null = null;

const run = () => asJob(releaseExpired).catch((err) => logger.error({ err }, 'withdrawal hold release failed'));

export function startWalletCleanup() {
  if (timer) return;
  void run();
  timer = setInterval(() => void run(), 60_000);
  timer.unref();
}

export function stopWalletCleanup() {
  if (timer) clearInterval(timer);
  timer = null;
}
