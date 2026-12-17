/**
 * Ek switch: CRYPTO_NETWORK=testnet|mainnet. Dile Tron ar BSC dutoi ekhan theke thik hoy; TRON_NETWORK / BSC_NETWORK
 * ulta kichu bolle, ba onno network-er USDT contract deya thakle server chalu hoy na (env.ts).
 * Na dile ager moto alada alada: gormil hole shudhu shotorko (cholonto server jeno hothat bondho na hoy).
 * DB ba env import kore na: test kora jay.
 */
export const USDT = {
  TRC20: { testnet: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf', mainnet: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t' },
  // testnet: BNB faucet-er test USDT (18 decimal)
  BEP20: { testnet: '0x337610d27c682E347C9cD60BD4b3b107C9d34dDd', mainnet: '0x55d398326f99059fF775485246999027B3197955' },
} as const;

type Kind = 'testnet' | 'mainnet';
export type CryptoNetworkInput = {
  network?: Kind;
  /** .env-e asole ja lekha (default na): undefined = lekha nai */
  tron?: 'nile' | 'mainnet';
  bsc?: Kind;
  tronContract?: string;
  bscContract?: string;
};
export type CryptoNetwork = { tron: 'nile' | 'mainnet'; bsc: Kind; errors: string[]; warnings: string[] };

export function resolveCryptoNetwork(i: CryptoNetworkInput): CryptoNetwork {
  const tron = i.network ? (i.network === 'mainnet' ? 'mainnet' : 'nile') : (i.tron ?? 'nile');
  const bsc = i.network ?? i.bsc ?? 'testnet';
  const problems: string[] = [];
  if (i.network && i.tron && i.tron !== tron) problems.push(`TRON_NETWORK=${i.tron} does not go with CRYPTO_NETWORK=${i.network}. Remove TRON_NETWORK.`);
  if (i.network && i.bsc && i.bsc !== bsc) problems.push(`BSC_NETWORK=${i.bsc} does not go with CRYPTO_NETWORK=${i.network}. Remove BSC_NETWORK.`);
  if (!i.network && (tron === 'mainnet') !== (bsc === 'mainnet')) problems.push(`Tron is on ${tron} but BSC is on ${bsc}. Set CRYPTO_NETWORK to use one for both.`);

  const otherTron = USDT.TRC20[tron === 'mainnet' ? 'testnet' : 'mainnet'];
  if (i.tronContract === otherTron) problems.push(`TRON_USDT_CONTRACT is the USDT of the other Tron network, not ${tron}.`);
  const otherBsc = USDT.BEP20[bsc === 'mainnet' ? 'testnet' : 'mainnet'];
  if (i.bscContract?.toLowerCase() === otherBsc.toLowerCase()) problems.push(`BSC_USDT_CONTRACT is the USDT of the other BSC network, not ${bsc}.`);
  // Mainnet-e nijer banano contract = nokol USDT-te asol balance
  if (bsc === 'mainnet' && i.bscContract && i.bscContract.toLowerCase() !== USDT.BEP20.mainnet.toLowerCase() && i.bscContract.toLowerCase() !== otherBsc.toLowerCase()) {
    problems.push('BSC_USDT_CONTRACT is not the real USDT on BSC mainnet. Remove it.');
  }
  if (tron === 'mainnet' && i.tronContract && i.tronContract !== USDT.TRC20.mainnet && i.tronContract !== otherTron) {
    problems.push('TRON_USDT_CONTRACT is not the real USDT on Tron mainnet. Remove it.');
  }
  return { tron, bsc, errors: i.network ? problems : [], warnings: i.network ? [] : problems };
}
