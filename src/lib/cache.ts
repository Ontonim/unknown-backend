import Redis from 'ioredis';
import { env } from '../config/env';
import { logger } from './logger';

/**
 * Cache layer.
 *  - REDIS_URL thakle Redis (multi-instance safe).
 *  - na thakle in-memory Map (single instance, dev/MVP).
 * Cache fail korle request fail hoy na: DB theke data ashe (soft-fail).
 */

type Entry = { v: string; exp: number };
const MEM_MAX = 10_000;
const mem = new Map<string, Entry>();
const memCounters = new Map<string, number>();

export const redis: Redis | null = env.REDIS_URL
  ? new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, enableOfflineQueue: false })
  : null;

if (redis) {
  redis.on('error', (e) => logger.warn({ err: e.message }, 'redis error'));
}

export const cacheMode: 'redis' | 'memory' = redis ? 'redis' : 'memory';

export async function cacheGet<T>(key: string): Promise<T | null> {
  try {
    if (redis) {
      const raw = await redis.get(key);
      return raw ? (JSON.parse(raw) as T) : null;
    }
    const e = mem.get(key);
    if (!e) return null;
    if (e.exp < Date.now()) {
      mem.delete(key);
      return null;
    }
    return JSON.parse(e.v) as T;
  } catch {
    return null;
  }
}

export async function cacheSet(key: string, value: unknown, ttlSec: number): Promise<void> {
  // TTL jitter: sob key ek shathe expire hoye DB te spike na hoy
  const ttl = Math.max(1, Math.round(ttlSec * (0.9 + Math.random() * 0.2)));
  const raw = JSON.stringify(value);
  try {
    if (redis) {
      await redis.set(key, raw, 'EX', ttl);
      return;
    }
    if (mem.size >= MEM_MAX) mem.delete(mem.keys().next().value as string);
    mem.set(key, { v: raw, exp: Date.now() + ttl * 1000 });
  } catch {
    /* soft-fail */
  }
}

/** The admin inbox and its menu counts (staff/settings): cleared when a queue changes, so the badge moves at once. */
export const INBOX_CACHE_KEY = 'admin:inbox';

export async function cacheDel(...keys: string[]): Promise<void> {
  try {
    if (redis) {
      if (keys.length) await redis.del(...keys);
      return;
    }
    keys.forEach((k) => mem.delete(k));
  } catch {
    /* soft-fail */
  }
}

/** Namespace version: write hole bump koro, tahole puraton list cache auto-invalid hoy (SCAN lage na). */
export async function cacheVersion(ns: string): Promise<number> {
  try {
    if (redis) return Number((await redis.get(`ver:${ns}`)) ?? 1);
    return memCounters.get(ns) ?? 1;
  } catch {
    return 1;
  }
}

export async function cacheBump(ns: string): Promise<void> {
  try {
    if (redis) {
      await redis.incr(`ver:${ns}`);
      return;
    }
    memCounters.set(ns, (memCounters.get(ns) ?? 1) + 1);
  } catch {
    /* soft-fail */
  }
}

// Single-flight: ek-i key er jonno 1000 request ek shathe ashle DB te shudhu 1ta query jabe (stampede protection)
const inflight = new Map<string, Promise<unknown>>();

export async function cacheGetOrSet<T>(
  key: string,
  ttlSec: number,
  loader: () => Promise<T>,
): Promise<{ data: T; cache: 'hit' | 'miss' }> {
  const cached = await cacheGet<T>(key);
  if (cached !== null) return { data: cached, cache: 'hit' };

  let p = inflight.get(key) as Promise<T> | undefined;
  if (!p) {
    p = loader()
      .then(async (data) => {
        if (data !== null && data !== undefined) await cacheSet(key, data, ttlSec);
        return data;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return { data: await p, cache: 'miss' };
}

export async function pingRedis(): Promise<{ mode: string; ok: boolean; ms: number }> {
  const start = Date.now();
  if (!redis) return { mode: 'memory', ok: true, ms: 0 };
  try {
    await redis.ping();
    return { mode: 'redis', ok: true, ms: Date.now() - start };
  } catch {
    return { mode: 'redis', ok: false, ms: Date.now() - start };
  }
}
