import { AsyncLocalStorage } from 'node:async_hooks';
import { PrismaClient } from '@prisma/client';
import { env } from '../config/env';

const options = {
  log: env.NODE_ENV === 'development' ? (['warn', 'error'] as const) : (['error'] as const),
  // Default 5 second-e transaction bondho hoy; dur-er database-e (protita query ~150 ms) save-er moto boro transaction-e ta kom
  transactionOptions: { maxWait: 10_000, timeout: 20_000 },
};

// Ekta process e API-r ekta PrismaClient (connection pool share hoy).
const api = new PrismaClient({ ...options, log: [...options.log] });

/**
 * Background job (scheduler, chain watcher, cleanup)-er nijer choto pool: ek-i database, shudhu `connection_limit` 3.
 * Job jotoi lomba hok, API-r connection khay na. Job alada process-e na, karon live bus (lib/live.ts) memory-te.
 */
const JOB_CONNECTIONS = 3;
function jobUrl(url: string) {
  const u = new URL(url);
  u.searchParams.set('connection_limit', String(JOB_CONNECTIONS));
  return u.toString();
}
const jobs = env.DATABASE_URL ? new PrismaClient({ ...options, log: [...options.log], datasourceUrl: jobUrl(env.DATABASE_URL) }) : api;
const jobScope = new AsyncLocalStorage<true>();

/** `fn`-er bhitore (shob await soho) `prisma` job pool-e jay */
export const asJob = <T>(fn: () => Promise<T>): Promise<T> => jobScope.run(true, fn);

/** Shob jaygay ei `prisma`: job-er bhitore job pool, baki shomoy API pool */
export const prisma: PrismaClient = new Proxy(api, {
  get(target, prop) {
    const client = jobScope.getStore() ? jobs : target;
    const value: unknown = Reflect.get(client, prop, client);
    return typeof value === 'function' ? value.bind(client) : value;
  },
});

/** Shutdown: dui pool-i bondho */
export async function disconnectPrisma(): Promise<void> {
  await Promise.all([api.$disconnect(), jobs === api ? undefined : jobs.$disconnect()]);
}
