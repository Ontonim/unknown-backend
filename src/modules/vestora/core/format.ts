import { createHash, randomBytes } from 'node:crypto';
import { Prisma } from '@prisma/client';

/**
 * Raw SQL-e Date pathale Prisma "timestamptz" pathay, kintu column "timestamp" (UTC). DB-r timezone UTC na hole
 * (jemon Asia/Dhaka) compare 6 ghonta sore jay. Raw query-te Date shobsomoy ei helper diye dao.
 */
export const sqlUtc = (d: Date) => Prisma.sql`(${d}::timestamptz AT TIME ZONE 'UTC')`;

/** ISO 8601 UTC, millisecond chhara: 2026-12-02T12:00:00Z */
export const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

export const addSeconds = (d: Date, s: number) => new Date(d.getTime() + s * 1000);

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** ULID-er moto ID: shomoy (10) + random (16). Jemon usr_01JDX4M8ZP... */
export function newId(prefix: string): string {
  let t = Date.now();
  let time = '';
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  let rand = '';
  for (const b of randomBytes(16)) rand += CROCKFORD[b & 31];
  return `${prefix}_${time}${rand}`;
}

/** Random secret token (session, reset, invite). DB-te shudhu sha256 hash. */
export const newToken = () => randomBytes(32).toString('base64url');
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
