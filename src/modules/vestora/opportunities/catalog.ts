/**
 * Published opportunity + tar raised/investor counter (0027: vestora_commitments-er trigger rakhe).
 * 5 second cache (+ single-flight); load O(opportunity), commitment barle-o bare na.
 */
import type { VOpportunityStatus } from '@prisma/client';
import { prisma } from '../../../lib/prisma';
import { cacheGetOrSet } from '../../../lib/cache';
import { iso } from '../core/format';

export type CatalogItem = {
  id: string;
  storedStatus: VOpportunityStatus;
  fundsArriveAs: string;
  firstReportDue: string | null;
  card: {
    slug: string;
    name: string;
    initials: string;
    logoUrl: string | null;
    sector: string;
    city: string;
    country: string;
    summary: string;
    instrument: string;
    projectedReturn: { minPercent: number; maxPercent: number };
    termMonths: number;
    minInvestmentCents: number;
    targetRaiseCents: number;
    raisedCents: number;
    investorCount: number;
    risk: string;
    status: VOpportunityStatus;
    opensAt: string;
    closesAt: string;
  };
};

async function load(): Promise<CatalogItem[]> {
  const now = new Date();
  // raisedCents = escrow-te thaka + invest hoye jawa committed taka. Card-e lage na emon boro column (overview, financials) pora hoy na
  const rows = await prisma.vOpportunity.findMany({
    where: { publishedAt: { lte: now }, opensAt: { lte: now } },
    select: {
      id: true, status: true, fundsArriveAs: true, firstReportDue: true, slug: true, name: true, initials: true,
      logoUrl: true, sector: true, city: true, country: true, summary: true, instrument: true,
      minReturnPercent: true, maxReturnPercent: true, termMonths: true, minInvestmentCents: true,
      targetRaiseCents: true, raisedCents: true, investorCount: true, risk: true, opensAt: true, closesAt: true,
    },
  });

  return rows.map((o) => ({
    id: o.id,
    storedStatus: o.status,
    fundsArriveAs: o.fundsArriveAs,
    firstReportDue: o.firstReportDue ? o.firstReportDue.toISOString().slice(0, 10) : null,
    card: {
      slug: o.slug,
      name: o.name,
      initials: o.initials,
      logoUrl: o.logoUrl,
      sector: o.sector,
      city: o.city,
      country: o.country,
      summary: o.summary,
      instrument: o.instrument,
      projectedReturn: { minPercent: o.minReturnPercent, maxPercent: o.maxReturnPercent },
      termMonths: o.termMonths,
      minInvestmentCents: Number(o.minInvestmentCents),
      targetRaiseCents: Number(o.targetRaiseCents),
      raisedCents: Number(o.raisedCents),
      investorCount: o.investorCount,
      risk: o.risk,
      status: o.status,
      opensAt: iso(o.opensAt),
      closesAt: iso(o.closesAt),
    },
  }));
}

/** status ekhon-er shomoy diye: target pura -> funded, deadline par -> closed */
export async function catalog(): Promise<CatalogItem[]> {
  const { data } = await cacheGetOrSet('vs:catalog', 5, load);
  const now = Date.now();
  return data.map((item) => {
    const c = item.card;
    let status: VOpportunityStatus = item.storedStatus;
    if (status === 'open') {
      if (c.raisedCents >= c.targetRaiseCents) status = 'funded';
      else if (Date.parse(c.closesAt) <= now) status = 'closed';
    }
    return { ...item, card: { ...c, status } };
  });
}

export const fundedPercent = (c: { raisedCents: number; targetRaiseCents: number }) =>
  c.targetRaiseCents > 0 ? Math.min(100, Math.round((c.raisedCents / c.targetRaiseCents) * 100)) : 0;
