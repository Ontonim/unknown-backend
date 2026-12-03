/**
 * Demo data: `npm run seed:test` er account gulo (test_admin, test_company, test_user) niye
 *  - company-ke APPROVED kore, wallet-e demo taka dey (admin-er approved deposit-er moto ledger entry shoho)
 *  - user-er wallet-e demo taka dey
 *  - ekta OPEN product ("Demo Red Apple", 5%, 7 din) banay (reserve lock shoho)
 *
 *   npm run seed:test && npm run seed:demo
 *
 * Demo/test database-e chalao. Abar chalaleo duplicate banay na (product thakle skip).
 */
import 'dotenv/config';
import { randomInt } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { moveFunds } from '../src/modules/wallet/service';
import { profitOf } from '../src/lib/money';

const COMPANY_FUND = 500_000_00n; // 500,000 tk (poisha-te)
const USER_FUND = 50_000_00n; // 50,000 tk
const PRODUCT_TITLE = 'Demo Red Apple';

async function main() {
  const prisma = new PrismaClient();
  try {
    const admin = await prisma.user.findUnique({ where: { username: 'test_admin' } });
    const companyUser = await prisma.user.findUnique({ where: { username: 'test_company' } });
    const user = await prisma.user.findUnique({ where: { username: 'test_user' } });
    if (!admin || !companyUser || !user) throw new Error('Run `npm run seed:test` first (test_admin / test_company / test_user needed).');

    const credit = (userId: string, amount: bigint, label: string) =>
      prisma.$transaction(async (tx) => {
        const dep = await tx.depositRequest.create({
          data: {
            userId,
            amount,
            method: 'BKASH',
            trxId: `SEED${Date.now()}${randomInt(1000, 9999)}`,
            status: 'APPROVED',
            reviewedById: admin.id,
            reviewedAt: new Date(),
            note: label,
          },
        });
        await moveFunds(tx, { userId, from: 'EXTERNAL', to: 'AVAILABLE', amount, type: 'DEPOSIT', refType: 'DepositRequest', refId: dep.id, memo: label, createdBy: admin.id });
      });

    let company = await prisma.companyProfile.findUnique({ where: { userId: companyUser.id } });
    if (!company) {
      company = await prisma.companyProfile.create({
        data: {
          userId: companyUser.id,
          name: 'Demo Apple Ltd',
          address: 'Mirpur 10, Dhaka',
          description: 'Demo company (seed)',
          status: 'APPROVED',
          reviewedById: admin.id,
          reviewedAt: new Date(),
        },
      });
      await credit(companyUser.id, COMPANY_FUND, 'Demo seed deposit');
      await credit(user.id, USER_FUND, 'Demo seed deposit');
      console.log('Company approved, wallets funded (company 500,000 tk, user 50,000 tk).');
    } else if (company.status !== 'APPROVED') {
      await prisma.companyProfile.update({ where: { id: company.id }, data: { status: 'APPROVED', rejectReason: null } });
    }

    if (await prisma.product.findFirst({ where: { companyId: company.id, title: PRODUCT_TITLE } })) {
      console.log(`"${PRODUCT_TITLE}" already exists, skipped.`);
      return;
    }
    const target = 100_000_00n;
    const profitBp = 500; // 5%
    const reserve = profitOf(target, profitBp / 100);
    await prisma.$transaction(async (tx) => {
      const p = await tx.product.create({
        data: {
          companyId: company!.id,
          title: PRODUCT_TITLE,
          description: 'Fresh red apples. Invest and get 5% profit after 7 days.',
          images: [],
          minInvest: 100_00n,
          maxInvest: 1_200_00n,
          targetAmount: target,
          profitBp,
          durationDays: 7,
          status: 'OPEN',
          openedAt: new Date(),
          reviewedById: admin.id,
          reviewedAt: new Date(),
          reserveAmount: reserve,
        },
      });
      await moveFunds(tx, { userId: companyUser.id, from: 'AVAILABLE', to: 'ESCROW', amount: reserve, type: 'RESERVE_LOCK', productId: p.id, refType: 'Product', refId: p.id, memo: 'Demo reserve', createdBy: admin.id });
    });
    console.log(`Created OPEN product "${PRODUCT_TITLE}": min 100, max 1200 per investment, 5% in 7 days, target 100,000.`);
    console.log('Login as test_user and POST /api/products/{id}/invest. Admin: POST /api/legacy/admin/demo/advance-time {"days":7}.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
