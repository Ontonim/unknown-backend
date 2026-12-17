/**
 * Testing ba live-er age dekha: node, USDT contract, payout wallet thik ache kina. SHUDHU pore: kichu pathay na, DB-te lekhe na,
 * key dekhay na.
 *
 *   npm run chain:check
 */
import 'dotenv/config';

let bad = 0;
const ok = (m: string) => console.log(`  ok    ${m}`);
const fail = (m: string) => {
  bad++;
  console.log(`  FIX   ${m}`);
};
async function step(name: string, run: () => Promise<string>) {
  try {
    ok(`${name}: ${await run()}`);
  } catch (err) {
    fail(`${name}: ${err instanceof Error ? err.message : 'failed'}`);
  }
}

async function main() {
  const { env, cryptoNetworkWarnings } = await import('../src/config/env.js');
  const { adapterFor } = await import('../src/modules/chain/index.js');
  const { unitsToCoin } = await import('../src/modules/chain/types.js');
  const { bscRpc, bscUsdt, BSC } = await import('../src/modules/chain/bsc.js');
  const { payoutKeyInfo } = await import('../src/modules/chain/keys.js');
  const { STAMP_KEY, serverChain } = await import('../src/modules/chain/stamp.js');
  const { prisma } = await import('../src/lib/prisma.js');

  console.log(`\nNetworks: Tron ${env.TRON_NETWORK}, BSC ${env.BSC_NETWORK}${env.TRON_NETWORK === 'mainnet' || env.BSC_NETWORK === 'mainnet' ? '   *** REAL MONEY ***' : '   (test, no real money)'}`);
  cryptoNetworkWarnings.forEach(fail);
  if (env.CRYPTO_PROVIDER !== 'chain') fail(`CRYPTO_PROVIDER is ${env.CRYPTO_PROVIDER}, not chain`);
  await step('Database', async () => {
    const row = await prisma.appSetting.findUnique({ where: { key: STAMP_KEY } });
    if (row && row.value !== serverChain()) throw new Error(`it belongs to ${row.value}, this server is on ${serverChain()}`);
    return row ? `belongs to ${row.value}` : `not marked yet, becomes ${serverChain()} when the API starts`;
  });

  console.log('\nBEP-20 (BSC)');
  await step('Node', async () => {
    const id = Number(await bscRpc<string>('eth_chainId', []));
    if (id !== BSC[env.BSC_NETWORK].chainId) throw new Error(`BSC_RPC_URL is chain ${id}, needs ${BSC[env.BSC_NETWORK].chainId}`);
    return `chain ${id}, block ${Number(await bscRpc<string>('eth_blockNumber', []))}`;
  });
  await step('USDT contract', async () => {
    const decimals = await bscRpc<string>('eth_call', [{ to: bscUsdt(), data: '0x313ce567' }, 'latest']);
    if (decimals === '0x' || BigInt(decimals) !== 18n) throw new Error(`${bscUsdt()} is not a token with 18 decimals`);
    return `${bscUsdt()}, 18 decimals`;
  });

  for (const network of ['BEP20', 'TRC20'] as const) {
    const a = adapterFor(network);
    if (network === 'TRC20') console.log('\nTRC-20 (Tron)');
    const key = await payoutKeyInfo(network, a.addressOf).catch(() => null);
    const probe = key?.address ?? (network === 'BEP20' ? bscUsdt() : a.usdtContract());
    await step('Reading transfers', async () => {
      await a.transfers(probe, 'out', network === 'BEP20' ? BigInt(await bscRpc<string>('eth_blockNumber', [])) - 100n : null, new Date(Date.now() - 600_000));
      return 'works, so withdrawals can become Completed';
    });
    if (!key) {
      fail('Payout key: not added yet (dashboard, Wallet page)');
      continue;
    }
    ok(`Payout wallet: ${key.address} (key from the ${key.source === 'dashboard' ? 'dashboard' : "server's .env"})`);
    await step('Balance', async () => {
      const b = await a.balances(key.address);
      const text = `${unitsToCoin(b.usdtUnits, network === 'BEP20' ? 18 : 6)} USDT, ${unitsToCoin(b.gasUnits, network === 'BEP20' ? 18 : 6)} ${a.gasSymbol}`;
      if (b.gasUnits < a.lowGasUnits) throw new Error(`${text}. Too little ${a.gasSymbol} for fees`);
      return text;
    });
  }

  console.log(`\nTelegram: ${env.TELEGRAM_BOT_TOKEN ? 'token is set' : 'TELEGRAM_BOT_TOKEN is not set'}`);
  console.log(bad ? `\n${bad} thing${bad === 1 ? '' : 's'} to fix.\n` : '\nAll good.\n');
  await prisma.$disconnect();
  process.exit(bad ? 1 : 0);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : 'failed');
  process.exit(1);
});
