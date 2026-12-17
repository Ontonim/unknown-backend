/**
 * SHUDHU testnet: wallet-er shob test hishab (deposit, withdraw, balance, ledger) muche notun kore shuru.
 * Wallet-e chain-e ekhon ja ache, seta-i khatar prothom line hoy, tai "Chain vs books" $0 hoy.
 *
 *   npm run wallet:clear            shudhu dekhay, kichu bodlay na
 *   npm run wallet:clear:apply      age backup file, tarpor muche
 *
 * Thake: account, identity check, withdraw address, company, product, team, wallet address, payout key, Telegram, audit log.
 */
import 'dotenv/config';
import fs from 'node:fs';

const usd = (c: bigint) => `$${(Number(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
const stop = (message: string): never => {
  throw new Error(message);
};
const FINISHED = ['completed', 'rejected', 'failed', 'expired'];

async function main() {
  const { env } = await import('../src/config/env.js');
  const { prisma } = await import('../src/lib/prisma.js');
  const { adapterFor, unitsToCents } = await import('../src/modules/chain/index.js');
  const { chainMismatch } = await import('../src/modules/chain/stamp.js');
  const { OUTSIDE, RESERVE } = await import('../src/modules/invest/ledger.js');
  const apply = process.argv.includes('--apply');

  if (env.BSC_NETWORK !== 'testnet' || env.TRON_NETWORK === 'mainnet') stop('This only works on the test networks.');
  const wrong = await chainMismatch();
  if (wrong) stop(wrong);

  const wallets = await prisma.treasuryWallet.findMany({ where: { status: { not: 'disabled' } } });
  const opening: { label: string; network: string; cents: bigint }[] = [];
  for (const w of wallets) {
    const a = adapterFor(w.network);
    const now = (await a.balances(w.address)).usdtUnits;
    if (now.toString() !== (w.usdtUnits ?? '0')) stop(`${w.label} has just moved money on chain. Wait 2 minutes, then run this again.`);
    if (now > 0n) opening.push({ label: w.label, network: w.network, cents: unitsToCents(a, now) });
  }

  // Ekta transaction: majhkhane kichu bhul hole kichui muche na
  await prisma.$transaction(
    async (tx) => {
      if (await tx.investment.count()) stop('There are investments. This script only clears deposits and withdrawals.');
      const busy = await tx.cryptoWithdrawal.count({ where: { OR: [{ state: 'sent' }, { state: 'approved', signingAt: { not: null } }] } });
      if (busy) stop('A withdrawal is being sent right now. Wait until it is Completed.');

      const old = {
        walletTransactions: await tx.walletTransaction.findMany(),
        withdrawals: await tx.cryptoWithdrawal.findMany(),
        quotes: await tx.withdrawalQuote.findMany(),
        depositRequests: await tx.tronDepositRequest.findMany(),
        unmatched: await tx.unmatchedDeposit.findMany(),
        ledger: await tx.platformLedgerEntry.findMany(),
        chainTransfers: await tx.treasuryTransfer.findMany(),
        balances: await tx.investorWallet.findMany(),
        notifications: await tx.notification.findMany({ where: { OR: [{ type: { startsWith: 'deposit_' } }, { type: { startsWith: 'withdrawal_' } }] } }),
      };
      const others = [...new Set(old.ledger.map((l) => l.type))].filter((t) => !/^(deposit|withdrawal|reserve)/.test(t));
      if (others.length) stop(`The books also have: ${others.join(', ')}. This script doesn't clear those.`);

      console.log('\nTo delete:');
      for (const [name, rows] of Object.entries(old)) console.log(`  ${name.padEnd(20)} ${rows.length}`);
      for (const w of old.withdrawals) {
        if (!FINISHED.includes(w.state)) console.log(`  (${w.reference} ${usd(w.amountCents)} is still ${w.state}: it is deleted, not sent)`);
      }
      console.log('\nThe books start again with:');
      for (const o of opening) console.log(`  ${o.label.padEnd(20)} ${usd(o.cents)}`);
      if (!apply) return;

      fs.mkdirSync('storage/backups', { recursive: true });
      const file = `storage/backups/wallet-tests-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
      fs.writeFileSync(file, JSON.stringify(old, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 1));
      console.log(`\nBackup: ${file}`);

      await tx.walletTransaction.deleteMany();
      await tx.cryptoWithdrawal.deleteMany();
      await tx.withdrawalQuote.deleteMany();
      await tx.tronDepositRequest.deleteMany();
      await tx.unmatchedDeposit.deleteMany();
      await tx.platformLedgerEntry.deleteMany();
      await tx.treasuryTransfer.deleteMany();
      await tx.investorWallet.deleteMany();
      await tx.notification.deleteMany({ where: { id: { in: old.notifications.map((n) => n.id) } } });
      for (const o of opening) {
        await tx.platformLedgerEntry.create({
          data: {
            type: 'reserve_top_up', fromAccount: OUTSIDE, toAccount: RESERVE, amountCents: o.cents,
            note: 'Opening balance after the test data was cleared', meta: { network: o.network, wallet: o.label, opening: true },
          },
        });
      }
    },
    { timeout: 60_000, maxWait: 15_000 },
  );
  console.log(apply ? '\nDone.\n' : '\nNothing was changed. To do it: npm run wallet:clear:apply\n');
}

main().then(
  () => process.exit(0),
  (err: unknown) => {
    console.error(`\nStopped, nothing was changed. ${err instanceof Error ? err.message.slice(0, 400) : 'failed'}\n`);
    process.exit(1);
  },
);
