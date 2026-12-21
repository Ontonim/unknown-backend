/** Meyad shesh session, pending registration, token muche (ghonta-y ekbar) */
import { asJob, prisma } from '../../lib/prisma';
import { logger } from '../../lib/logger';
import { addSeconds } from './core/format';
import { REGISTRATION_TTL_SEC } from './config';

export async function cleanupExpired(now = new Date()) {
  const dayAgo = addSeconds(now, -86_400);
  await prisma.$transaction([
    prisma.vSession.deleteMany({ where: { expiresAt: { lt: now } } }),
    prisma.vRegistration.deleteMany({ where: { createdAt: { lt: addSeconds(now, -REGISTRATION_TTL_SEC) } } }),
    prisma.vOtpSend.deleteMany({ where: { sentAt: { lt: dayAgo } } }),
    prisma.vAuthToken.deleteMany({ where: { expiresAt: { lt: dayAgo } } }),
    prisma.vLoginAttempt.deleteMany({ where: { updatedAt: { lt: dayAgo } } }),
  ]);
}

let timer: NodeJS.Timeout | null = null;

export function startVestoraCleanup() {
  const run = () => void asJob(() => cleanupExpired()).catch((err) => logger.warn({ err: err.message }, 'vestora cleanup failed'));
  timer = setInterval(run, 3_600_000);
  timer.unref();
}

export function stopVestoraCleanup() {
  if (timer) clearInterval(timer);
}
