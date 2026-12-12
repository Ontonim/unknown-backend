/**
 * Funding round-er taka (admin docs 09, "Round money"): A125 company-ke pathano, A126 company-r ferot.
 * Duto-i ledger-e hate kora entry, step-up code ar audit log soho.
 */
import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { clockNow } from '../../lib/clock';
import { centsToNumber } from '../../lib/cents';
import { invalidateCatalog } from '../browse/catalog';
import { companyAccount, RESERVE } from '../invest/ledger';
import { roundAccount, roundBalanceCents, roundMoney } from '../invest/round';
import { lockCampaign } from '../invest/service';
import { ApiError, parse } from '../vestora/core/errors';
import { usd } from '../investor-wallet/chain';
import { permit, reasonField, stepUp } from './core';
import { findProduct, productDto } from './products';
import { writeManual } from './treasury';
import { runIdempotent } from '../../lib/idempotency';
import { notifyCompany } from '../notifications/company';

type Tx = Prisma.TransactionClient;

export const adminRoundsRouter = Router(); // /api/admin/products

const amount = z.number({ error: 'Enter an amount in cents.' }).int().positive('Enter an amount.').max(1_000_000_000_000);
// Cash (0016): crypto-r hash lage na; chaile ekta note/reference
const reference = z.string().trim().max(200).nullish().transform((v) => v || null);

/** Approve howa round product-er shesh campaign, lock kora */
async function roundOf(tx: Tx, id: string) {
  const p = await findProduct(tx, id);
  const last = p.campaigns.at(-1);
  if (p.fundingModel !== 'round' || p.reviewStatus !== 'approved' || !last) {
    throw new ApiError(409, 'not_a_round', 'This product is not an approved funding round.');
  }
  return { p, campaign: await lockCampaign(tx, last.id), plan: p.plans[0] ?? 'low_risk' };
}

/**
 * Dena shodh: investor-der pawna mitiye round-e baki thakle reserve-ke ferot (round -> reserve).
 * Ferot (A126)-er por call hoy.
 */
async function repayReserve(tx: Tx, id: string, req: Parameters<typeof writeManual>[1]) {
  const { p, campaign, plan } = await roundOf(tx, id);
  const money = await roundMoney(tx, campaign, plan);
  const back = money.debtCents < money.surplusCents ? money.debtCents : money.surplusCents;
  if (back <= 0n) return;
  await writeManual(
    tx, req,
    { type: 'round_debt_repaid', from: roundAccount(campaign.id), to: RESERVE, amountCents: back, companyId: p.companyId, productId: p.id },
    'The company paid back what the reserve fund had covered.',
  );
  await tx.campaign.update({ where: { id: campaign.id }, data: { reserveRepaidCents: { increment: back } } });
}

// A125: round-er taka company-ke. Low risk: taka tola shesh holei; high risk: shudhu lav deyar por baki
adminRoundsRouter.post('/:id/round/release', permit('company.funding'), stepUp, async (req, res) => {
  const input = parse(z.object({ amountCents: amount, reference, reason: reasonField }), req.body);
  const id = String(req.params.id);
  const now = await clockNow();
  const result = await runIdempotent(req, async (tx) => {
    const { p, campaign, plan } = await roundOf(tx, id);
    if (plan === 'low_risk' && campaign.endsAt > now && campaign.status !== 'closed') {
      throw new ApiError(409, 'round_still_raising', 'Send the money after funding ends.');
    }
    const money = await roundMoney(tx, campaign, plan);
    if (BigInt(input.amountCents) > money.releasableCents) {
      throw new ApiError(422, 'insufficient_balance', `Only ${usd(money.releasableCents)} can be sent now.`, { availableCents: centsToNumber(money.releasableCents) });
    }
    await writeManual(
      tx, req,
      { type: 'round_release', from: roundAccount(campaign.id), to: companyAccount(p.companyId), amountCents: BigInt(input.amountCents), companyId: p.companyId, productId: p.id, reference: input.reference },
      input.reason,
    );
    await tx.campaign.update({
      where: { id: campaign.id },
      data: { releasedCents: { increment: BigInt(input.amountCents) }, releasedAt: campaign.releasedAt ?? now },
    });
    await notifyCompany(tx, p.companyId, { type: 'company_paid', title: `The admin paid you ${usd(BigInt(input.amountCents))}`, body: `For ${p.name}, in cash.`, productId: p.id });
    return { status: 200, body: { id: p.id } };
  });
  if (!result.replayed) invalidateCatalog();
  res.json(await productDto(id));
});

// A126: company round-er taka (ba lav) ferot dilo
adminRoundsRouter.post('/:id/round/repayment', permit('company.funding'), stepUp, async (req, res) => {
  const input = parse(z.object({ amountCents: amount, reference, receivedAt: z.iso.datetime(), reason: reasonField.nullish() }), req.body);
  const id = String(req.params.id);
  const result = await runIdempotent(req, async (tx) => {
    const { p, campaign } = await roundOf(tx, id);
    await writeManual(
      tx, req,
      {
        type: 'round_repayment', from: companyAccount(p.companyId), to: roundAccount(campaign.id), amountCents: BigInt(input.amountCents),
        companyId: p.companyId, productId: p.id, reference: input.reference, meta: { receivedAt: input.receivedAt },
      },
      input.reason ?? null,
    );
    await tx.campaign.update({ where: { id: campaign.id }, data: { repaidCents: { increment: BigInt(input.amountCents) } } });
    await repayReserve(tx, id, req);
    await notifyCompany(tx, p.companyId, { type: 'company_received', title: `The admin recorded ${usd(BigInt(input.amountCents))} from you`, body: `For ${p.name}, in cash.`, productId: p.id });
    return { status: 200, body: { id: p.id } };
  });
  if (!result.replayed) invalidateCatalog();
  res.json(await productDto(id));
});

/* ------------------------------- summaries -------------------------------- */

/** Company-r shob round (Funding page, A120/A124) */
export async function companyRounds(companyId: string) {
  const campaigns = await prisma.campaign.findMany({
    where: { product: { companyId, fundingModel: 'round', reviewStatus: 'approved' } },
    include: { product: { select: { id: true, name: true, plans: true } } },
    orderBy: [{ startsAt: 'desc' }, { id: 'asc' }],
  });
  return Promise.all(
    campaigns.map(async (c) => {
      const plan = c.product.plans[0] ?? 'low_risk';
      const [m, balance] = await Promise.all([roundMoney(prisma, c, plan), roundBalanceCents(prisma, c)]);
      return {
      productId: c.product.id,
      name: c.product.name,
      round: c.round,
      plan,
      raisedCents: centsToNumber(c.raisedAtCloseCents ?? c.poolCents),
      releasedCents: centsToNumber(c.releasedCents),
      repaidCents: centsToNumber(c.repaidCents),
      owedCents: centsToNumber(m.owedCents),
      shortCents: centsToNumber(m.shortCents),
      debtCents: centsToNumber(m.debtCents),
      // Positive: admin company-ke debe; negative: company admin-ke debe (0016)
      balanceCents: centsToNumber(balance),
      releasableCents: centsToNumber(m.releasableCents),
      status: c.status,
      startsAt: c.startsAt.toISOString(),
      endsAt: c.endsAt.toISOString(),
      payoutAt: c.payoutAt && c.payoutAt.toISOString(),
      };
    }),
  );
}

/** Shob company-r hisab (Treasury, 0016): round soho company, prottek round alada line */
export async function companyLedgers() {
  const companies = await prisma.listedCompany.findMany({
    where: { products: { some: { fundingModel: 'round', reviewStatus: 'approved' } } },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  });
  return Promise.all(
    companies.map(async (c) => {
      const rounds = await companyRounds(c.id);
      return {
        companyId: c.id,
        name: c.name,
        raisedCents: rounds.reduce((n, r) => n + r.raisedCents, 0),
        paidCents: rounds.reduce((n, r) => n + r.releasedCents, 0),
        receivedCents: rounds.reduce((n, r) => n + r.repaidCents, 0),
        debtCents: rounds.reduce((n, r) => n + r.debtCents, 0),
        balanceCents: rounds.reduce((n, r) => n + r.balanceCents, 0),
        rounds,
      };
    }),
  );
}

/**
 * Reserve-er dai: company ar kichu na dile chalu round-e reserve-ke koto dite hobe.
 * Reserve er cheye kom hole admin-ke shotorko kora hoy.
 */
export async function roundExposureCents() {
  const campaigns = await prisma.campaign.findMany({
    where: { status: { not: 'completed' }, product: { fundingModel: 'round', reviewStatus: 'approved' } },
    include: { product: { select: { plans: true } } },
  });
  let total = 0n;
  const money = await Promise.all(campaigns.map((c) => roundMoney(prisma, c, c.product.plans[0] ?? 'low_risk')));
  for (const m of money) total += m.shortCents;
  return total;
}
