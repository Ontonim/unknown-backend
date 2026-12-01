/**
 * Investor API-r paged list (rule 7): `?cursor=&limit=` (default 20, max 100),
 * answer `{ data, nextCursor }`, shesh page-e `nextCursor: null`.
 * Cursor client-er kache opaque; bhul ba purono cursor = 400 INVALID_CURSOR (doc 09).
 */
import { z } from 'zod';
import { AppError } from '../middleware/errors';

const blankAsUndefined = (v: unknown) => (v === '' ? undefined : v);

/** Route-er query schema-te `.extend()` kore baki filter jog koro */
export const cursorPageQuery = z.object({
  cursor: z.preprocess(blankAsUndefined, z.string().max(300).optional()),
  limit: z.preprocess(blankAsUndefined, z.coerce.number().int().min(1).max(100).default(20)),
});

const invalidCursor = () => new AppError(400, 'INVALID_CURSOR', 'This list changed. Reload the page to see it.');

export const encodeCursor = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url');

export function decodeCursor<S extends z.ZodType>(raw: string, schema: S): z.output<S> {
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw invalidCursor();
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw invalidCursor();
  return parsed.data;
}

/** `rows` anbe `limit + 1` ta: extra row thakle porer page ache */
export function pageOf<T>(rows: T[], limit: number, cursorOf: (last: T) => object): { data: T[]; nextCursor: string | null } {
  const data = rows.slice(0, limit);
  const last = data[data.length - 1];
  return { data, nextCursor: rows.length > limit && last !== undefined ? encodeCursor(cursorOf(last)) : null };
}
