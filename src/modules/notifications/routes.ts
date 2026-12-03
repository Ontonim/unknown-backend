/** /api/notifications (investor): doc 02 endpoint 17, doc 08 endpoint 51, 52 */
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { cursorPageQuery, decodeCursor, pageOf } from '../../lib/pagination';
import { authenticate, requireRole } from '../../middleware/auth';
import { parse, validationError } from '../vestora/core/errors';
import { toNotification, unreadCount } from './service';
import { acting } from '../../lib/actAs';
import { notWhileActing } from '../auth/actAs';

export const notificationsRouter = Router();
notificationsRouter.use(authenticate, requireRole('USER'));

// 17. GET /notifications/unread-count  (bell-er number)
notificationsRouter.get('/unread-count', async (req, res) => {
  res.json({ count: await unreadCount(req.auth!.id) });
});

const timeCursor = z.object({ at: z.iso.datetime(), id: z.string() });

// 51. Notun age
notificationsRouter.get('/', async (req, res) => {
  const q = parse(cursorPageQuery, req.query);
  const after = q.cursor ? decodeCursor(q.cursor, timeCursor) : null;
  const rows = await prisma.notification.findMany({
    where: {
      userId: req.auth!.id,
      ...(after ? { OR: [{ createdAt: { lt: new Date(after.at) } }, { createdAt: new Date(after.at), id: { lt: after.id } }] } : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: q.limit + 1,
  });
  const page = pageOf(rows, q.limit, (n) => ({ at: n.createdAt.toISOString(), id: n.id }));
  res.json({ data: page.data.map(toNotification), nextCursor: page.nextCursor });
});

const WHICH = 'Send ids (up to 100) or all: true.';
const readBody = z.object({
  ids: z.array(z.string({ error: WHICH }).min(1, WHICH).max(64, WHICH), { error: WHICH }).min(1, WHICH).max(100, WHICH).optional(),
  all: z.literal(true, { error: WHICH }).optional(),
});

// 52. Age-i porha mark kora error na; onno karo id chupchap bad
notificationsRouter.post('/read', async (req, res) => {
  if (acting()) throw notWhileActing(); // investor unread hariye felto
  const body = parse(readBody, req.body);
  if (!body.ids === !body.all) throw validationError({ ids: WHICH });
  await prisma.notification.updateMany({
    where: { userId: req.auth!.id, readAt: null, ...(body.ids ? { id: { in: body.ids } } : {}) },
    data: { readAt: new Date() },
  });
  res.status(204).end();
});
