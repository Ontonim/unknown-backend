import { demoMode } from '../config/env';
import { prisma } from './prisma';
import { cacheDel, cacheGetOrSet } from './cache';

/**
 * Business-er "ekhon" shomoy. Demo mode-e admin shomoy egiye dite pare (7 din na opekkha kore maturity dekha),
 * production-e shobsomoy asol shomoy. Shob maturity/accrual hisab ekhane theke shomoy nei.
 */
const KEY = 'clock_offset_ms';
const CACHE_KEY = 'clock:offset';
const MAX_OFFSET_MS = 400 * 86_400_000;

export async function getOffsetMs(): Promise<number> {
  if (!demoMode) return 0;
  const { data } = await cacheGetOrSet<number>(CACHE_KEY, 3, async () => {
    const row = await prisma.appSetting.findUnique({ where: { key: KEY } });
    return row ? Number(row.value) || 0 : 0;
  });
  return data;
}

export async function clockNow(): Promise<Date> {
  return new Date(Date.now() + (await getOffsetMs()));
}

export async function setOffsetMs(ms: number): Promise<number> {
  const v = Math.max(0, Math.min(MAX_OFFSET_MS, Math.round(ms)));
  await prisma.appSetting.upsert({ where: { key: KEY }, create: { key: KEY, value: String(v) }, update: { value: String(v) } });
  await cacheDel(CACHE_KEY);
  return v;
}
