/**
 * SHUDHU BSC testnet: nijeder "Test USDT" baniye shob test account-e ek bare bhag kore dey, ar je-der USDT pathate hobe
 * tader fee-r jonno ektu tBNB. Dashboard-e save kora payout key diye chole, key screen-e ashe na.
 *
 *   1. scripts/test-accounts.local.json: [{ "name": "Arif", "role": "investor", "address": "0x..", "usdt": 20000 }]
 *      role: payout (ekta, dashboard-er payout wallet) | deposit | investor
 *   2. npm run test:usdt              shudhu dekhay, kichu pathay na
 *   3. API bondho kore: npm run test:usdt:send
 *
 * Notun coin mane ager Test USDT ar gona hoy na. .env-er BSC_USDT_CONTRACT nijei bodlay.
 */
import 'dotenv/config';
import fs from 'node:fs';
import { getContractAddress, parseEther, parseUnits, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { z } from 'zod';
import { testUsdtCode } from './test-usdt-contract';

const FILE = 'scripts/test-accounts.local.json';
/** Protita investor-er fee: koyek-sho transfer cholbe */
const GAS_EACH = parseEther('0.003');
const stop = (message: string): never => {
  console.error(`\n${message}\n`);
  process.exit(1);
};

const accounts = z.array(
  z.object({
    name: z.string().min(1),
    role: z.enum(['payout', 'deposit', 'investor']),
    address: z.string().regex(/^0x[0-9a-fA-F]{40}$/, 'an address is 0x and 40 letters and numbers'),
    usdt: z.number().int().min(0).max(1_000_000),
  }),
);

async function main() {
  const { env } = await import('../src/config/env.js');
  const { bscAdapter, bscRpc } = await import('../src/modules/chain/bsc.js');
  const { hasPayoutKey, withPayoutKey } = await import('../src/modules/chain/keys.js');
  const { prisma } = await import('../src/lib/prisma.js');
  const send = process.argv.includes('--send');

  if (env.BSC_NETWORK !== 'testnet') stop('This only works on BSC testnet.');
  if (Number(await bscRpc<string>('eth_chainId', [])) !== 97) stop('BSC_RPC_URL is not a BSC testnet node.');
  if (!fs.existsSync(FILE)) stop(`${FILE} is missing.`);
  const read = accounts.safeParse(JSON.parse(fs.readFileSync(FILE, 'utf8')));
  if (!read.success) return stop(`${FILE}: ${read.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
  const list = read.data;
  const payouts = list.filter((a) => a.role === 'payout');
  if (payouts.length !== 1) stop(`${FILE} needs exactly one "payout" account.`);
  if (!(await hasPayoutKey('BEP20'))) stop('No BEP-20 payout key yet. Add it on the dashboard Wallet page first.');
  if (send && (await fetch(`http://localhost:${env.PORT}/health`).then(() => true, () => false))) {
    stop(`The API is still running on port ${env.PORT}. Stop it (Ctrl+C in its terminal), then run this again.`);
  }

  const holders = list.filter((a) => a.usdt > 0).map((a) => ({ address: a.address, units: parseUnits(String(a.usdt), 18) }));
  const { deploy, runtime } = testUsdtCode(holders);

  await withPayoutKey('BEP20', async (key) => {
    const account = privateKeyToAccount(key);
    if (!bscAdapter.sameAddress(account.address, payouts[0]!.address)) {
      stop(`The payout key on the dashboard is for ${account.address}, but the file says ${payouts[0]!.address}.`);
    }
    const balance = async (address: string) => BigInt(await bscRpc<string>('eth_getBalance', [address, 'latest']));
    const investors = list.filter((a) => a.role === 'investor');
    const needGas: typeof list = [];
    for (const a of investors) if ((await balance(a.address)) < GAS_EACH / 2n) needGas.push(a);

    console.log('\nTest USDT, not real money:');
    for (const a of list) console.log(`  ${a.name.padEnd(24)} ${a.address}  ${String(a.usdt).padStart(7)} tUSDT${needGas.includes(a) ? '  + 0.003 tBNB' : ''}`);

    const [accepted, gasPriceHex, gasHex, nonceHex, have] = await Promise.all([
      bscRpc<string>('eth_call', [{ from: account.address, data: deploy }, 'latest']),
      bscRpc<string>('eth_gasPrice', []),
      bscRpc<string>('eth_estimateGas', [{ from: account.address, data: deploy }]),
      bscRpc<string>('eth_getTransactionCount', [account.address, 'pending']),
      balance(account.address),
    ]);
    if (accepted !== runtime) stop('The node did not accept the contract. Nothing was sent.');
    const gasPrice = BigInt(gasPriceHex);
    const limit = (BigInt(gasHex) * 12n) / 10n;
    const cost = limit * gasPrice + BigInt(needGas.length) * (GAS_EACH + 21_000n * gasPrice) + bscAdapter.lowGasUnits;
    if (have < cost) stop(`The payout wallet has too little tBNB: it needs about ${Number(cost) / 1e18}, and has ${Number(have) / 1e18}. Get some from a faucet first.`);
    if (!send) {
      console.log(`\nNothing was sent. To do it, stop the API, then: npm run test:usdt:send\n`);
      return;
    }

    let nonce = Number(nonceHex);
    const contract = getContractAddress({ from: account.address, nonce: BigInt(nonce) });
    const push = async (tx: { to?: Hex; value: bigint; gas: bigint; data?: Hex }) =>
      bscRpc<Hex>('eth_sendRawTransaction', [await account.signTransaction({ type: 'legacy', chainId: 97, nonce: nonce++, gasPrice, ...tx })]);
    const wait = async (txHash: Hex) => {
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 3_000));
        const receipt = await bscRpc<{ status: string; blockNumber: string } | null>('eth_getTransactionReceipt', [txHash]).catch(() => null);
        if (receipt) return receipt;
      }
      return stop(`It is taking long, so .env was not changed. Look here: ${bscAdapter.explorerUrl(txHash)}`);
    };

    const made = await push({ value: 0n, gas: limit, data: deploy });
    console.log(`\nSent: ${bscAdapter.explorerUrl(made)}\nWaiting for the blockchain...`);
    const receipt = await wait(made);
    if (receipt.status !== '0x1') stop('The blockchain refused it. Nothing was made.');

    const line = `BSC_USDT_CONTRACT=${contract}`;
    const old = fs.readFileSync('.env', 'utf8');
    fs.writeFileSync('.env', /^BSC_USDT_CONTRACT=.*$/m.test(old) ? old.replace(/^BSC_USDT_CONTRACT=.*$/m, line) : `${old.replace(/\n?$/, '\n')}${line}\n`);
    // Watcher jeno notun coin-er prothom transfer (payout wallet-er top-up) miss na kore
    await prisma.treasuryWallet.updateMany({ where: { network: 'BEP20', scanInFromMs: { gt: BigInt(receipt.blockNumber) } }, data: { scanInFromMs: BigInt(receipt.blockNumber) } });

    for (const a of needGas) {
      const r = await wait(await push({ to: a.address as Hex, value: GAS_EACH, gas: 21_000n }));
      console.log(`  ${a.name}: ${r.status === '0x1' ? 'got 0.003 tBNB' : 'tBNB was NOT sent'}`);
    }
    console.log(`\nDone. .env now has:\n${line}\n\nStart the API again. In MetaMask, import this token in every account (BSC Testnet, symbol tUSDT, decimals 18).\n`);
  });
  await prisma.$disconnect();
}

main().then(() => process.exit(0), (err: unknown) => stop(err instanceof Error ? err.message.slice(0, 300) : 'failed'));
