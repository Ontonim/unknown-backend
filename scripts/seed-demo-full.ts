/**
 * Puro demo data: company, user, product (shob status), investment (cholche / shesh / refund), deposit, cash out,
 * at-risk product, audit log. Shob taka ledger diye jay (moveFunds), tai admin-er "Books balanced" thik thake.
 *
 *   npm run seed:test        # test_admin, test_moderator, test_company, test_user (age ekbar)
 *   npm run seed:demo:full   # ei script
 *
 * Demo/test database-e chalao. Duibar chalaleo duplicate hoy na (demo_rahim thakle skip).
 * Shob demo account-er password ek-i, script-er shesh-e print hoy.
 */
import 'dotenv/config';
import { randomBytes, randomInt } from 'node:crypto';
import { Prisma, PrismaClient, type PaymentMethod, type ProductStatus, type Role } from '@prisma/client';
import { hashPassword } from '../src/lib/password';
import { profitOf, takaToPoisha } from '../src/lib/money';
import { moveFunds } from '../src/modules/wallet/service';

const DAY = 86_400_000;
const tk = takaToPoisha;

async function main() {
  const prisma = new PrismaClient();
  try {
    if (await prisma.user.findUnique({ where: { username: 'demo_rahim' } })) {
      console.log('Demo data already exists (demo_rahim found). Skipped.');
      return;
    }
    const admin = await prisma.user.findUnique({ where: { username: 'test_admin' } });
    if (!admin) throw new Error('Run `npm run seed:test` first (test_admin is needed as the reviewing admin).');

    // Business clock (demo "advance time" egiye thakle seta dhorbo)
    const off = await prisma.appSetting.findUnique({ where: { key: 'clock_offset_ms' } });
    const now = new Date(Date.now() + (off ? Number(off.value) || 0 : 0));
    const ago = (days: number) => new Date(now.getTime() - days * DAY);

    const password = `Demo${randomBytes(5).toString('hex')}9`;
    const passwordHash = await hashPassword(password);
    const usedMobiles = new Set<string>();
    const mobile = () => {
      let m: string;
      do m = `+88017${randomInt(10_000_000, 99_999_999)}`;
      while (usedMobiles.has(m));
      usedMobiles.add(m);
      return m;
    };

    await prisma.$transaction(
      async (tx) => {
        const mkUser = (username: string, role: Role) =>
          tx.user.create({
            data: {
              publicId: String(randomInt(1_000_000_000, 10_000_000_000)),
              username,
              mobile: mobile(),
              passwordHash,
              role,
              status: 'ACTIVE',
              mobileVerifiedAt: ago(30),
              createdAt: ago(20),
            },
          });

        const users = {
          rahim: await mkUser('demo_rahim', 'USER'),
          karim: await mkUser('demo_karim', 'USER'),
          sumi: await mkUser('demo_sumi', 'USER'),
          nadia: await mkUser('demo_nadia', 'USER'),
          tanvir: await mkUser('demo_tanvir', 'USER'),
          mitu: await mkUser('demo_mitu', 'USER'),
        };
        const cUsers = {
          apple: await mkUser('demo_apple', 'COMPANY'),
          agro: await mkUser('demo_agro', 'COMPANY'),
          textile: await mkUser('demo_textile', 'COMPANY'),
          craft: await mkUser('demo_craft', 'COMPANY'),
          quick: await mkUser('demo_quick', 'COMPANY'),
        };

        /* ---------------------------- companies ---------------------------- */
        const mkCompany = (u: { id: string }, name: string, status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED', extra: Partial<Prisma.CompanyProfileUncheckedCreateInput> = {}) =>
          tx.companyProfile.create({
            data: {
              userId: u.id,
              name,
              address: 'Dhaka, Bangladesh',
              description: `${name}: demo company`,
              documents: ['https://example.com/trade-license.pdf'],
              status,
              reviewedById: status === 'PENDING' ? null : admin.id,
              reviewedAt: status === 'PENDING' ? null : ago(15),
              ...extra,
            },
          });
        const apple = await mkCompany(cUsers.apple, 'Apple Fresh Ltd', 'APPROVED', { registrationNo: 'REG-APPLE-001', address: 'Mirpur 10, Dhaka' });
        const agro = await mkCompany(cUsers.agro, 'GreenField Agro', 'APPROVED', { registrationNo: 'REG-AGRO-002', address: 'Bogura Sadar' });
        await mkCompany(cUsers.textile, 'Dhaka Textile Co', 'PENDING', { registrationNo: 'REG-TEX-003', address: 'Narayanganj' });
        await mkCompany(cUsers.craft, 'Craft Hub BD', 'REJECTED', { rejectReason: 'Trade license link is broken. Please upload a valid document.' });
        await mkCompany(cUsers.quick, 'QuickTrade Ltd', 'SUSPENDED', { rejectReason: 'Suspicious activity reported by investors.' });

        /* ------------------------------ helpers ----------------------------- */
        let trx = 0;
        const trxId = (p: string) => `${p}${Date.now().toString(36).toUpperCase()}${++trx}`;

        const deposit = async (user: { id: string }, amount: number, method: PaymentMethod, daysAgo: number) => {
          const d = await tx.depositRequest.create({
            data: { userId: user.id, amount: tk(amount), method, trxId: trxId('DEMO'), senderNumber: mobile(), status: 'APPROVED', reviewedById: admin.id, reviewedAt: ago(daysAgo), createdAt: ago(daysAgo + 0.1) },
          });
          await moveFunds(tx, { userId: user.id, from: 'EXTERNAL', to: 'AVAILABLE', amount: d.amount, type: 'DEPOSIT', refType: 'DepositRequest', refId: d.id, memo: `Deposit ${method} ${d.trxId}`, createdBy: admin.id });
          await tx.auditLog.create({ data: { actorId: admin.id, action: 'DEPOSIT_APPROVED', entity: 'DepositRequest', entityId: d.id, meta: { amountPoisha: d.amount.toString() }, createdAt: ago(daysAgo) } });
        };

        const mkProduct = async (
          company: { id: string; userId: string },
          p: { title: string; description: string; min: number; max: number; target: number; pct: number; days: number; status: ProductStatus; reserve?: boolean; rejectReason?: string; createdDaysAgo?: number; endsInDays?: number },
        ) => {
          const profitBp = Math.round(p.pct * 100);
          const reserve = profitOf(tk(p.target), p.pct);
          const lock = p.reserve ?? !['DRAFT', 'REJECTED'].includes(p.status);
          const prod = await tx.product.create({
            data: {
              companyId: company.id,
              title: p.title,
              description: p.description,
              images: [],
              minInvest: tk(p.min),
              maxInvest: tk(p.max),
              targetAmount: tk(p.target),
              profitBp,
              durationDays: p.days,
              status: p.status === 'FUNDED' || p.status === 'SETTLED' || p.status === 'CLOSED' || p.status === 'CANCELLED' ? 'OPEN' : p.status,
              rejectReason: p.rejectReason,
              reviewedById: ['DRAFT', 'PENDING_REVIEW'].includes(p.status) ? null : admin.id,
              reviewedAt: ['DRAFT', 'PENDING_REVIEW'].includes(p.status) ? null : ago(p.createdDaysAgo ?? 10),
              openedAt: ['DRAFT', 'PENDING_REVIEW', 'REJECTED'].includes(p.status) ? null : ago(p.createdDaysAgo ?? 10),
              fundingEndsAt: p.endsInDays ? new Date(now.getTime() + p.endsInDays * DAY) : null,
              reserveAmount: lock ? reserve : 0n,
              createdAt: ago((p.createdDaysAgo ?? 10) + 1),
            },
          });
          if (lock) {
            await moveFunds(tx, { userId: company.userId, from: 'AVAILABLE', to: 'ESCROW', amount: reserve, type: 'RESERVE_LOCK', productId: prod.id, refType: 'Product', refId: prod.id, memo: 'Reserve locked for product review', createdBy: company.userId });
          }
          if (!['DRAFT', 'PENDING_REVIEW', 'REJECTED'].includes(p.status)) {
            await tx.auditLog.create({ data: { actorId: admin.id, action: 'PRODUCT_APPROVED', entity: 'Product', entityId: prod.id, createdAt: ago(p.createdDaysAgo ?? 10) } });
          }
          return prod;
        };

        /** daysAgo >= product.durationDays hole matured: sathe sathe PAID (auto payout-er moto) */
        const invest = async (user: { id: string }, prod: { id: string; title: string; profitBp: number; durationDays: number }, amount: number, daysAgo: number) => {
          const principal = tk(amount);
          const profit = profitOf(principal, prod.profitBp / 100);
          const startedAt = ago(daysAgo);
          const maturesAt = new Date(startedAt.getTime() + prod.durationDays * DAY);
          await tx.product.update({ where: { id: prod.id }, data: { raisedAmount: { increment: principal } } });
          const inv = await tx.investment.create({
            data: { userId: user.id, productId: prod.id, amount: principal, profitAmount: profit, payableAmount: principal + profit, profitBp: prod.profitBp, durationDays: prod.durationDays, startedAt, maturesAt, createdAt: startedAt },
          });
          await moveFunds(tx, { userId: user.id, from: 'AVAILABLE', to: 'ESCROW', amount: principal, type: 'INVEST', productId: prod.id, refType: 'Investment', refId: inv.id, memo: `Invest in ${prod.title}`, createdBy: user.id });
          if (maturesAt <= now) {
            await tx.investment.update({ where: { id: inv.id }, data: { status: 'PAID', paidAt: maturesAt } });
            await moveFunds(tx, { userId: user.id, from: 'ESCROW', to: 'AVAILABLE', amount: principal + profit, type: 'INVEST_PAYOUT', productId: prod.id, refType: 'Investment', refId: inv.id, memo: 'Investment matured: principal + profit', createdBy: 'system' });
          }
          return inv;
        };

        const release = async (prod: { id: string }, company: { userId: string }, amount: number) => {
          await tx.product.update({ where: { id: prod.id }, data: { releasedAmount: { increment: tk(amount) } } });
          await moveFunds(tx, { userId: company.userId, from: 'ESCROW', to: 'AVAILABLE', amount: tk(amount), type: 'FUND_RELEASE', productId: prod.id, refType: 'Product', refId: prod.id, memo: 'Funds released to company', createdBy: admin.id });
          await tx.auditLog.create({ data: { actorId: admin.id, action: 'FUNDS_RELEASED', entity: 'Product', entityId: prod.id, meta: { amountPoisha: tk(amount).toString() }, createdAt: now } });
        };
        const fundRepayment = (prod: { id: string }, company: { userId: string }, amount: number) =>
          moveFunds(tx, { userId: company.userId, from: 'AVAILABLE', to: 'ESCROW', amount: tk(amount), type: 'REPAYMENT_FUND', productId: prod.id, refType: 'Product', refId: prod.id, memo: 'Repayment funded', createdBy: company.userId });

        /* ------------------------------ wallets ----------------------------- */
        await deposit(users.rahim, 40_000, 'BKASH', 18);
        await deposit(users.rahim, 20_000, 'NAGAD', 9);
        await deposit(users.karim, 45_000, 'BANK', 17);
        await deposit(users.sumi, 30_000, 'BKASH', 16);
        await deposit(users.nadia, 25_000, 'ROCKET', 14);
        await deposit(users.tanvir, 70_000, 'BANK', 15);
        await deposit(users.tanvir, 50_000, 'BKASH', 6);
        await deposit(users.mitu, 15_000, 'NAGAD', 8);
        await deposit(cUsers.apple, 250_000, 'BANK', 19);
        await deposit(cUsers.apple, 150_000, 'BANK', 12);
        await deposit(cUsers.agro, 300_000, 'BANK', 19);

        /* ------------------------------ products ---------------------------- */
        // 1) Red Apple: OPEN, kichu cholche, ekta shesh, company repayment fund kora (healthy)
        const redApple = await mkProduct(apple, { title: 'Red Apple', description: 'Fresh red apples from our own orchard in Rangpur. Invest and get 5% profit after 7 days.', min: 500, max: 20_000, target: 100_000, pct: 5, days: 7, status: 'OPEN', createdDaysAgo: 12 });
        await invest(users.sumi, redApple, 8_000, 7.5); // PAID
        await invest(users.nadia, redApple, 3_000, 6); // Day 6/7
        await invest(users.rahim, redApple, 10_000, 4);
        await invest(users.karim, redApple, 5_000, 2);
        await invest(users.tanvir, redApple, 20_000, 1);
        await release(redApple, apple, 30_000);
        await fundRepayment(redApple, apple, 30_000);

        // 2) Organic Rice: OPEN, investment onek rokom, kono release nai
        const rice = await mkProduct(agro, { title: 'Organic Rice', description: 'Chemical free rice from Bogura farms. 8% profit in 15 days, harvest-backed.', min: 1_000, max: 30_000, target: 200_000, pct: 8, days: 15, status: 'OPEN', createdDaysAgo: 11 });
        await invest(users.karim, rice, 10_000, 10);
        await invest(users.rahim, rice, 15_000, 5);
        await invest(users.tanvir, rice, 30_000, 3);
        await invest(users.mitu, rice, 5_000, 1);

        // 3) Mango Season: FUNDED (target pura)
        const mango = await mkProduct(apple, { title: 'Mango Season', description: 'Himsagar mango export batch. Fully funded, running now.', min: 1_000, max: 20_000, target: 40_000, pct: 6, days: 10, status: 'FUNDED', createdDaysAgo: 9 });
        await invest(users.tanvir, mango, 20_000, 4);
        await invest(users.rahim, mango, 20_000, 4);
        await release(mango, apple, 40_000);
        await fundRepayment(mango, apple, 40_000);
        await tx.product.update({ where: { id: mango.id }, data: { status: 'FUNDED', closedAt: ago(4) } });

        // 4) Poultry Farm: AT RISK (release hoyeche, escrow kom, ekhuni maturity)
        const poultry = await mkProduct(agro, { title: 'Poultry Farm', description: 'Broiler farm expansion. Demo of a product whose repayment funds are not added yet.', min: 1_000, max: 25_000, target: 80_000, pct: 7, days: 7, status: 'OPEN', createdDaysAgo: 8 });
        await invest(users.tanvir, poultry, 25_000, 6.5);
        await invest(users.nadia, poultry, 10_000, 6.4);
        await release(poultry, agro, 35_000);
        await tx.product.update({ where: { id: poultry.id }, data: { atRisk: true } });

        // 5) Jute Bags: admin review queue
        await mkProduct(agro, { title: 'Jute Bags', description: 'Eco-friendly jute bag production line. Waiting for admin review.', min: 1_000, max: 40_000, target: 150_000, pct: 10, days: 20, status: 'PENDING_REVIEW', createdDaysAgo: 1 });

        // 6) Tea Estate: SETTLED
        const tea = await mkProduct(agro, { title: 'Tea Estate', description: 'Sylhet tea harvest. Completed, everyone has been paid.', min: 1_000, max: 20_000, target: 50_000, pct: 4, days: 5, status: 'SETTLED', createdDaysAgo: 15 });
        await invest(users.sumi, tea, 10_000, 9);
        await invest(users.karim, tea, 10_000, 8);
        const teaLeft = (await tx.product.findUniqueOrThrow({ where: { id: tea.id } })).escrow;
        if (teaLeft > 0n) {
          await moveFunds(tx, { userId: cUsers.agro.id, from: 'ESCROW', to: 'AVAILABLE', amount: teaLeft, type: 'ESCROW_RETURN', productId: tea.id, refType: 'Product', refId: tea.id, memo: 'Settled: remaining escrow returned', createdBy: 'system' });
        }
        await tx.product.update({ where: { id: tea.id }, data: { status: 'SETTLED', closedAt: ago(5) } });

        // 7) Spice Export: CLOSED (notun invest bondho)
        const spice = await mkProduct(apple, { title: 'Spice Export', description: 'Chittagong spice export lot. Funding is closed, investments are running.', min: 1_000, max: 20_000, target: 60_000, pct: 5, days: 12, status: 'CLOSED', createdDaysAgo: 6 });
        await invest(users.mitu, spice, 5_000, 3);
        await tx.product.update({ where: { id: spice.id }, data: { status: 'CLOSED', closedAt: ago(1) } });

        // 8) Dairy Plus: CANCELLED, principal refund
        const dairy = await mkProduct(agro, { title: 'Dairy Plus', description: 'Dairy farm. Cancelled by admin, investors were refunded.', min: 1_000, max: 20_000, target: 60_000, pct: 6, days: 10, status: 'CANCELLED', createdDaysAgo: 7 });
        for (const [u, amt] of [[users.rahim, 5_000], [users.karim, 3_000]] as const) {
          const inv = await invest(u, dairy, amt, 3);
          await tx.investment.update({ where: { id: inv.id }, data: { status: 'REFUNDED', paidAt: ago(2) } });
          await moveFunds(tx, { userId: u.id, from: 'ESCROW', to: 'AVAILABLE', amount: tk(amt), type: 'INVEST_REFUND', productId: dairy.id, refType: 'Investment', refId: inv.id, memo: 'Product cancelled: principal refunded', createdBy: admin.id });
        }
        const dairyLeft = (await tx.product.findUniqueOrThrow({ where: { id: dairy.id } })).escrow;
        if (dairyLeft > 0n) {
          await moveFunds(tx, { userId: cUsers.agro.id, from: 'ESCROW', to: 'AVAILABLE', amount: dairyLeft, type: 'ESCROW_RETURN', productId: dairy.id, refType: 'Product', refId: dairy.id, memo: 'Product cancelled: remaining escrow returned', createdBy: admin.id });
        }
        await tx.product.update({ where: { id: dairy.id }, data: { status: 'CANCELLED', closedAt: ago(2), atRisk: false } });
        await tx.auditLog.create({ data: { actorId: admin.id, action: 'PRODUCT_CANCELLED', entity: 'Product', entityId: dairy.id, meta: { reason: 'Company could not show farm documents', refunded: 2 }, createdAt: ago(2) } });

        // 9) Fish Farm: REJECTED, 10) Organic Honey: DRAFT
        const fish = await mkProduct(apple, { title: 'Fish Farm', description: 'Pangas fish farm.', min: 1_000, max: 20_000, target: 90_000, pct: 15, days: 30, status: 'REJECTED', rejectReason: 'Profit rate looks unrealistic and photos are missing.', createdDaysAgo: 5 });
        await tx.auditLog.create({ data: { actorId: admin.id, action: 'PRODUCT_REJECTED', entity: 'Product', entityId: fish.id, meta: { reason: 'Profit rate looks unrealistic and photos are missing.' }, createdAt: ago(4) } });
        await mkProduct(agro, { title: 'Organic Honey', description: 'Sundarban honey. Still a draft.', min: 500, max: 10_000, target: 30_000, pct: 6, days: 14, status: 'DRAFT', createdDaysAgo: 0.5 });

        /* --------------------- pending / rejected deposits -------------------- */
        const pend = (u: { id: string }, amount: number, method: PaymentMethod, hoursAgo: number) =>
          tx.depositRequest.create({ data: { userId: u.id, amount: tk(amount), method, trxId: trxId('PEND'), senderNumber: mobile(), status: 'PENDING', createdAt: new Date(now.getTime() - hoursAgo * 3_600_000) } });
        await pend(users.sumi, 5_000, 'BKASH', 3);
        await pend(users.tanvir, 12_000, 'NAGAD', 6);
        await pend(users.mitu, 2_500, 'ROCKET', 1);
        await pend(cUsers.apple, 50_000, 'BANK', 20);
        await tx.depositRequest.create({
          data: { userId: users.nadia.id, amount: tk(1_000), method: 'BKASH', trxId: trxId('REJ'), status: 'REJECTED', rejectReason: 'Transaction ID not found', reviewedById: admin.id, reviewedAt: ago(3), createdAt: ago(3.1) },
        });

        /* ------------------------------ cash outs ----------------------------- */
        const cashOut = async (u: { id: string }, amount: number, method: PaymentMethod, account: string, outcome: 'PENDING' | 'PAID' | 'REJECTED' | 'CANCELLED') => {
          const w = await tx.withdrawRequest.create({ data: { userId: u.id, amount: tk(amount), method, accountNumber: account, status: 'PENDING', createdAt: ago(outcome === 'PENDING' ? 0.2 : 4) } });
          await moveFunds(tx, { userId: u.id, from: 'AVAILABLE', to: 'LOCKED', amount: w.amount, type: 'WITHDRAW_LOCK', refType: 'WithdrawRequest', refId: w.id, memo: `Cash out request ${method}`, createdBy: u.id });
          if (outcome === 'PAID') {
            const payoutTrxId = trxId('PAYOUT');
            await tx.withdrawRequest.update({ where: { id: w.id }, data: { status: 'PAID', payoutTrxId, reviewedById: admin.id, reviewedAt: ago(3) } });
            await moveFunds(tx, { userId: u.id, from: 'LOCKED', to: 'EXTERNAL', amount: w.amount, type: 'WITHDRAW_PAID', refType: 'WithdrawRequest', refId: w.id, memo: `Cash out paid ${method} ${payoutTrxId}`, createdBy: admin.id });
            await tx.auditLog.create({ data: { actorId: admin.id, action: 'WITHDRAW_PAID', entity: 'WithdrawRequest', entityId: w.id, meta: { trxId: payoutTrxId }, createdAt: ago(3) } });
          } else if (outcome === 'REJECTED' || outcome === 'CANCELLED') {
            await tx.withdrawRequest.update({
              where: { id: w.id },
              data: outcome === 'REJECTED' ? { status: 'REJECTED', rejectReason: 'Wrong account number', reviewedById: admin.id, reviewedAt: ago(3) } : { status: 'CANCELLED' },
            });
            await moveFunds(tx, { userId: u.id, from: 'LOCKED', to: 'AVAILABLE', amount: w.amount, type: 'WITHDRAW_RELEASE', refType: 'WithdrawRequest', refId: w.id, memo: outcome === 'REJECTED' ? 'Cash out rejected' : 'Cash out cancelled', createdBy: outcome === 'REJECTED' ? admin.id : u.id });
            if (outcome === 'REJECTED') await tx.auditLog.create({ data: { actorId: admin.id, action: 'WITHDRAW_REJECTED', entity: 'WithdrawRequest', entityId: w.id, meta: { reason: 'Wrong account number' }, createdAt: ago(3) } });
          }
        };
        await cashOut(users.sumi, 3_000, 'BKASH', '01711112222', 'PAID');
        await cashOut(users.nadia, 1_500, 'NAGAD', '01811113333', 'REJECTED');
        await cashOut(users.karim, 1_000, 'ROCKET', '01911114444', 'CANCELLED');
        await cashOut(users.tanvir, 10_000, 'NAGAD', '01711115555', 'PENDING');
        await cashOut(users.rahim, 2_000, 'BANK', '1234567890123', 'PENDING');
        await cashOut(cUsers.agro, 25_000, 'BANK', '9876543210123', 'PENDING');

        await tx.auditLog.create({ data: { actorId: admin.id, action: 'COMPANY_APPROVED', entity: 'CompanyProfile', entityId: apple.id, createdAt: ago(18) } });
        await tx.auditLog.create({ data: { actorId: admin.id, action: 'COMPANY_APPROVED', entity: 'CompanyProfile', entityId: agro.id, createdAt: ago(18) } });
      },
      { timeout: 300_000, maxWait: 30_000 },
    );

    // Hisab thik ache kina
    const [ledger, wallets, escrow] = await Promise.all([
      prisma.ledgerEntry.groupBy({ by: ['type'], _sum: { amount: true } }),
      prisma.wallet.aggregate({ _sum: { available: true, locked: true } }),
      prisma.product.aggregate({ _sum: { escrow: true } }),
    ]);
    const sum = (t: string) => ledger.find((l) => l.type === t)?._sum.amount ?? 0n;
    const balanced = sum('DEPOSIT') - sum('WITHDRAW_PAID') === (wallets._sum.available ?? 0n) + (wallets._sum.locked ?? 0n) + (escrow._sum.escrow ?? 0n);

    console.log('\nDemo data created. Books balanced:', balanced);
    console.log('\nLogin (same password for every demo account):', password);
    console.table([
      { role: 'ADMIN', username: 'test_admin', note: 'from seed:test' },
      { role: 'USER', username: 'demo_rahim / demo_karim / demo_sumi / demo_nadia / demo_tanvir / demo_mitu', note: 'wallets + investments' },
      { role: 'COMPANY', username: 'demo_apple, demo_agro', note: 'approved, products' },
      { role: 'COMPANY', username: 'demo_textile (pending), demo_craft (rejected), demo_quick (suspended)', note: 'application states' },
    ]);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

