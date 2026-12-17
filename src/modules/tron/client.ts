/**
 * TronGrid (Tron-er public API): balance, asha/jaoa USDT, TXID check, ar payout wallet theke pathano.
 * Pathanor shomoy key shudhu ei process-er memory-te sign korte: network-e ba DB-te kokhono jay na (chain/keys.ts).
 */
import { createHash } from 'node:crypto';
import { privateKeyToAddress, sign } from 'viem/accounts';
import { env } from '../../config/env';
import { USDT } from '../../config/crypto-network';
import { base58Decode, isTronChecksum, tronAddress } from '../investor-wallet/chain';
import type { ChainAdapter, SignedTransfer, TxLookup } from '../chain/types';

export const TRON = {
  nile: { api: 'https://nile.trongrid.io', usdt: USDT.TRC20.testnet, explorer: 'https://nile.tronscan.org/#/transaction/' },
  mainnet: { api: 'https://api.trongrid.io', usdt: USDT.TRC20.mainnet, explorer: 'https://tronscan.org/#/transaction/' },
} as const;

export const tronNetwork = () => env.TRON_NETWORK;
export const usdtContract = () => env.TRON_USDT_CONTRACT ?? TRON[env.TRON_NETWORK].usdt;
export const explorerUrl = (txHash: string) => `${TRON[env.TRON_NETWORK].explorer}${txHash}`;

/** USDT-TRC20: 6 decimal. 1 cent = 10,000 unit */
export const UNITS_PER_CENT = 10_000n;
export const centsToUnits = (cents: bigint) => cents * UNITS_PER_CENT;
/** Hubohu cent na hole null (jemon 100.371234 USDT): request-er sathe mele na */
export const unitsToExactCents = (units: bigint) => (units % UNITS_PER_CENT === 0n ? units / UNITS_PER_CENT : null);
/** Balance dekhate: niche round */
export const unitsToCents = (units: bigint) => units / UNITS_PER_CENT;

export type Trc20Transfer = {
  txHash: string;
  from: string;
  to: string;
  units: bigint;
  contract: string;
  blockAt: Date;
};

const TIMEOUT_MS = 15_000;

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${TRON[env.TRON_NETWORK].api}${path}`, {
    headers: { Accept: 'application/json', ...(env.TRONGRID_API_KEY ? { 'TRON-PRO-API-KEY': env.TRONGRID_API_KEY } : {}) },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`TronGrid ${res.status} on ${path.split('?')[0]}`);
  return (await res.json()) as T;
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${TRON[env.TRON_NETWORK].api}${path}`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...(env.TRONGRID_API_KEY ? { 'TRON-PRO-API-KEY': env.TRONGRID_API_KEY } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`TronGrid ${res.status} on ${path}`);
  return (await res.json()) as T;
}

type RawTransfer = {
  transaction_id: string;
  from: string;
  to: string;
  value: string;
  block_timestamp: number;
  token_info?: { address?: string };
  type?: string;
};

/**
 * Ek address-e PAKA (confirmed) USDT transfer, purono age. `direction` = in (ashche) ba out (jacche).
 * Token contract mile dekhi: "USDT" naam-er nokol token gona hoy na.
 */
export async function confirmedTransfers(address: string, direction: 'in' | 'out', fromMs: number): Promise<Trc20Transfer[]> {
  const contract = usdtContract();
  const out: Trc20Transfer[] = [];
  let fingerprint: string | undefined;
  for (let page = 0; page < 10; page++) {
    const q = new URLSearchParams({
      only_confirmed: 'true',
      [direction === 'in' ? 'only_to' : 'only_from']: 'true',
      contract_address: contract,
      min_timestamp: String(fromMs),
      order_by: 'block_timestamp,asc',
      limit: '200',
      ...(fingerprint ? { fingerprint } : {}),
    });
    const body = await get<{ data?: RawTransfer[]; meta?: { fingerprint?: string } }>(`/v1/accounts/${address}/transactions/trc20?${q}`);
    for (const t of body.data ?? []) {
      if (t.type && t.type !== 'Transfer') continue;
      if (t.token_info?.address && t.token_info.address !== contract) continue;
      if (!/^\d{1,40}$/.test(t.value)) continue;
      out.push({ txHash: t.transaction_id, from: t.from, to: t.to, units: BigInt(t.value), contract, blockAt: new Date(t.block_timestamp) });
    }
    fingerprint = body.meta?.fingerprint;
    if (!fingerprint) break;
  }
  return out;
}

/** USDT ar TRX balance. Notun (kokhono taka na asha) address-e dutoi 0 */
export async function balances(address: string): Promise<{ usdtUnits: bigint; trxSun: bigint }> {
  const body = await get<{ data?: { balance?: number; trc20?: Record<string, string>[] }[] }>(`/v1/accounts/${address}`);
  const account = body.data?.[0];
  const contract = usdtContract();
  const usdt = account?.trc20?.find((t) => contract in t)?.[contract];
  return { usdtUnits: usdt && /^\d+$/.test(usdt) ? BigInt(usdt) : 0n, trxSun: BigInt(account?.balance ?? 0) };
}

/**
 * Paka transaction-er fol: SUCCESS na hole (jemon energy-r TRX shesh) taka jay ni.
 * `null` = ekhono paka hoy ni ba chain-e nai.
 */
export async function solidResult(txHash: string): Promise<{ success: boolean; reason: string | null } | null> {
  const body = await post<{ id?: string; receipt?: { result?: string }; result?: string; resMessage?: string }>(
    '/walletsolidity/gettransactioninfobyid',
    { value: txHash },
  );
  if (!body.id) return null;
  const result = body.receipt?.result ?? (body.result === 'FAILED' ? 'FAILED' : 'SUCCESS');
  if (result === 'SUCCESS') return { success: true, reason: null };
  const message = body.resMessage ? Buffer.from(body.resMessage, 'hex').toString('utf8').replace(/[^\x20-\x7e]/g, '') : '';
  return { success: false, reason: [result, message].filter(Boolean).join(': ').slice(0, 140) };
}

/* ------------------------- TXID check ar pathano (0018) ------------------------- */

const TRANSFER_TOPIC = 'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
/** USDT transfer-e shorboccho eto TRX pudte deya (khoroch na, upor shima) */
export const FEE_LIMIT_SUN = 100_000_000;

/** 64 hex (0x thakle-o) -> chhoto hater 64 hex. Na hole null */
export const normalizeTronTx = (txHash: string) => {
  const t = txHash.trim().replace(/^0x/i, '');
  return /^[0-9a-fA-F]{64}$/.test(t) ? t.toLowerCase() : null;
};

/** 32-byte topic ba 20/21-byte hex -> "T..." */
const hexToTron = (hex: string) => tronAddress(Buffer.from(hex.slice(-40), 'hex'));

type RawLog = { address?: string; topics?: string[]; data?: string };
type TxInfo = { id?: string; blockTimeStamp?: number; receipt?: { result?: string }; result?: string; resMessage?: string; log?: RawLog[] };

/** Log theke amader USDT contract-er Transfer gula */
export function usdtTransfersFromLogs(txHash: string, logs: RawLog[], blockAt: Date, contract = usdtContract()): Trc20Transfer[] {
  const out: Trc20Transfer[] = [];
  for (const log of logs) {
    if (!log.address || !log.topics || log.topics.length < 3 || log.topics[0]?.toLowerCase() !== TRANSFER_TOPIC) continue;
    if (hexToTron(log.address) !== contract) continue;
    if (!/^[0-9a-fA-F]{1,64}$/.test(log.data ?? '')) continue;
    out.push({ txHash, from: hexToTron(log.topics[1]!), to: hexToTron(log.topics[2]!), units: BigInt(`0x${log.data}`), contract, blockAt });
  }
  return out;
}

/** Investor-er deya TXID: chain-e ache kina, paka kina, kon USDT transfer */
export async function lookupTronTx(txHash: string): Promise<TxLookup> {
  const info = await post<TxInfo>('/walletsolidity/gettransactioninfobyid', { value: txHash });
  if (!info.id) {
    // Paka hoy ni, kintu chain-e ache?
    const raw = await post<{ txID?: string }>('/wallet/gettransactionbyid', { value: txHash });
    return raw.txID ? { state: 'pending' } : { state: 'not_found' };
  }
  const result = info.receipt?.result ?? (info.result === 'FAILED' ? 'FAILED' : 'SUCCESS');
  if (result !== 'SUCCESS') {
    const message = info.resMessage ? Buffer.from(info.resMessage, 'hex').toString('utf8').replace(/[^\x20-\x7e]/g, '') : '';
    return { state: 'failed', reason: [result, message].filter(Boolean).join(': ').slice(0, 140) };
  }
  const blockAt = new Date(info.blockTimeStamp ?? Date.now());
  return { state: 'ok', blockAt, transfers: usdtTransfersFromLogs(txHash, info.log ?? [], blockAt) };
}

/** Private key -> Tron address (Ethereum-er ek-i 20 byte, samne 0x41) */
export const tronAddressOfKey = (privateKey: `0x${string}`) => tronAddress(Buffer.from(privateKeyToAddress(privateKey).slice(2), 'hex'));

/** "T..." -> ABI-r 32 byte (0x41 bad) */
function abiAddress(address: string): string {
  const raw = base58Decode(address);
  if (!raw || raw.length !== 25) throw new Error('bad tron address');
  return raw.subarray(1, 21).toString('hex').padStart(64, '0');
}

type BuiltTx = { txID: string; raw_data: unknown; raw_data_hex: string; visible?: boolean };

/**
 * Payout wallet theke USDT: TronGrid transaction banay, amra milie dekhi (hash ar data amader chawa-i kina), tarpor
 * nijera sign kori. Key network-e jay na.
 */
export async function signTronTransfer(privateKey: `0x${string}`, to: string, units: bigint): Promise<SignedTransfer> {
  const from = tronAddressOfKey(privateKey);
  const contract = usdtContract();
  const parameter = abiAddress(to) + units.toString(16).padStart(64, '0');
  const built = await post<{ result?: { result?: boolean; message?: string }; transaction?: BuiltTx }>('/wallet/triggersmartcontract', {
    owner_address: from,
    contract_address: contract,
    function_selector: 'transfer(address,uint256)',
    parameter,
    fee_limit: FEE_LIMIT_SUN,
    call_value: 0,
    visible: true,
  });
  const tx = built.transaction;
  if (!built.result?.result || !tx?.txID || !tx.raw_data_hex) {
    const why = built.result?.message ? Buffer.from(built.result.message, 'hex').toString('utf8') : 'no transaction';
    throw new Error(`TronGrid could not build the transfer: ${why.slice(0, 140)}`);
  }
  // Node bodle dite parto: hash nijera mili, ar data-te hubohu amader transfer(to, amount)
  const id = createHash('sha256').update(Buffer.from(tx.raw_data_hex, 'hex')).digest('hex');
  const raw = tx.raw_data_hex.toLowerCase();
  if (id !== tx.txID.toLowerCase() || !raw.includes(`a9059cbb${parameter}`) || !raw.includes(abiAddress(from).slice(24)) || !raw.includes(abiAddress(contract).slice(24))) {
    throw new Error('TronGrid built a transfer that is not the one we asked for');
  }
  const sig = await sign({ hash: `0x${id}`, privateKey, to: 'object' });
  const signature = `${sig.r.slice(2).padStart(64, '0')}${sig.s.slice(2).padStart(64, '0')}${(Number(sig.yParity) + 27).toString(16)}`;
  return {
    txHash: id,
    from,
    broadcast: async () => {
      const res = await post<{ result?: boolean; code?: string; message?: string }>('/wallet/broadcasttransaction', { ...tx, signature: [signature] });
      if (res.result) return;
      const message = res.message && /^[0-9a-fA-F]+$/.test(res.message) ? Buffer.from(res.message, 'hex').toString('utf8') : (res.message ?? '');
      if (res.code === 'DUP_TRANSACTION_ERROR') return; // age-i gechhe
      throw new BroadcastRefused(`${res.code ?? 'refused'}: ${message}`.slice(0, 140));
    },
  };
}

/** Chain spasto "na" bollo: taka jay ni, abar pathano jay */
export class BroadcastRefused extends Error {}

export const tronAdapter: ChainAdapter = {
  network: 'TRC20',
  unitsPerCent: UNITS_PER_CENT,
  explorerUrl,
  normalizeTx: normalizeTronTx,
  isAddress: (a) => /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(a) && isTronChecksum(a),
  sameAddress: (a, b) => a === b,
  usdtContract,
  async transfers(address, direction, cursor, since) {
    const from = cursor === null ? since.getTime() : Number(cursor);
    const transfers = await confirmedTransfers(address, direction, from);
    const newest = transfers.reduce((m, t) => Math.max(m, t.blockAt.getTime()), 0);
    // TronGrid deri-te index korle-o hariye na jay: 10 minute pichone theke abar (unique-e dubar hoy na)
    return { transfers, next: newest > 0 ? BigInt(Math.max(from, newest - 10 * 60_000)) : null };
  },
  async balances(address) {
    const b = await balances(address);
    return { usdtUnits: b.usdtUnits, gasUnits: b.trxSun };
  },
  lowGasUnits: 30_000_000n,
  gasSymbol: 'TRX',
  lookup: lookupTronTx,
  outcome: solidResult,
  signTransfer: signTronTransfer,
  addressOf: tronAddressOfKey,
};
