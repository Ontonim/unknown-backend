/**
 * Meyad shesh refresh token muche (ghonta-y ekbar). Meyad shesh token diye refresh hoy na, ar churi dhorar
 * check-o (rotate kora token abar asha) meyad-er por lage na, tai 1 din por row-ta kono kaje ashe na.
 * Chalu session, device list, "Active now" bodlay na. `expiresAt`-e index nai: ghonta-y ekta seq scan, O(T).
 */
import { asJob, prisma } from '../../lib/prisma';
import { logger } from '../../lib/logger';

const EVERY_MS = 3_600_000;
const KEEP_AFTER_EXPIRY_MS = 86_400_000;

export async function deleteExpiredRefreshTokens(now = new Date()): Promise<number> {
  const { count } = await prisma.refreshToken.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - KEEP_AFTER_EXPIRY_MS) } } });
  return count;
}

let timer: NodeJS.Timeout | null = null;

export function startAuthCleanup() {
  const run = () =>
    void asJob(() => deleteExpiredRefreshTokens())
      .then((count) => {
        if (count) logger.info({ count }, 'expired refresh tokens deleted');
      })
      .catch((err) => logger.error({ err }, 'refresh token cleanup failed'));
  timer = setInterval(run, EVERY_MS);
  timer.unref();
}

export function stopAuthCleanup() {
  if (timer) clearInterval(timer);
}
