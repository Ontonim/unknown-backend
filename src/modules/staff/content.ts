/** Company updates, questions, hide/unhide: admin docs 04, A63-A66. Ar "data late" email */
import { Router } from 'express';
import { z } from 'zod';
import type { ListingQuestion, ListingUpdate, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { clockNow } from '../../lib/clock';
import { RUNNING } from '../invest/dto';
import { notifyCompanyUpdate } from '../notifications/jobs';
import { notify } from '../notifications/service';
import { ApiError, notFoundError, parse, validationError } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { actorOf, mailOwners, offsetOf, page, permit, reasonOf, record, tableQuery } from './core';
import { productOf } from './products';
import { salesStatuses } from './sales';

/** Plain text (doc 04): HTML tag na */
const plain = (min: number, max: number, message: string) =>
  z.string({ error: message }).trim().min(min, message).max(max, message).refine((v) => !/<\/?[a-z!][^>]*>/i.test(v), 'Use plain text, without HTML.');

const title = plain(3, 80, 'Write a title of 3 to 80 characters.');
const updateText = plain(10, 5000, 'Write 10 to 5,000 characters.');

const updateDto = (u: ListingUpdate) => ({
  id: u.id,
  title: u.title,
  body: u.body,
  postedAt: iso(u.postedAt),
  editedAt: u.editedAt && iso(u.editedAt),
  hidden: u.hiddenAt !== null,
  author: u.author,
});

export const companyUpdatesRouter = Router(); // /api/company/products

companyUpdatesRouter.get('/:id/updates', async (req, res) => {
  const q = parse(tableQuery, req.query);
  const p = await productOf(req);
  const [rows, total] = await Promise.all([
    prisma.listingUpdate.findMany({ where: { productId: p.id }, orderBy: [{ postedAt: 'desc' }, { id: 'desc' }], skip: offsetOf(q.cursor), take: q.limit }),
    prisma.listingUpdate.count({ where: { productId: p.id } }),
  ]);
  res.json(page(rows.map(updateDto), q, total));
});

companyUpdatesRouter.post('/:id/updates', permit('content.write'), async (req, res) => {
  const input = parse(z.object({ title, body: updateText }), req.body);
  const p = await productOf(req);
  const created = await prisma.$transaction(
    async (tx) => {
      const update = await tx.listingUpdate.create({ data: { productId: p.id, ...input, author: actorOf(req) } });
      await notifyCompanyUpdate(tx, update, p);
      await record(tx, req, { action: 'content.update_post', entity: 'ListingUpdate', entityId: update.id, label: update.title, companyId: p.companyId });
      return update;
    },
    { maxWait: 10_000, timeout: 30_000 },
  );
  res.status(201).json(updateDto(created));
});

companyUpdatesRouter.patch('/:id/updates/:updateId', permit('content.write'), async (req, res) => {
  const input = parse(z.object({ title: title.optional(), body: updateText.optional() }), req.body);
  if (!input.title && !input.body) throw validationError({ body: 'Change the title or the text.' });
  const p = await productOf(req);
  const old = await prisma.listingUpdate.findFirst({ where: { id: String(req.params.updateId), productId: p.id } });
  if (!old) throw notFoundError('This update does not exist.');
  const updated = await prisma.$transaction(async (tx) => {
    const updated = await tx.listingUpdate.update({ where: { id: old.id }, data: { ...input, editedAt: new Date() } });
    // Purono lekha audit-e thake
    await record(tx, req, {
      action: 'content.update_edit', entity: 'ListingUpdate', entityId: old.id, label: updated.title, companyId: p.companyId,
      changes: (['title', 'body'] as const).filter((k) => input[k] && input[k] !== old[k]).map((k) => ({ field: k, before: old[k], after: input[k] })),
    });
    return updated;
  });
  res.json(updateDto(updated));
});

/* -------------------------------- questions ------------------------------- */

const questionDto = (q: ListingQuestion) => ({
  id: q.id,
  productId: q.productId,
  body: q.body,
  askedBy: q.askedBy,
  askedAt: iso(q.askedAt),
  hidden: q.hiddenAt !== null,
  answer:
    q.answerBody && q.answeredAt
      ? { body: q.answerBody, answeredAt: iso(q.answeredAt), editedAt: q.answerEditedAt && iso(q.answerEditedAt), by: q.answerBy, hidden: q.answerHiddenAt !== null }
      : null,
});

export const companyQuestionsRouter = Router(); // /api/company/questions

// A64: uttor chara age, tarpor purono age
companyQuestionsRouter.get('/', async (req, res) => {
  const q = parse(tableQuery.extend({ status: z.enum(['unanswered', 'answered']).optional(), productId: z.string().max(100).optional() }), req.query);
  const where: Prisma.ListingQuestionWhereInput = {
    product: { companyId: req.company!.id },
    productId: q.productId,
    ...(q.status ? { answeredAt: q.status === 'answered' ? { not: null } : null } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.listingQuestion.findMany({
      where,
      orderBy: [{ answeredAt: { sort: 'asc', nulls: 'first' } }, { askedAt: 'asc' }, { id: 'asc' }],
      skip: offsetOf(q.cursor),
      take: q.limit,
    }),
    prisma.listingQuestion.count({ where }),
  ]);
  res.json(page(rows.map(questionDto), q, total));
});

const ANSWER = 'Write 10 to 2,000 characters.';
const answerBody = z.object({ body: plain(10, 2000, ANSWER) });

async function ownQuestion(companyId: string, id: string) {
  const q = await prisma.listingQuestion.findFirst({
    where: { id, product: { companyId } },
    include: { product: { select: { slug: true, name: true } } },
  });
  if (!q) throw notFoundError('This question does not exist.');
  return q;
}

// A65
companyQuestionsRouter.post('/:id/answer', permit('content.write'), async (req, res) => {
  const { body } = parse(answerBody, req.body);
  const q = await ownQuestion(req.company!.id, String(req.params.id));
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.listingQuestion.updateMany({ where: { id: q.id, answeredAt: null }, data: { answerBody: body, answeredAt: new Date(), answerBy: actorOf(req) } });
    if (claimed.count !== 1) throw new ApiError(409, 'already_answered', 'This question is already answered.');
    // Notun notification type na: investor app-er jana "company_update"
    await notify(tx, { userId: q.userId, type: 'company_update', title: `Your question was answered`, body, link: { kind: 'product', id: q.product.slug } });
    await record(tx, req, { action: 'content.answer', entity: 'ListingQuestion', entityId: q.id, label: q.product.name });
  });
  res.status(201).json(questionDto(await prisma.listingQuestion.findUniqueOrThrow({ where: { id: q.id } })));
});

companyQuestionsRouter.patch('/:id/answer', permit('content.write'), async (req, res) => {
  const { body } = parse(answerBody, req.body);
  const q = await ownQuestion(req.company!.id, String(req.params.id));
  if (!q.answeredAt) throw notFoundError('This question has no answer yet.');
  const updated = await prisma.$transaction(async (tx) => {
    const updated = await tx.listingQuestion.update({ where: { id: q.id }, data: { answerBody: body, answerEditedAt: new Date() } });
    await record(tx, req, {
      action: 'content.answer_edit', entity: 'ListingQuestion', entityId: q.id, label: q.product.name,
      changes: [{ field: 'answer', before: q.answerBody, after: body }],
    });
    return updated;
  });
  res.json(questionDto(updated));
});

/* ---------------------------------- A66 ----------------------------------- */

export const adminContentRouter = Router(); // /api/admin/content
const target = z.object({ kind: z.enum(['update', 'question', 'answer'], { error: 'Use update, question or answer.' }), id: z.string().max(64) });

for (const action of ['hide', 'unhide'] as const) {
  adminContentRouter.post(`/:kind/:id/${action}`, permit('content.moderate'), async (req, res) => {
    const { kind, id } = parse(target, req.params);
    const reason = reasonOf(req);
    const at = action === 'hide' ? new Date() : null;
    await prisma.$transaction(async (tx) => {
      const found =
        kind === 'update'
          ? await tx.listingUpdate.updateMany({ where: { id }, data: { hiddenAt: at } })
          : kind === 'question'
            ? await tx.listingQuestion.updateMany({ where: { id }, data: { hiddenAt: at } })
            : await tx.listingQuestion.updateMany({ where: { id, answeredAt: { not: null } }, data: { answerHiddenAt: at } });
      if (!found.count) throw notFoundError('That content does not exist.');
      const row =
        kind === 'update'
          ? await tx.listingUpdate.findUniqueOrThrow({ where: { id }, select: { product: { select: { companyId: true } } } })
          : await tx.listingQuestion.findUniqueOrThrow({ where: { id }, select: { product: { select: { companyId: true } } } });
      await record(tx, req, { action: `content.${action}`, entity: kind, entityId: id, companyId: row.product.companyId, reason });
    });
    // Update/question catalog-e nai (browse route sorasori DB pore), tai catalog reload lage na
    res.status(204).end();
  });
}

/* ---------------------------------- jobs ---------------------------------- */

/** Late data: owner-ke din-e sorbochcho ekbar */
export async function runDataLateTick() {
  const now = await clockNow();
  const products = await prisma.listedProduct.findMany({
    where: {
      publishedAt: { not: null },
      OR: [{ dataLateMailedAt: null }, { dataLateMailedAt: { lte: new Date(Date.now() - 86_400_000) } }],
      AND: {
        OR: [
          { campaigns: { some: { status: { in: ['live', 'paused', 'fully_funded'] }, startsAt: { lte: now } } } },
          { investments: { some: { status: { in: [...RUNNING] } } } },
        ],
      },
    },
    select: { id: true, name: true, companyId: true, dataLateMailedAt: true },
  });
  let mailed = 0;
  // Shob product-er sales status ek batch-e (product proti 3 query sequential-er bodole); mail shudhu late gulo-te
  const statuses = await salesStatuses(products.map((p) => p.id), now);
  for (const p of products) {
    if (!statuses.get(p.id)!.late) continue;
    const claimed = await prisma.listedProduct.updateMany({ where: { id: p.id, dataLateMailedAt: p.dataLateMailedAt }, data: { dataLateMailedAt: new Date() } });
    if (!claimed.count) continue;
    mailed++;
    await mailOwners(p.companyId, `Sales data is late: ${p.name}`, `Sales data for ${p.name} is late. Add it so payouts are not held up.`);
  }
  // Payout data-r jonno atke: investment proti ekbar (doc 08)
  const stuck = await prisma.listedInvestment.findMany({
    where: { status: 'calculating', maturesAt: { lt: new Date(now.getTime() - 2 * 3_600_000) } },
    select: { id: true, productId: true, product: { select: { name: true, companyId: true } } },
    take: 200,
  });
  // Ek query-te mark: shudhu notun bosha gula ferot ashe (age mail hoye thakle bad)
  const added = stuck.length
    ? await prisma.appSetting.createManyAndReturn({ data: stuck.map((i) => ({ key: STUCK + i.id, value: '1' })), skipDuplicates: true, select: { key: true } })
    : [];
  const fresh = new Set(added.map((a) => a.key));
  const told = new Set<string>();
  for (const i of stuck) {
    if (!fresh.has(STUCK + i.id) || told.has(i.productId)) continue;
    told.add(i.productId);
    await mailOwners(i.product.companyId, `Payouts are waiting: ${i.product.name}`, `Investors' payouts for ${i.product.name} are waiting for sales data.`);
  }
  await dropStuckMarks(now);
  return { mailed };
}

const STUCK = 'stuck_mailed:';
const STUCK_SWEEP_MS = 3_600_000;
let lastStuckSweep = 0;

/** Ghonta-y ekbar: payout hoye gele (ar calculating na) mark muche, jate app_settings bhore na jay */
async function dropStuckMarks(now: Date) {
  if (now.getTime() - lastStuckSweep < STUCK_SWEEP_MS) return;
  lastStuckSweep = now.getTime();
  await prisma.$executeRaw`DELETE FROM app_settings s WHERE s.key LIKE ${STUCK + '%'}
    AND NOT EXISTS (SELECT 1 FROM listed_investments i WHERE i.id = substring(s.key FROM ${STUCK.length + 1}::int) AND i.status = 'calculating')`;
}
