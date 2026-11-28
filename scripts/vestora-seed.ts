/**
 * Vestora DEMO data: frontend-er 6 ta sample business, data room PDF, demo commitment.
 * Shob number banano (sample). Real site-e eta chalaio na.
 *
 *   npm run vestora:seed                      # shudhu localhost database
 *   npm run vestora:seed -- --allow-remote    # jene-shune remote (test) database-e
 *
 * Abar chalaile ager opportunity skip kore.
 *
 *   npm run vestora:seed -- --files-only      # shudhu hariye jawa demo PDF abar banay (database bodlay na)
 *                                             # Render-er disk deploy-er por khali thake, tai build command-e
 */
import 'dotenv/config';
import { PrismaClient, type VInstrument, type VRisk, type VSector } from '@prisma/client';
import { newId } from '../src/modules/vestora/core/format';
import { saveFile } from '../src/modules/vestora/core/storage';

type Demo = {
  slug: string;
  name: string;
  initials: string;
  sector: VSector;
  city: string;
  country: string;
  founded: number;
  employees: number;
  summary: string;
  overview: string;
  instrument: VInstrument;
  target: number;
  raised: number;
  investors: number;
  min: number;
  returns: [number, number];
  term: number;
  daysLeft: number;
  risk: VRisk;
  highlights: string[];
  risks: string[];
  funds: [string, number][];
  financials: [string, string][];
};

const demos: Demo[] = [
  {
    slug: 'northwind-agritech', name: 'Northwind Agritech', initials: 'NA', sector: 'agriculture', city: 'Nakuru', country: 'KE',
    founded: 2019, employees: 86,
    summary: 'Cold-chain storage network cutting post-harvest loss for 9,000 farmers.',
    overview: 'Northwind operates solar-powered cold rooms at collection points across the Rift Valley, letting farmers store produce and sell when prices recover. Revenue comes from per-crate storage fees and a marketplace commission on produce sold to wholesale buyers.',
    instrument: 'revenue_share_note', target: 1_200_000, raised: 912_000, investors: 418, min: 500, returns: [14, 18], term: 36, daysLeft: 12, risk: 'moderate',
    highlights: ['Revenue up 64% year on year, audited', 'Utilisation above 80% at 21 of 24 sites', 'Signed offtake agreements with two national retailers'],
    risks: ['Seasonal revenue concentrated in four harvest months', 'Expansion depends on securing land leases at new sites', 'Exposure to diesel prices for backup generation'],
    funds: [['New cold-storage sites', 62], ['Refrigerated transport', 23], ['Working capital', 15]],
    financials: [['Revenue (FY24)', '$2.1M'], ['Gross margin', '41%'], ['EBITDA', '$310K'], ['Net debt / EBITDA', '1.2×']],
  },
  {
    slug: 'helix-diagnostics', name: 'Helix Diagnostics', initials: 'HD', sector: 'healthcare', city: 'Dhaka', country: 'BD',
    founded: 2016, employees: 214,
    summary: 'Accredited lab chain expanding to four district hospitals.',
    overview: 'Helix runs ISO-accredited diagnostic labs inside partner hospitals, sharing revenue with each hospital. This round funds four new labs under signed ten-year agreements.',
    instrument: 'equity', target: 2_500_000, raised: 1_375_000, investors: 532, min: 1_000, returns: [16, 21], term: 48, daysLeft: 27, risk: 'elevated',
    highlights: ['Seven labs operating, all profitable within 14 months', 'Ten-year exclusive agreements with partner hospitals', 'Experienced management team from regional lab networks'],
    risks: ['Regulatory changes to diagnostic pricing', 'Key-person dependence on the medical director', 'Equipment imports exposed to currency movements'],
    funds: [['Lab equipment', 55], ['Fit-out of hospital sites', 25], ['Staff hiring & training', 20]],
    financials: [['Revenue (FY24)', '$4.6M'], ['Gross margin', '52%'], ['EBITDA', '$880K'], ['Net debt / EBITDA', '0.6×']],
  },
  {
    slug: 'tidewater-logistics', name: 'Tidewater Logistics', initials: 'TL', sector: 'logistics', city: 'Chattogram', country: 'BD',
    founded: 2014, employees: 340,
    summary: 'Port-side fleet and warehousing with signed multi-year contracts.',
    overview: 'Tidewater provides container haulage and bonded warehousing next to the port. The raise finances 40 new trucks already committed under three-year contracts with exporters.',
    instrument: 'asset_backed_note', target: 800_000, raised: 776_000, investors: 301, min: 250, returns: [11, 14], term: 24, daysLeft: 4, risk: 'moderate',
    highlights: ['Note secured on the financed vehicles', 'Contracted revenue covers 1.8× debt service', 'Ten years of profitable trading'],
    risks: ['Port congestion can reduce fleet utilisation', 'Customer concentration: top three clients are 46% of revenue', 'Fuel price volatility'],
    funds: [['Fleet purchase', 80], ['Telematics & maintenance', 12], ['Working capital', 8]],
    financials: [['Revenue (FY24)', '$6.8M'], ['Gross margin', '28%'], ['EBITDA', '$1.1M'], ['Net debt / EBITDA', '1.9×']],
  },
  {
    slug: 'lumen-solar', name: 'Lumen Solar Systems', initials: 'LS', sector: 'energy', city: 'Khulna', country: 'BD',
    founded: 2018, employees: 129,
    summary: 'Rooftop solar for factories under 10-year power purchase agreements.',
    overview: 'Lumen installs and owns rooftop solar systems on industrial buildings and sells the power to the factory at a discount to grid tariffs under long-term agreements.',
    instrument: 'project_bond', target: 1_800_000, raised: 540_000, investors: 197, min: 500, returns: [12, 15], term: 60, daysLeft: 41, risk: 'moderate',
    highlights: ['11 MW installed with zero payment defaults', 'PPAs with export-oriented garment factories', 'Panels insured and performance-guaranteed for 25 years'],
    risks: ['Factory closure would end the PPA early', 'Changes in net-metering policy', 'Long term reduces liquidity'],
    funds: [['Panels & inverters', 70], ['Installation', 20], ['Reserve account', 10]],
    financials: [['Revenue (FY24)', '$1.4M'], ['Gross margin', '63%'], ['EBITDA', '$720K'], ['Net debt / EBITDA', '2.4×']],
  },
  {
    slug: 'kite-learning', name: 'Kite Learning', initials: 'KL', sector: 'education', city: 'Dhaka', country: 'BD',
    founded: 2020, employees: 58,
    summary: 'Exam-prep platform with 140,000 paying students across 40 districts.',
    overview: 'Kite offers live and recorded exam preparation for secondary and university entrance exams, sold on monthly subscriptions through mobile apps and partner schools.',
    instrument: 'convertible_note', target: 1_000_000, raised: 310_000, investors: 164, min: 250, returns: [20, 28], term: 36, daysLeft: 33, risk: 'high',
    highlights: ['Monthly recurring revenue up 3.1× in 18 months', 'Student retention of 71% after six months', 'Partnerships with 260 schools'],
    risks: ['Not yet profitable; runway depends on this raise', 'Competitive market with well-funded rivals', 'Conversion terms dilute if a later round is priced lower'],
    funds: [['Content & product', 45], ['Marketing', 35], ['Operations', 20]],
    financials: [['Revenue (FY24)', '$1.2M'], ['Gross margin', '68%'], ['EBITDA', '−$240K'], ['Cash runway', '9 months']],
  },
  {
    slug: 'meridian-textiles', name: 'Meridian Textiles', initials: 'MT', sector: 'manufacturing', city: 'Gazipur', country: 'BD',
    founded: 2011, employees: 1150,
    summary: 'Certified sustainable knitwear maker adding a recycling line.',
    overview: 'Meridian produces knitwear for European brands and is adding a fibre-recycling line to meet buyer sustainability targets, backed by purchase commitments from two brands.',
    instrument: 'revenue_share_note', target: 3_000_000, raised: 2_160_000, investors: 744, min: 1_000, returns: [13, 16], term: 48, daysLeft: 18, risk: 'elevated',
    highlights: ['Purchase commitments for 60% of new-line capacity', 'Thirteen years of supplying European brands', 'Green-building and fair-labour certifications'],
    risks: ['Dependence on export demand from Europe', 'Execution risk commissioning new machinery', 'Exchange-rate exposure on euro revenue'],
    funds: [['Recycling machinery', 66], ['Factory upgrades', 22], ['Certification & training', 12]],
    financials: [['Revenue (FY24)', '$18.4M'], ['Gross margin', '22%'], ['EBITDA', '$2.6M'], ['Net debt / EBITDA', '1.4×']],
  },
];

const DAY = 86_400_000;
const CITIES = ['Dhaka', 'Chattogram', 'Sylhet', 'Rajshahi', 'Khulna', 'Nairobi', 'Kuala Lumpur'];

/** Ek line lekha shoho choto valid PDF */
function demoPdf(text: string): Buffer {
  const content = `BT /F1 14 Tf 50 780 Td (${text.replace(/[()\\]/g, '')}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((o, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

const documentPdf = (business: string, title: string) => demoPdf(`SAMPLE - ${business} - ${title}`);

/** Database-e thaka demo business-er data room file disk-e ensure kore */
async function restoreFiles() {
  const db = new PrismaClient();
  try {
    const documents = await db.vDocument.findMany({
      where: { opportunity: { slug: { in: demos.map((d) => d.slug) } } },
      include: { opportunity: { select: { name: true } } },
    });
    for (const d of documents) await saveFile(d.storageKey, documentPdf(d.opportunity.name, d.title));
    console.log(`demo files ready: ${documents.length}`);
  } finally {
    await db.$disconnect();
  }
}

async function main() {
  if (process.argv.includes('--files-only')) return restoreFiles();
  const url = process.env.DATABASE_URL ?? '';
  const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
  if (!local && !process.argv.includes('--allow-remote')) {
    console.error('Ei demo data banano sample. DATABASE_URL localhost na, tai bondho. Jene-shune chalate: --allow-remote');
    process.exit(1);
  }
  const db = new PrismaClient();
  try {
    // Demo investor: login kora jay na (passwordHash '!')
    const count = Math.max(...demos.map((d) => d.investors));
    const now = new Date();
    await db.vUser.createMany({
      data: Array.from({ length: count }, (_, i) => ({
        id: `usr_DEMO${String(i).padStart(6, '0')}`,
        accountType: 'individual' as const,
        fullName: `Demo Investor ${i + 1}`,
        email: `demo.investor${i + 1}@example.invalid`,
        phone: `+999${String(i + 1).padStart(9, '0')}`,
        country: 'BD',
        city: CITIES[i % CITIES.length]!,
        passwordHash: '!',
        kycStatus: 'approved' as const,
        termsAcceptedAt: now,
        termsVersion: 'demo',
      })),
      skipDuplicates: true,
    });

    for (const d of demos) {
      if (await db.vOpportunity.findUnique({ where: { slug: d.slug }, select: { id: true } })) {
        console.log(`skip  ${d.slug} (age theke ache)`);
        continue;
      }
      const id = newId('opp');
      const opensAt = new Date(now.getTime() - 20 * DAY);
      const closesAt = new Date(Math.floor((now.getTime() + d.daysLeft * DAY) / 3_600_000) * 3_600_000);

      const documents = [];
      for (const [i, title] of ['Diligence report', 'Audited financial statements', 'Investment agreement'].entries()) {
        const docId = newId('doc');
        const storageKey = `dataroom/${docId}.pdf`;
        const file = documentPdf(d.name, title);
        await saveFile(storageKey, file);
        documents.push({ id: docId, title, type: 'pdf', sizeBytes: file.length, storageKey, sortOrder: i });
      }

      await db.vOpportunity.create({
        data: {
          id, slug: d.slug, name: d.name, initials: d.initials, sector: d.sector, city: d.city, country: d.country,
          summary: d.summary, instrument: d.instrument, minReturnPercent: d.returns[0], maxReturnPercent: d.returns[1],
          termMonths: d.term, minInvestmentCents: BigInt(d.min * 100), targetRaiseCents: BigInt(d.target * 100), risk: d.risk,
          opensAt, closesAt, publishedAt: opensAt, founded: d.founded, employees: d.employees, overview: d.overview,
          highlights: d.highlights, risks: d.risks,
          useOfFunds: d.funds.map(([label, percent]) => ({ label, percent })),
          financials: d.financials.map(([label, value]) => ({ label, value })),
          firstReportDue: new Date('2027-06-30T00:00:00Z'),
          quarterlyRevenue: {
            create: [1, 2, 3, 4].map((q) => ({ period: `2024-Q${q}`, revenueCents: BigInt(30_000_000 + q * 4_200_000), audited: true })),
          },
          diligence: {
            create: (['document_verification', 'business_kyb', 'financial_review', 'legal_governance', 'investment_committee'] as const).map(
              (stage, i) => ({ stage, result: 'passed' as const, completedAt: new Date(opensAt.getTime() - (25 - i * 5) * DAY) }),
            ),
          },
          documents: { create: documents },
        },
      });

      // Commitment gulor jog thik raised amount, investor thik "investors" jon
      const total = d.raised * 100;
      const each = Math.floor(total / d.investors);
      const span = now.getTime() - opensAt.getTime();
      await db.vCommitment.createMany({
        data: Array.from({ length: d.investors }, (_, i) => ({
          id: newId('cmt'),
          eventId: newId('evt'),
          userId: `usr_DEMO${String(i).padStart(6, '0')}`,
          opportunityId: id,
          amountCents: BigInt(i === 0 ? total - each * (d.investors - 1) : each),
          status: 'in_escrow' as const,
          paymentReference: `DEMO-${d.initials}-${i + 1}`,
          committedAt: new Date(opensAt.getTime() + Math.floor((span * (i + 1)) / (d.investors + 1))),
          fundedAt: new Date(opensAt.getTime() + Math.floor((span * (i + 1)) / (d.investors + 1))),
        })),
      });

      if (d.slug === 'tidewater-logistics') {
        await db.vOpportunityEvent.create({
          data: { id: newId('evt'), opportunityId: id, type: 'milestone', text: 'Tidewater Logistics passed 95% of its target', at: new Date(now.getTime() - 600_000) },
        });
      }
      console.log(`added ${d.slug}`);
    }
    await db.vStatsSnapshot.deleteMany({}); // stats notun kore hisab hobe
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
