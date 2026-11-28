/** GET /live: shob number real commitment theke */
import { prisma } from '../../../lib/prisma';
import { iso, sqlUtc } from '../core/format';
import { countryName } from '../core/validators';
import { DHAKA_OFFSET_MS, FLOW_INTERVAL_SEC, FLOW_POINTS } from '../config';
import { catalog, fundedPercent } from '../opportunities/catalog';

const DAY_MS = 86_400_000;
const ROUND_TO_CENTS = 5_000; // $50

export const dhakaMidnight = (now: Date) =>
  new Date(Math.floor((now.getTime() + DHAKA_OFFSET_MS) / DAY_MS) * DAY_MS - DHAKA_OFFSET_MS);

export async function buildLive(now = new Date()) {
  const intervalMs = FLOW_INTERVAL_SEC * 1000;
  const currentBucket = Math.floor(now.getTime() / intervalMs); // cholte thaka interval
  const firstBucket = currentBucket - (FLOW_POINTS - 1);
  const midnight = dhakaMidnight(now);
  const items = await catalog();
  const published = new Map(items.map((i) => [i.id, i.card]));

  const [today, flow, commitments, notes] = await Promise.all([
    prisma.$queryRaw<{ total: bigint; investors: number }[]>`
      SELECT COALESCE(SUM("amountCents"), 0)::bigint AS total, COUNT(DISTINCT "userId")::int AS investors
      FROM "vestora_commitments"
      WHERE "status" IN ('in_escrow', 'invested') AND "fundedAt" >= ${sqlUtc(midnight)} AND "fundedAt" <= ${sqlUtc(now)}`,
    prisma.$queryRaw<{ bucket: number; total: bigint }[]>`
      SELECT FLOOR(EXTRACT(EPOCH FROM "fundedAt") / ${FLOW_INTERVAL_SEC}::int)::int AS bucket,
             SUM("amountCents")::bigint AS total
      FROM "vestora_commitments"
      WHERE "status" IN ('in_escrow', 'invested')
        AND "fundedAt" >= ${sqlUtc(new Date(firstBucket * intervalMs))} AND "fundedAt" <= ${sqlUtc(now)}
      GROUP BY 1`,
    prisma.vCommitment.findMany({
      where: {
        status: { in: ['in_escrow', 'invested'] },
        fundedAt: { lte: now },
        opportunityId: { in: [...published.keys()] },
      },
      orderBy: { fundedAt: 'desc' },
      take: 3,
      // Naam, email, id: kichui select kora hoy na
      select: {
        eventId: true,
        fundedAt: true,
        amountCents: true,
        investorCity: true,
        opportunityId: true,
        user: { select: { city: true, country: true } },
      },
    }),
    prisma.vOpportunityEvent.findMany({
      where: { at: { lte: now }, opportunityId: { in: [...published.keys()] } },
      orderBy: { at: 'desc' },
      take: 3,
    }),
  ]);

  const byBucket = new Map(flow.map((f) => [f.bucket, Number(f.total)]));
  const ref = (opportunityId: string) => {
    const c = published.get(opportunityId)!;
    return { slug: c.slug, name: c.name };
  };

  const events = [
    ...commitments.map((c) => ({
      at: c.fundedAt!,
      body: {
        id: c.eventId,
        type: 'commitment' as const,
        at: iso(c.fundedAt!),
        investorCity: c.investorCity ?? c.user.city ?? countryName(c.user.country),
        amountCents: Math.round(Number(c.amountCents) / ROUND_TO_CENTS) * ROUND_TO_CENTS,
        opportunity: ref(c.opportunityId),
      },
    })),
    ...notes.map((n) => ({
      at: n.at,
      body: { id: n.id, type: n.type, at: iso(n.at), text: n.text, opportunity: ref(n.opportunityId) },
    })),
  ]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, 3)
    .map((e) => e.body);

  const next = items
    .filter((i) => i.card.status === 'open' && Date.parse(i.card.closesAt) > now.getTime())
    .sort((a, b) => Date.parse(a.card.closesAt) - Date.parse(b.card.closesAt))[0]?.card;

  return {
    updatedAt: iso(now),
    committedTodayCents: Number(today[0]?.total ?? 0),
    investorsToday: today[0]?.investors ?? 0,
    flow: {
      intervalSeconds: FLOW_INTERVAL_SEC,
      pointsCents: Array.from({ length: FLOW_POINTS }, (_, i) => byBucket.get(firstBucket + i) ?? 0),
    },
    nextClosing: next
      ? { slug: next.slug, name: next.name, closesAt: next.closesAt, fundedPercent: fundedPercent(next) }
      : null,
    events,
  };
}
