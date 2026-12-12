/** Network -> adapter. Notun chain = notun adapter, baki code bodlay na */
import { env } from '../../config/env';
import { tronAdapter } from '../tron/client';
import { bscAdapter } from './bsc';
import { isChainNetwork, type ChainAdapter, type ChainNetwork } from './types';

const ADAPTERS: Record<ChainNetwork, ChainAdapter> = { TRC20: tronAdapter, BEP20: bscAdapter };

export const adapterFor = (network: string): ChainAdapter => {
  if (!isChainNetwork(network)) throw new Error(`no chain adapter for ${network}`);
  return ADAPTERS[network];
};

/** Amader nijer wallet chalu (CRYPTO_PROVIDER=chain, purono naam tron) */
export const chainOn = () => env.CRYPTO_PROVIDER === 'chain' || env.CRYPTO_PROVIDER === 'tron';

/** Kacha unit -> cent (niche round) ar hubohu cent (na hole null) */
export const unitsToCents = (a: ChainAdapter, units: bigint) => units / a.unitsPerCent;
export const unitsToExactCents = (a: ChainAdapter, units: bigint) => (units % a.unitsPerCent === 0n ? units / a.unitsPerCent : null);
export const centsToUnits = (a: ChainAdapter, cents: bigint) => cents * a.unitsPerCent;
/** Lekha, 6 ghor porjonto: "100.000000" (BSC-r 18 ghor-er baki kata jay, shudhu dekhate) */
export const coinOf = (a: ChainAdapter, units: bigint) => {
  const scaled = (units * 1_000_000n) / (a.unitsPerCent * 100n);
  return `${scaled / 1_000_000n}.${String(scaled % 1_000_000n).padStart(6, '0')}`;
};

export { type ChainAdapter, type ChainNetwork } from './types';
