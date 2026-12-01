/** GET /stats: dine ekbar (UTC date) hisab kore vestora_stats_snapshots-e rakha hoy */
import type { Prisma, VDiligenceStage } from '@prisma/client';
import { prisma } from '../../../lib/prisma';
import { DILIGENCE_PERIOD_MONTHS, DILIGENCE_STAGES } from '../config';
import { catalog } from '../opportunities/catalog';
import { sqlUtc } from '../core/format';

const DAY_MS = 86_400_000;

function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return Math.round(s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2);
}

export async function computeStats(asOf: string) {
  const since = new Date();
  since.setUTCMonth(since.getUTCMonth() - DILIGENCE_PERIOD_MONTHS);
  const items = await catalog();
  const funded = items.filter((i) => i.card.status === 'funded');

  const [raised, verifiedVestora, verifiedApp, lastFunding, checks, declined] = await Promise.all([
    prisma.vCommitment.aggregate({ where: { status: { in: ['in_escrow', 'invested'] } }, _sum: { amountCents: true } }),
    prisma.vUser.count({ where: { accountType: { not: 'company' }, kycStatus: 'approved' } }),
    prisma.user.count({ where: { role: 'USER', kycStatus: 'approved' } }), // investor website (/api) account
    prisma.vCommitment.groupBy({
      by: ['opportunityId'],
      where: { status: { in: ['in_escrow', 'invested'] }, opportunityId: { in: funded.map((i) => i.id) } },
      _max: { fundedAt: true },
    }),
    prisma.$queryRaw<{ stage: VDiligenceStage; reviewed: number; passed: number }[]>`
      SELECT "stage",
             COUNT(DISTINCT COALESCE("applicationId", "opportunityId", "id"))::int AS reviewed,
             (COUNT(DISTINCT COALESCE("applicationId", "opportunityId", "id")) FILTER (WHERE "result" = 'passed'))::int AS passed
      FROM "vestora_diligence_checks"
      WHERE "result" <> 'pending' AND "completedAt" >= ${sqlUtc(since)}
      GROUP BY "stage"`,
    prisma.vCompanyApplication.groupBy({
      by: ['declineReason'],
      where: { status: 'declined', decidedAt: { gte: since }, declineReason: { not: null } },
      _count: { _all: true },
    }),
  ]);

  // Round koto din open chilo: opensAt -> target pura howar shomoy (ba deadline)
  const lastById = new Map(lastFunding.map((f) => [f.opportunityId, f._max.fundedAt]));
  const daysOpen = funded.map((i) => {
    const closes = Date.parse(i.card.closesAt);
    const end = Math.min(closes, lastById.get(i.id)?.getTime() ?? closes);
    return Math.max(0, (end - Date.parse(i.card.opensAt)) / DAY_MS);
  });

  const declinedTotal = declined.reduce((n, d) => n + d._count._all, 0);

  return {
    asOf,
    raisedTotalCents: Number(raised._sum.amountCents ?? 0),
    companiesFunded: funded.length,
    verifiedInvestors: verifiedVestora + verifiedApp,
    countries: new Set(items.map((i) => i.card.country)).size,
    medianDaysOpen: median(daysOpen),
    diligence: {
      periodMonths: DILIGENCE_PERIOD_MONTHS,
      // Prothom stage = koyta business review hoyeche (applicant); porer gulo = koyta pass koreche.
      // Frontend "pass %" = sesh count / prothom count.
      funnel: DILIGENCE_STAGES.map((s, index) => {
        const row = checks.find((c) => c.stage === s.stage);
        return {
          stage: s.stage,
          title: s.title,
          count: (index === 0 ? row?.reviewed : row?.passed) ?? 0,
          duration: s.duration,
        };
      }),
      declineReasons: declined
        .map((d) => ({ reason: d.declineReason!, percent: Math.round((d._count._all / declinedTotal) * 100) }))
        .sort((a, b) => b.percent - a.percent),
    },
  };
}

export async function dailyStats() {
  const asOf = new Date().toISOString().slice(0, 10);
  const saved = await prisma.vStatsSnapshot.findUnique({ where: { asOf } });
  if (saved) return saved.data;
  const data = await computeStats(asOf);
  // Dui instance ek shathe hisab korle prothom ta thake
  await prisma.vStatsSnapshot.createMany({
    data: [{ asOf, data: data as unknown as Prisma.InputJsonValue }],
    skipDuplicates: true,
  });
  return data;
}
