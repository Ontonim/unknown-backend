import { Router } from 'express';
import { env, dbConfigured } from '../config/env';
import { prisma } from '../lib/prisma';
import { pingSupabase } from '../lib/supabase';
import { pingRedis } from '../lib/cache';
import { connectedClients } from '../lib/realtime';

export const healthRouter = Router();

/** Shob connection ekbar-e check: server, Supabase API, Postgres, cache, socket */
healthRouter.get('/health', async (_req, res) => {
  const dbStart = Date.now();
  let database: { ok: boolean; ms: number; error?: string } = { ok: false, ms: 0 };
  if (!dbConfigured) {
    database = { ok: false, ms: 0, error: 'DATABASE_URL not configured (.env e password/region boshao)' };
  } else {
    try {
      await prisma.$queryRaw`SELECT 1`;
      database = { ok: true, ms: Date.now() - dbStart };
    } catch (e) {
      database = { ok: false, ms: Date.now() - dbStart, error: (e as Error).message.split('\n').pop() };
    }
  }

  const [supabase, cache] = await Promise.all([pingSupabase(), pingRedis()]);
  const ok = database.ok && supabase.ok && cache.ok;

  res.status(ok ? 200 : 503).json({
    status: ok ? 'ok' : 'degraded',
    env: env.NODE_ENV,
    uptimeSec: Math.round(process.uptime()),
    memoryMB: Math.round(process.memoryUsage().rss / 1024 / 1024),
    checks: {
      server: { ok: true },
      supabaseApi: supabase,
      database,
      cache,
      socket: { ok: true, clients: connectedClients() },
    },
  });
});

/** Shudhu "process jibito ache" - load balancer er jonno, DB touch kore na */
healthRouter.get('/live', (_req, res) => {
  res.json({ status: 'alive' });
});
