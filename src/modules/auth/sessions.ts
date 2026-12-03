/**
 * Sign-in session (doc 08, endpoint 56). Ek session = ek refresh token-er dhara (`sessionId`), rotate holeo ek-i.
 * Access token-e session ID thake: sign out kora device-er porer request-i 401.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { cacheDel, cacheGet, cacheGetOrSet, cacheSet } from '../../lib/cache';
import { logger } from '../../lib/logger';
import { disconnectSession } from '../../lib/realtime';

const aliveKey = (sid: string) => `auth:sid:${sid}`;
const seenKey = (sid: string) => `auth:seen:${sid}`;
/** Proti request-e DB-te lekha hoy na; doc: 5 minute-er moddhe holei "Active now" */
const TOUCH_EVERY_SEC = 60;

const live = (): Prisma.RefreshTokenWhereInput => ({ revokedAt: null, expiresAt: { gt: new Date() } });

/** Session ekhono cholche kina (30s cache; `endSessions` cache muche, tai bondho kora shathe shathe) */
export async function sessionAlive(sid: string): Promise<boolean> {
  const { data } = await cacheGetOrSet<boolean>(aliveKey(sid), 30, async () => {
    return !!(await prisma.refreshToken.findFirst({ where: { sessionId: sid, ...live() }, select: { id: true } }));
  });
  return data;
}

/** "Last used" update, response-er opekkha na koriye */
export async function touchSession(sid: string): Promise<void> {
  if (await cacheGet(seenKey(sid))) return;
  await cacheSet(seenKey(sid), 1, TOUCH_EVERY_SEC);
  void prisma.refreshToken
    .updateMany({ where: { sessionId: sid, revokedAt: null }, data: { lastActiveAt: new Date() } })
    .then(() =>
      sid.startsWith('actas-')
        ? null
        : prisma.user.updateMany({ where: { refreshTokens: { some: { sessionId: sid } } }, data: { lastSeenAt: new Date() } }),
    )
    .catch((err) => logger.warn({ err }, 'session touch failed'));
}

/** `where`-er sathe mela chalu session gulo bondho. Koyta bondho holo ferot dey. */
export async function endSessions(userId: string, where: Prisma.RefreshTokenWhereInput = {}): Promise<number> {
  const rows = await prisma.refreshToken.findMany({ where: { AND: [{ userId, revokedAt: null }, where] }, select: { id: true, sessionId: true } });
  if (!rows.length) return 0;
  await prisma.refreshToken.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { revokedAt: new Date() } });
  const ids = [...new Set(rows.map((r) => r.sessionId))];
  await cacheDel(...ids.map(aliveKey));
  ids.forEach(disconnectSession);
  return ids.length;
}

export const forgetSession = (sid: string) => cacheDel(aliveKey(sid));

/* ------------------------------- device name ------------------------------- */

// Order guruttopurno: Edge/Opera/Samsung-er UA-teo "Chrome" ar "Safari" thake
const BROWSERS: [RegExp, string][] = [
  [/Edg(e|A|iOS)?\//, 'Edge'],
  [/OPR\/|Opera/, 'Opera'],
  [/SamsungBrowser\//, 'Samsung Internet'],
  [/UCBrowser\//, 'UC Browser'],
  [/Firefox\/|FxiOS\//, 'Firefox'],
  [/Chrome\/|CriOS\//, 'Chrome'],
  [/Safari\//, 'Safari'],
];
const SYSTEMS: [RegExp, string][] = [
  [/iPhone/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Android/, 'Android'],
  [/Windows/, 'Windows'],
  [/Mac OS X|Macintosh/, 'Mac'],
  [/CrOS/, 'ChromeOS'],
  [/Linux/, 'Linux'],
];
export const UNKNOWN_DEVICE = 'Unknown device';

/** "Safari on iPhone" (max 40 character, doc 09). Browser ar system duto-i na chinle "Unknown device" */
export function deviceName(userAgent: string | null | undefined): string {
  const ua = userAgent ?? '';
  const browser = BROWSERS.find(([re]) => re.test(ua))?.[1];
  const system = SYSTEMS.find(([re]) => re.test(ua))?.[1];
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? UNKNOWN_DEVICE;
}
