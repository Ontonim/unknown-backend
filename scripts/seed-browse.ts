/**
 * Investor website-er DEMO company, product, campaign ar 95 diner sales data.
 *
 *   DATABASE_URL=postgresql://postgres@localhost:5432/testdb npm run browse:seed
 *   npm run browse:seed -- --allow-remote     # jene-shune remote (demo/test) database-e
 *
 * Banano data: pool ar investor songkha-r pichone kono asol investment nai. Asol site-e kokhono chalaio na.
 */
import 'dotenv/config';

const dbUrl = process.env.DATABASE_URL ?? '';
const local = /@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl);
if (!dbUrl || (!local && !process.argv.includes('--allow-remote'))) {
  console.error('DATABASE_URL localhost na. Eta banano demo data; jene-shune remote (demo/test) database-e chalate: --allow-remote');
  process.exit(1);
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** [slug, naam, category, company, plans, status, target, pool, investors, shuru (din age), shesh (din por)] */
const PRODUCTS = [
  ['dhaka-tea-co-premium-blend', 'Premium tea blend', 'food_and_drink', 'dhaka-tea-co', ['high_risk', 'low_risk'], 'live', 5_000_000, 3_200_000, 214, 95, 4],
  ['dhaka-tea-co-green-leaf', 'Green leaf tea', 'food_and_drink', 'dhaka-tea-co', ['low_risk'], 'live', 2_000_000, 2_000_000, 96, 60, 12],
  ['sylhet-crafts-cane-chair', 'Cane chair', 'home_and_furniture', 'sylhet-crafts', ['low_risk'], 'live', 3_000_000, 900_000, 41, 40, 21],
  ['sylhet-crafts-bamboo-lamp', 'Bamboo lamp', 'home_and_furniture', 'sylhet-crafts', ['high_risk'], 'paused', 1_500_000, 600_000, 22, 33, 9],
  ['nakshi-wear-kantha-scarf', 'Kantha scarf', 'clothing', 'nakshi-wear', ['high_risk', 'low_risk'], 'live', 4_000_000, 400_000, 12, 10, 30],
  ['nakshi-wear-winter-shawl', 'Winter shawl', 'clothing', 'nakshi-wear', ['high_risk'], 'scheduled', 2_500_000, 0, 0, -5, 40],
] as const;

const COMPANIES = [
  { slug: 'dhaka-tea-co', name: 'Dhaka Tea Co', category: 'food_and_drink', countries: ['BD', 'GB'], foundedYear: 2018, employees: 85, about: 'We grow, pack and sell black tea.', salesChannels: ['Retail shops', 'Online'], valuationCents: 420_000_000n },
  { slug: 'sylhet-crafts', name: 'Sylhet Crafts', category: 'home_and_furniture', countries: ['BD'], foundedYear: 2020, employees: 34, about: 'Furniture and lamps woven from cane and bamboo.', salesChannels: ['Online'], valuationCents: null },
  { slug: 'nakshi-wear', name: 'Nakshi Wear', category: 'clothing', countries: ['BD', 'AE'], foundedYear: null, employees: null, about: 'Hand-stitched scarves and shawls.', salesChannels: ['Retail shops'], valuationCents: 90_000_000n },
];

/** Protibar ek-i "random" */
let seed = 42;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;

export async function seedBrowse() {
  const { prisma } = await import('../src/lib/prisma.js');
  const { saveFile } = await import('../src/modules/vestora/core/storage.js');
  const now = Date.now();
  const hour = now - (now % HOUR);
  const at = (days: number) => new Date(hour + days * DAY);

  for (const c of COMPANIES) {
    await prisma.listedCompany.upsert({ where: { slug: c.slug }, create: { ...c, verified: true }, update: {} });
  }
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

  for (const [slug, name, category, companySlug, plans, status, target, pool, investors, startedDaysAgo, endsInDays] of PRODUCTS) {
    if (await prisma.listedProduct.findUnique({ where: { slug } })) continue;
    const company = await prisma.listedCompany.findUniqueOrThrow({ where: { slug: companySlug } });
    const startsAt = at(-startedDaysAgo);
    const product = await prisma.listedProduct.create({
      data: {
        slug,
        name,
        category,
        companyId: company.id,
        description: `${name} by ${company.name}. Demo product for testing the investor app.`,
        plans: [...plans],
        investorSharePercent: 40,
        minInvestmentCents: 5_000n,
        maxInvestmentCents: 500_000n,
        forecastMinPercent: -0.5,
        forecastMaxPercent: 3.5,
        priceCents: 500n,
        marginPercent: 18,
        stockInMarket: 3150,
        risks: ['Material prices can rise.', 'Sales are lower in some seasons.'],
        publishedAt: at(-Math.max(startedDaysAgo, 1)),
        campaigns: {
          create: { status, targetCapCents: BigInt(target), poolCents: BigInt(pool), investorCount: investors, startsAt, endsAt: at(endsInDays) },
        },
        formulas: { create: { effectiveFrom: startsAt, type: 'profit_based', startUnitValue: 100, interval: '1h', maxChangePercent: 2 } },
        updates: {
          create: [{ title: 'New shop in Chattogram', body: 'We opened a new shop this month.\nSales started well.', postedAt: at(-3) }],
        },
      },
    });

    if (startedDaysAgo > 0) {
      const rows = [];
      for (let t = startsAt.getTime(); t < hour; t += HOUR) {
        const unitsSold = 5 + Math.floor(random() * 20);
        const revenueCents = unitsSold * 500;
        const profitCents = Math.round(revenueCents * (random() * 0.3 - 0.08));
        rows.push({
          productId: product.id,
          period: new Date(t),
          interval: '1h',
          unitsSold,
          revenueCents: BigInt(revenueCents),
          profitCents: BigInt(profitCents),
          stockInMarket: 3000 + Math.floor(random() * 300),
          poolCents: BigInt(Math.max(pool, 100_000)),
          enteredAt: new Date(t + HOUR + 120_000),
        });
      }
      await prisma.salesRow.createMany({ data: rows });
    }

    const key = `listed/${product.id}/accounts.pdf`;
    await saveFile(key, pdf);
    await prisma.listedDocument.create({ data: { productId: product.id, title: '2025 accounts', type: 'pdf', sizeBytes: pdf.length, storageKey: key } });
    console.log(`  + ${slug}`);
  }

  const tea = await prisma.listedCompany.findUniqueOrThrow({ where: { slug: 'dhaka-tea-co' } });
  if (!(await prisma.listedDocument.findFirst({ where: { companyId: tea.id } }))) {
    const key = `listed/company-${tea.id}/registration.pdf`;
    await saveFile(key, pdf);
    await prisma.listedDocument.create({ data: { companyId: tea.id, title: 'Company registration', type: 'pdf', sizeBytes: pdf.length, storageKey: key } });
  }

  // Wallet test-er jonno (shudhu CRYPTO_PROVIDER=test thakle): shob pair khola
  if (process.env.CRYPTO_PROVIDER === 'test') {
    await prisma.networkSetting.updateMany({ data: { depositsOpen: true, withdrawalsOpen: true } });
    console.log('  + deposit/withdraw pair gulo test-er jonno khola');
  }
}

if (process.argv[1]?.endsWith('seed-browse.ts')) {
  seedBrowse()
    .then(async () => {
      await (await import('../src/lib/prisma.js')).prisma.$disconnect();
      console.log('Demo browse data ready.');
      process.exit(0);
    })
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
