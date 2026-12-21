/**
 * Invest (doc 06: 28, 44-46) ar Portfolio (doc 07: 47-50). `/api`-er niche mount, shudhu USER.
 * Router `/api`-te mount, tai router-level middleware nai: shob kichu route-e.
 */
import { Router } from 'express';
import { z } from 'zod';
import type { Campaign, ListedInvestment, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { clockNow } from '../../lib/clock';
import { centsToNumber, CURRENCY } from '../../lib/cents';
import { runIdempotent } from '../../lib/idempotency';
import { cursorPageQuery, decodeCursor, pageOf } from '../../lib/pagination';
import type { Plan } from '../../lib/payout';
import { DAY_MS, estimateReturns } from '../../lib/unitValue';
import { authenticate, requireRole } from '../../middleware/auth';
import { effectiveStatus } from '../browse/campaign';
import { catalogIndex, patchCampaign } from '../browse/catalog';
import { ApiError, parse, validationError } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { portfolioSummary, productViews, RUNNING, toInvestment, toInvestments, type ProductView } from './dto';
import {
  amountField,
  assertLockDays,
  campaignClosed,
  cancelInvestment,
  invest,
  investmentNotFound,
  investSettings,
  investTarget,
  kycRequired,
  lockDaysField,
  planField,
  productNotFound,
  setAutoRenew,
} from './service';
import { investmentSteps, roundProfitCents } from './round';

export const investRouter = Router();
const investor = [authenticate, requireRole('USER')];
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const idOf = (raw: unknown) => {
  if (typeof raw !== 'string' || !ID.test(raw)) throw investmentNotFound();
  return raw;
};

const one = async (row: ListedInvestment, now: Date) => (await toInvestments([row], now))[0]!;

/**
 * Pool bodlale product page shathe shathe notun songkha dekhay (puro catalog abar load na kore).
 * Transaction-er UPDATE-er ferot deya campaign theke: commit-er por abar porte hoy na.
 */
const refreshCampaign = (c: Campaign) =>
  patchCampaign(c.productId, { poolCents: centsToNumber(c.poolCents), investorCount: c.investorCount });

/* ------------------------------- 28. estimate ------------------------------- */

const digits = (v: unknown) => (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v);
// App `fields.amount`-e dekhay, tai query-r `amountCents`-er error oi naame
const estimateQuery = z.object({
  plan: planField,
  lockDays: z.preprocess(digits, lockDaysField.optional()),
  amount: z.preprocess(digits, amountField),
});

investRouter.get('/products/:slug/estimate', ...investor, async (req, res) => {
  if (req.auth!.kycStatus !== 'approved') throw kycRequired();
  const q = parse(estimateQuery, { ...req.query, amount: req.query.amountCents });
  const product = (await catalogIndex()).bySlug.get(String(req.params.slug));
  if (!product) throw productNotFound();
  const now = await clockNow();
  if (effectiveStatus(product.campaign, now.getTime()) !== 'live') throw campaignClosed();
  if (!product.plans.includes(q.plan)) throw validationError({ plan: 'This product does not offer that plan.' });

  // Funding round: low risk-e nishchit hisab; high risk-er fol slot shesh howar age jana jay na
  const round = product.funding;
  if (round) {
    if (round.plan !== 'low_risk' || round.returnRange === null || !round.payoutAt) {
      throw new ApiError(409, 'estimate_unavailable', 'The result is shown when your slot ends.');
    }
    // Ashol % gopon (0016): range-er dui matha, majhe expected
    const at = (percent: number) => centsToNumber(BigInt(q.amount) + roundProfitCents(BigInt(q.amount), percent));
    const { minPercent, maxPercent } = round.returnRange;
    res.json({
      currency: CURRENCY, amountCents: q.amount, returnsAt: round.payoutAt,
      goodCents: at(maxPercent), expectedCents: at((minPercent + maxPercent) / 2), poorCents: at(minPercent), basis: 'range',
    });
    return;
  }
  assertLockDays(q.plan, q.lockDays ?? 0);

  const estimate = estimateReturns({
    series: product.series,
    plan: q.plan as Plan,
    lockDays: q.lockDays!,
    amountCents: BigInt(q.amount),
    forecast: product.forecast,
    now: now.getTime(),
  });
  if (!estimate) throw new ApiError(409, 'estimate_unavailable', 'There is not enough data for an estimate yet.');
  res.json({
    currency: CURRENCY,
    amountCents: q.amount,
    returnsAt: iso(new Date(now.getTime() + q.lockDays! * DAY_MS)),
    goodCents: centsToNumber(estimate.goodCents),
    expectedCents: centsToNumber(estimate.expectedCents),
    poorCents: centsToNumber(estimate.poorCents),
    basis: estimate.basis,
  });
});

/* -------------------------------- 44. invest -------------------------------- */

const investBody = z.object({
  productSlug: z.string({ error: 'Choose a product.' }).min(1, 'Choose a product.').max(100),
  plan: planField,
  lockDays: lockDaysField.optional(),
  slotHours: z.number({ error: 'Choose a slot.' }).int('Choose a slot.').nullish(),
  amountCents: amountField,
  autoRenew: z.boolean({ error: 'Choose on or off.' }).default(false),
  acceptedRisk: z.literal(true, { error: 'Tick the box to confirm you understand the risk.' }),
});

investRouter.post('/investments', ...investor, async (req, res) => {
  const body = parse(investBody, req.body);
  const userId = req.auth!.id;
  const now = await clockNow();
  // Transaction-er age load (cache ar lock chhara read): product view, setting, product + campaign.
  // Product na paoa gele-o replay cholte hobe, tai error bhitore
  const [{ bySlug }, settings, target] = await Promise.all([catalogIndex(), investSettings(now), investTarget(prisma, body.productSlug)]);
  const listed = bySlug.get(body.productSlug);
  const view: ProductView | undefined = listed && (await productViews([listed.id], now)).get(listed.id);

  let campaign: Campaign | null = null;
  const result = await runIdempotent(req, async (tx) => {
    const opened = await invest(tx, userId, body, view, now, { settings, target });
    campaign = opened.campaign;
    return { status: 201, body: toInvestment(opened, view!, now) };
  });
  if (campaign && !result.replayed) await refreshCampaign(campaign);
  res.status(result.status).json(result.body);
});

/* -------------------------------- 45. cancel -------------------------------- */

investRouter.post('/investments/:id/cancel', ...investor, async (req, res) => {
  const id = idOf(req.params.id);
  const userId = req.auth!.id;
  const now = await clockNow();
  const own = await prisma.listedInvestment.findFirst({ where: { id, userId }, select: { productId: true } });
  const view = own ? (await productViews([own.productId], now)).get(own.productId) : undefined;

  let campaign: Campaign | null = null;
  const result = await runIdempotent(req, async (tx) => {
    const cancelled = await cancelInvestment(tx, id, { investorId: userId }, now);
    campaign = cancelled.campaign;
    return { status: 200, body: toInvestment(cancelled, view!, now) };
  });
  if (campaign && !result.replayed) await refreshCampaign(campaign);
  res.status(result.status).json(result.body);
});

/* ------------------------------ 46. auto-renew ------------------------------ */

const autoRenewBody = z.object({ autoRenew: z.boolean({ error: 'Choose on or off.' }) });

investRouter.patch('/investments/:id', ...investor, async (req, res) => {
  const id = idOf(req.params.id);
  const { autoRenew } = parse(autoRenewBody, req.body);
  const row = await setAutoRenew(req.auth!.id, id, autoRenew, prisma);
  res.json(await one(row, await clockNow()));
});

/* ------------------------------ 47. portfolio ------------------------------- */

investRouter.get('/portfolio/summary', ...investor, async (req, res) => {
  res.json(await portfolioSummary(req.auth!.id, await clockNow()));
});

/* ------------------------------- 48-50. list -------------------------------- */

const TABS = {
  active: { statuses: [...RUNNING], field: 'maturesAt', direction: 'asc' },
  completed: { statuses: ['paid_out'], field: 'paidOutAt', direction: 'desc' },
  cancelled: { statuses: ['cancelled'], field: 'createdAt', direction: 'desc' },
} as const;

const listQuery = cursorPageQuery.extend({ status: z.enum(['active', 'completed', 'cancelled'], { error: 'Use active, completed or cancelled.' }) });
const listCursor = z.object({ s: z.string(), at: z.iso.datetime(), id: z.string() });

investRouter.get('/investments', ...investor, async (req, res) => {
  const q = parse(listQuery, req.query);
  const { statuses, field, direction } = TABS[q.status];
  const after = q.cursor ? decodeCursor(q.cursor, listCursor.refine((c) => c.s === q.status)) : null;
  const past = direction === 'asc' ? 'gt' : 'lt';
  const rows = await prisma.listedInvestment.findMany({
    where: {
      userId: req.auth!.id,
      status: { in: [...statuses] },
      ...(after
        ? ({
            OR: [{ [field]: { [past]: new Date(after.at) } }, { [field]: new Date(after.at), id: { [past]: after.id } }],
          } as Prisma.ListedInvestmentWhereInput)
        : {}),
    },
    orderBy: [{ [field]: direction }, { id: direction }],
    take: q.limit + 1,
  });
  const page = pageOf(rows, q.limit, (r) => ({ s: q.status, at: r[field]!.toISOString(), id: r.id }));
  res.json({ data: await toInvestments(page.data, await clockNow()), nextCursor: page.nextCursor });
});

async function mine(id: unknown, userId: string) {
  const row = await prisma.listedInvestment.findFirst({ where: { id: idOf(id), userId } });
  if (!row) throw investmentNotFound();
  return row;
}

investRouter.get('/investments/:id', ...investor, async (req, res) => {
  res.json(await one(await mine(req.params.id, req.auth!.id), await clockNow()));
});

/** Round investment-er dhap (0016): investor shudhu dhap dekhe, admin/company-r taka na */
investRouter.get('/investments/:id/progress', ...investor, async (req, res) => {
  const id = idOf(req.params.id);
  const userId = req.auth!.id;
  // Investment ar tar campaign parallel (ek round trip); campaign-o shudhu nijer investment diye khoja
  const [row, campaign, now] = await Promise.all([
    mine(id, userId),
    prisma.campaign.findFirst({ where: { investments: { some: { id, userId } } } }),
    clockNow(),
  ]);
  if (row.returnPercent === null || !campaign) return void res.json({ steps: [] });
  res.json({ steps: await investmentSteps(prisma, row, campaign, now) });
});

/** Eki muhurter event ei krome */
const EVENT_ORDER = ['invested', 'started', 'calculating', 'cancelled', 'paid_out', 'renewed'];

investRouter.get('/investments/:id/events', ...investor, async (req, res) => {
  const id = idOf(req.params.id);
  // Malikana check ar event parallel: event shudhu `mine` thik hole pathano hoy
  const [, events] = await Promise.all([mine(id, req.auth!.id), prisma.listedInvestmentEvent.findMany({ where: { investmentId: id } })]);
  res.json(
    events
      .sort((a, b) => a.at.getTime() - b.at.getTime() || EVENT_ORDER.indexOf(a.type) - EVENT_ORDER.indexOf(b.type))
      .map((e) => ({ type: e.type, at: iso(e.at) })),
  );
});
