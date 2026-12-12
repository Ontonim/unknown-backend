/**
 * Classic bad (0016): purono demo product muche notun funding round demo data.
 *
 *   npx tsx scripts/round-demo-reset.ts            # shudhu dekhay ki muchbe ar ki banabe (kichu bodlay na)
 *   npx tsx scripts/round-demo-reset.ts --apply    # shotti muche ar banay
 *
 * Age migration 0016 chalate hobe (`npm run db:migrate`).
 * Cholti investment-er ashol taka investor-er wallet-e ferot jay (cancel-er moto ledger soho), tarpor product muche.
 * Ledger-er purono entry theke jay (itihash), shudhu product ar investment row muche.
 */
import 'dotenv/config';
import { Prisma, PrismaClient } from '@prisma/client';
import { adjustWallet, newReference } from '../src/modules/investor-wallet/core';
import { bucketOf } from '../src/modules/invest/service';
import { AVAILABLE, poolAccount, post } from '../src/modules/invest/ledger';
import { publicFileUrl } from '../src/modules/staff/files';

const db = new PrismaClient();
const APPLY = process.argv.includes('--apply');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const usd = (c: bigint | number) => `$${(Number(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;

type Seed = {
  company: string;
  name: string;
  category: string;
  description: string;
  plan: 'low_risk' | 'high_risk';
  /** Ekhon theke koto ghonta por shuru (negative = shuru hoye geche) */
  startsInHours: number;
  raiseDays: number;
  targetCents: bigint;
  ownCents: bigint | null;
  minCents: bigint;
  maxCents: bigint;
  risks: string[];
  low?: { exact: number; min: number; max: number; workDays: number; payoutDays: number };
  high?: { slot: number; percent: number; minX: number; maxX: number; reason: string }[];
};

const SEEDS: Seed[] = [
  {
    company: 'Dhaka Tea Co',
    name: 'Tea garden expansion',
    category: 'food_and_drink',
    description: 'We are adding 12 acres to our Sylhet garden and need working money for saplings, labour and irrigation for one season.',
    plan: 'low_risk',
    startsInHours: -24,
    raiseDays: 6,
    targetCents: 3_000_000n,
    ownCents: 2_000_000n,
    minCents: 10_000n,
    maxCents: 500_000n,
    risks: ['Bad weather can delay the harvest.', 'Tea prices can fall during the season.'],
    low: { exact: 8.5, min: 7, max: 10, workDays: 14, payoutDays: 15 },
  },
  {
    company: 'Nakshi Wear',
    name: 'Winter collection production',
    category: 'fashion',
    description: 'Fabric and tailoring for 3,000 winter shawls sold through our shops and online before the cold season.',
    plan: 'low_risk',
    startsInHours: 48,
    raiseDays: 7,
    targetCents: 2_000_000n,
    ownCents: 800_000n,
    minCents: 5_000n,
    maxCents: 300_000n,
    risks: ['A warm winter can slow sales.', 'Fabric delivery can be late.'],
    low: { exact: 7, min: 6, max: 9, workDays: 21, payoutDays: 22 },
  },
  {
    company: 'Sylhet Crafts',
    name: 'Bamboo craft export',
    category: 'consumer_goods',
    description: 'Short trading slots on a shipment of bamboo lamps and baskets. Each slot ends with the price we sell at.',
    plan: 'high_risk',
    startsInHours: -2,
    raiseDays: 5,
    targetCents: 1_500_000n,
    ownCents: 300_000n,
    minCents: 2_000n,
    maxCents: 100_000n,
    risks: ['You can lose all the money you put in a slot.', 'The result depends on the buyer price at the end of the slot.'],
    high: [
      { slot: 4, percent: 12, minX: 0, maxX: 2, reason: 'A buyer in Dubai paid above our asking price.' },
      { slot: 8, percent: -20, minX: 0, maxX: 2, reason: 'The shipping cost went up, so we sold for less.' },
      { slot: 24, percent: 60, minX: 0, maxX: 4, reason: 'A large order came in and we sold the whole lot.' },
    ],
  },
  {
    company: 'Nakshi Wear',
    name: 'Eid stock trading',
    category: 'fashion',
    description: 'Fast slots on Eid stock bought at wholesale. Results are set by the price we sell the stock for.',
    plan: 'high_risk',
    startsInHours: 30,
    raiseDays: 4,
    targetCents: 1_000_000n,
    ownCents: null,
    minCents: 2_000n,
    maxCents: 50_000n,
    risks: ['You can lose all the money you put in a slot.'],
    high: [
      { slot: 4, percent: 5, minX: 0.5, maxX: 1.5, reason: 'Sales were steady during the slot.' },
      { slot: 12, percent: 150, minX: 0, maxX: 4, reason: 'A wholesale buyer took most of the stock.' },
    ],
  },
];

const slugOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

async function main() {
  const now = new Date();
  const products = await db.listedProduct.findMany({
    // select: migration-er age-o dry run chole
    select: { id: true, name: true, fundingModel: true, reviewStatus: true, company: { select: { name: true } }, investments: { where: { status: { in: ['active', 'calculating'] } } } },
    orderBy: { createdAt: 'asc' },
  });
  const all = await db.listedInvestment.count({ where: { productId: { in: products.map((p) => p.id) } } });

  console.log(`\n=== Muchbe: ${products.length} product, ${all} investment ===`);
  for (const p of products) {
    const refund = p.investments.reduce((n, i) => n + i.amountCents, 0n);
    console.log(`- ${p.company.name} / ${p.name} [${p.fundingModel}, ${p.reviewStatus}]${p.investments.length ? `: ${p.investments.length} cholti investment, ${usd(refund)} wallet-e ferot` : ''}`);
  }
  const companies = await db.listedCompany.findMany({ where: { name: { in: [...new Set(SEEDS.map((s) => s.company))] } }, select: { id: true, name: true } });
  console.log(`\n=== Banabe: ${SEEDS.length} funding round ===`);
  for (const s of SEEDS) {
    const c = companies.find((x) => x.name === s.company);
    const when = s.startsInHours > 0 ? `coming soon (${s.startsInHours} ghonta por)` : 'live';
    console.log(`- ${s.company}${c ? '' : ' (COMPANY NAI, bad jabe)'} / ${s.name}: ${s.plan}, ${when}, target ${usd(s.targetCents)}`);
  }
  if (!APPLY) {
    console.log('\nKichu bodlano hoyni. Shotti korte: --apply');
    return;
  }

  // 1. Cholti investment: ashol taka wallet-e ferot (cancel-er moto)
  for (const p of products) {
    for (const i of p.investments) {
      await db.$transaction(async (tx) => {
        const ok = await adjustWallet(tx, i.userId, { availableCents: i.amountCents, [bucketOf(i.plan)]: -i.amountCents });
        if (!ok) throw new Error(`wallet ${i.userId}: invested balance too small for ${i.id}`);
        await tx.walletTransaction.create({
          data: { userId: i.userId, type: 'invest_cancel', status: 'completed', amountCents: i.amountCents, reference: newReference('INV'), investmentId: i.id, createdAt: now, completedAt: now },
        });
        await post(tx, { userId: i.userId, investmentId: i.id, productId: p.id, at: now, actorId: null }, [
          { type: 'invest_cancel', from: poolAccount(p.id), to: AVAILABLE, amountCents: i.amountCents, note: 'Demo product removed (Classic ended).' },
        ]);
      });
    }
  }
  // 2. Product muche (investment, campaign age; baki cascade)
  const ids = products.map((p) => p.id);
  await db.$transaction([
    db.listedInvestment.deleteMany({ where: { productId: { in: ids } } }),
    db.changeRequest.deleteMany({ where: { productId: { in: ids } } }),
    db.campaign.deleteMany({ where: { productId: { in: ids } } }),
    db.listedProduct.deleteMany({ where: { id: { in: ids } } }),
  ]);
  console.log(`\nMuchlam ${ids.length} product.`);

  // 3. Notun round
  for (const s of SEEDS) {
    const company = companies.find((x) => x.name === s.company);
    if (!company) continue;
    const images = await db.storedFile.findMany({ where: { companyId: company.id, purpose: 'product_image' }, orderBy: { createdAt: 'asc' }, take: 6, select: { id: true } });
    const imageIds = images.map((f) => f.id);
    const startsAt = new Date(now.getTime() + s.startsInHours * HOUR);
    const endsAt = new Date(startsAt.getTime() + s.raiseDays * DAY);
    const low = s.low;
    const high = s.high ?? [];
    await db.listedProduct.create({
      data: {
        slug: `${slugOf(s.company)}-${slugOf(s.name)}`,
        companyId: company.id,
        name: s.name,
        category: s.category,
        description: s.description,
        plans: [s.plan],
        investorSharePercent: 0,
        minInvestmentCents: s.minCents,
        maxInvestmentCents: s.maxCents,
        risks: s.risks,
        riskIds: s.risks.map((_, i) => `rsk_seed_${i}`),
        publishedAt: now,
        reviewStatus: 'approved',
        approvedAt: now,
        submittedAt: now,
        fundingModel: 'round',
        ownContributionCents: s.ownCents,
        fixedReturnPercent: low?.exact ?? null,
        returnMinPercent: low?.min ?? null,
        returnMaxPercent: low?.max ?? null,
        slotHours: high.map((h) => h.slot),
        slotRates: high.length ? Object.fromEntries(high.map((h) => [String(h.slot), h.percent])) : Prisma.DbNull,
        slotTerms: high.length ? Object.fromEntries(high.map((h) => [String(h.slot), { minX: h.minX, maxX: h.maxX, reason: h.reason }])) : Prisma.DbNull,
        imageFileIds: imageIds,
        imageFileId: imageIds[0] ?? null,
        imageUrl: imageIds[0] ? publicFileUrl(imageIds[0]) : null,
        campaigns: {
          create: {
            round: 1,
            status: startsAt <= now ? 'live' : 'scheduled',
            targetCapCents: s.targetCents,
            startsAt,
            endsAt,
            ...(low ? { workEndsAt: new Date(endsAt.getTime() + low.workDays * DAY), payoutAt: new Date(endsAt.getTime() + low.payoutDays * DAY) } : {}),
          },
        },
      },
    });
    console.log(`Banalam: ${s.name} (${imageIds.length} chobi)`);
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
