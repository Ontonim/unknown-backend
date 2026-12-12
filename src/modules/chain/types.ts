/**
 * Amader dui chain: USDT on Tron (TRC20) ar USDT on BNB Smart Chain (BEP20). Ek-i interface, jate deposit,
 * watcher ar withdraw kon chain ta na jene kaj kore.
 */

export const CHAIN_NETWORKS = ['TRC20', 'BEP20'] as const;
export type ChainNetwork = (typeof CHAIN_NETWORKS)[number];
export const isChainNetwork = (n: string): n is ChainNetwork => (CHAIN_NETWORKS as readonly string[]).includes(n);

export const CHAIN_ASSET = 'USDT';

/** Chain-e ek USDT transfer (ek log). `units` = kacha poriman (Tron 6 decimal, BSC 18) */
export type ChainTransfer = {
  txHash: string;
  from: string;
  to: string;
  units: bigint;
  contract: string;
  blockAt: Date;
};

/** Ek TXID-er obostha, investor Submit chaple */
export type TxLookup =
  | { state: 'not_found' }
  | { state: 'pending' } // chain-e ache, ekhono paka na
  | { state: 'failed'; reason: string | null }
  | { state: 'ok'; transfers: ChainTransfer[]; blockAt: Date };

/** Pathano transaction-er fol: null = ekhono paka na ba chain-e nai */
export type SendOutcome = { success: boolean; reason: string | null } | null;

/** Sign kora, kintu ekhono broadcast na: txHash age DB-te rakhi, tarpor pathai (crash hole-o hariye jay na) */
export type SignedTransfer = { txHash: string; from: string; broadcast: () => Promise<void> };

export type ChainAdapter = {
  network: ChainNetwork;
  /** 1 cent = eto unit (Tron 10^4, BSC 10^16) */
  unitsPerCent: bigint;
  explorerUrl(txHash: string): string;
  /** TXID-er format (Tron 64 hex, BSC 0x + 64 hex), ar ek rokom kore lekha (DB-r unique key) */
  normalizeTx(txHash: string): string | null;
  isAddress(address: string): boolean;
  sameAddress(a: string, b: string): boolean;
  usdtContract(): string;
  /**
   * Ek address-e PAKA USDT transfer `cursor` theke. Cursor Tron-e ms, BSC-te block number; prothom bar (null) `since` theke.
   * `next` = porer bar kotha theke (null = bodlay ni).
   */
  transfers(address: string, direction: 'in' | 'out', cursor: bigint | null, since: Date): Promise<{ transfers: ChainTransfer[]; next: bigint | null }>;
  /** USDT ar gas-er coin (TRX / BNB), kacha unit */
  balances(address: string): Promise<{ usdtUnits: bigint; gasUnits: bigint }>;
  /** Gas coin kom: ei unit-er niche hole pathano fail korbe */
  lowGasUnits: bigint;
  gasSymbol: 'TRX' | 'BNB';
  /** Ek TXID chain-e ki bole (shudhu amader USDT contract-er transfer gula) */
  lookup(txHash: string): Promise<TxLookup>;
  /** Pathano transaction ki holo */
  outcome(txHash: string): Promise<SendOutcome>;
  /** Payout key diye USDT pathano: sign kore txHash dey, broadcast pore */
  signTransfer(privateKey: `0x${string}`, to: string, units: bigint): Promise<SignedTransfer>;
  /** Private key theke address (kono network call na) */
  addressOf(privateKey: `0x${string}`): string;
};

/** "10037" cents -> "100.37" */
export const centsToCoin = (cents: bigint) => `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;

/** Kacha unit -> lekha ("100.000000"), `decimals` onujayi */
export function unitsToCoin(units: bigint, decimals: number): string {
  const base = 10n ** BigInt(decimals);
  return `${units / base}.${String(units % base).padStart(decimals, '0')}`;
}
