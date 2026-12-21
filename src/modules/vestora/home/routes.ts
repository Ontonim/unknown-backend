/** Endpoint 12-14 (public + cacheable) */
import { Router } from 'express';
import { prisma } from '../../../lib/prisma';
import { cacheGetOrSet } from '../../../lib/cache';
import { logger } from '../../../lib/logger';
import { publicCache } from '../core/http';
import { PLATFORM_DEFAULTS } from '../config';
import { buildLive } from './live';
import { dailyStats } from './stats';

export const homeRouter = Router();

// Server cache-e TTL jitter ache; client-ke exact max-age bola hoy
export const liveSnapshot = async () => (await cacheGetOrSet('vs:live', 5, () => buildLive())).data;

// 12. GET /live  (frontend 10s por por poll kore; 5s cache)
homeRouter.get('/live', publicCache(5), async (_req, res) => {
  res.json(await liveSnapshot());
});

// 13. GET /stats  (dine ekbar hisab, 1 ghonta cache)
homeRouter.get('/stats', publicCache(3600), async (_req, res) => {
  // Key-te date: UTC din bodlale notun snapshot
  const { data } = await cacheGetOrSet(`vs:stats:${new Date().toISOString().slice(0, 10)}`, 3600, dailyStats);
  res.json(data);
});

async function platformSettings() {
  const row = await prisma.appSetting.findUnique({ where: { key: 'vestora.platform' } });
  const settings = { ...PLATFORM_DEFAULTS };
  if (!row) return settings;
  try {
    const saved = JSON.parse(row.value) as Record<string, unknown>;
    // Shudhu porichito key, thik type
    for (const key of Object.keys(PLATFORM_DEFAULTS) as (keyof typeof PLATFORM_DEFAULTS)[]) {
      if (typeof saved[key] === typeof PLATFORM_DEFAULTS[key]) Object.assign(settings, { [key]: saved[key] });
    }
  } catch (err) {
    // Bhul JSON: default dekhay, kintu admin-er setting kaj korche na seta log-e thake
    logger.warn({ err }, 'vestora platform settings JSON is invalid; using defaults');
  }
  return settings;
}

// 14. GET /platform  (1 din cache)
homeRouter.get('/platform', publicCache(86_400), async (_req, res) => {
  const { data } = await cacheGetOrSet('vs:platform', 60, platformSettings);
  res.json(data);
});
