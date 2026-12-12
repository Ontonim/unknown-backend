/**
 * Payout wallet-er private key encrypt kore .env-er line dey. Key kothao save hoy na, log-e jay na, screen-e dekhay na.
 *
 * Usage (backend folder-e, nijer terminal-e):
 *   npx tsx scripts/set-payout-key.ts --network=TRC20
 *   npx tsx scripts/set-payout-key.ts --network=BEP20
 *
 * Key chaile paste korun (lekha dekhabe na). Tarpor je line gula ashe, server-er .env-e boshan.
 * WALLET_MASTER_KEY na thakle notun ekta banay: eta key-er moto-i gopon, alada jaygay (password manager) rakhun.
 * Master key ar encrypted key ek-i jaygay leak hole key khola jay: production-e master key server-er secret store-e rakhun.
 */
import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { encryptPayoutKey } from '../src/modules/chain/keys';
import { adapterFor } from '../src/modules/chain';
import { isChainNetwork } from '../src/modules/chain/types';

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

/** Lekha na dekhiye ek line pora */
function askHidden(question: string): Promise<string> {
  process.stdout.write(question);
  const muted = new Writable({ write: (_chunk, _enc, done) => done() });
  const rl = createInterface({ input: process.stdin, output: muted, terminal: true });
  return new Promise((resolve) => {
    rl.question('', (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

async function main() {
  const network = (arg('network') ?? '').toUpperCase();
  if (!isChainNetwork(network)) {
    console.error('Usage: npx tsx scripts/set-payout-key.ts --network=TRC20|BEP20');
    process.exit(1);
  }
  let master = process.env.WALLET_MASTER_KEY;
  const newMaster = !master;
  if (!master) master = randomBytes(32).toString('hex');
  if (!/^[0-9a-fA-F]{64}$/.test(master)) {
    console.error('WALLET_MASTER_KEY in .env must be 64 hex characters.');
    process.exit(1);
  }

  let key = await askHidden(`Paste the ${network} payout wallet private key (hidden): `);
  if (/^[0-9a-fA-F]{64}$/.test(key)) key = `0x${key}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) {
    console.error('That is not a private key (64 hex characters, with or without 0x).');
    process.exit(1);
  }
  const address = adapterFor(network).addressOf(key.toLowerCase() as `0x${string}`);
  const enc = encryptPayoutKey(network, key, master);
  key = '';

  console.log(`\nPayout address: ${address}`);
  console.log('Add this address on the dashboard Wallet page as a hot wallet, then send it USDT and gas.\n');
  console.log('Put these lines in the server .env:\n');
  if (newMaster) console.log(`WALLET_MASTER_KEY=${master}`);
  console.log(`${network === 'TRC20' ? 'TRON' : 'BSC'}_PAYOUT_KEY_ENC=${enc}`);
  if (newMaster) console.log('\nWALLET_MASTER_KEY is new: keep a copy somewhere safe and separate. Without it the payout key cannot be opened.');
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : 'failed');
  process.exit(1);
});
