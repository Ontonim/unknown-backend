/**
 * BNB Smart Chain (BEP20) USDT: JSON-RPC theke pora (transfer log, balance, TXID) ar payout wallet theke pathano.
 * USDT ekhane 18 decimal (Tron-e 6). Key shudhu ei process-er memory-te sign korte (chain/keys.ts).
 */
import { encodeFunctionData, isAddress, keccak256, parseAbi, type Hex } from 'viem';
import { privateKeyToAccount, privateKeyToAddress } from 'viem/accounts';
import { env } from '../../config/env';
import { USDT } from '../../config/crypto-network';
import type { ChainAdapter, ChainTransfer, SendOutcome, SignedTransfer, TxLookup } from './types';
import { BroadcastRefused } from '../tron/client';

export const BSC = {
  mainnet: {
    chainId: 56,
    rpc: 'https://bsc-dataseed.bnbchain.org',
    usdt: USDT.BEP20.mainnet,
    explorer: 'https://bscscan.com/tx/',
  },
  testnet: {
    chainId: 97,
    rpc: 'https://data-seed-prebsc-1-s1.bnbchain.org:8545',
    usdt: USDT.BEP20.testnet,
    explorer: 'https://testnet.bscscan.com/tx/',
  },
} as const;

const cfg = () => BSC[env.BSC_NETWORK];
export const bscUsdt = () => (env.BSC_USDT_CONTRACT ?? cfg().usdt).toLowerCase();
export const bscExplorerUrl = (txHash: string) => `${cfg().explorer}${txHash}`;

/** 18 decimal: 1 cent = 10^16 unit */
export const BSC_UNITS_PER_CENT = 10n ** 16n;
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
/** Prothom scan: eto block pichone theke (~1 ghonta) */
const FIRST_SCAN_BLOCKS = 5_000n;
/** Ek tick-e shorboccho eto bhag (baki porer tick-e) */
const MAX_CHUNKS = 20;
const TIMEOUT_MS = 15_000;
const erc20 = parseAbi(['function transfer(address to, uint256 amount) returns (bool)']);

let rpcId = 0;
export class RpcError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
  }
}

/** Test-e bodlano jay */
export const bscRpcHooks: { call?: (method: string, params: unknown[]) => Promise<unknown> } = {};

export async function bscRpc<T>(method: string, params: unknown[]): Promise<T> {
  if (bscRpcHooks.call) return (await bscRpcHooks.call(method, params)) as T;
  const res = await fetch(env.BSC_RPC_URL ?? cfg().rpc, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`BSC RPC ${res.status} on ${method}`);
  const body = (await res.json()) as { result?: T; error?: { code?: number; message?: string } };
  if (body.error) throw new RpcError(`BSC RPC ${method}: ${body.error.message ?? 'error'}`.slice(0, 200), body.error.code);
  return body.result as T;
}

const hexToBig = (h: string | null | undefined) => (h && /^0x[0-9a-fA-F]*$/.test(h) ? BigInt(h === '0x' ? '0x0' : h) : 0n);
const topicAddress = (topic: string) => `0x${topic.slice(-40)}`.toLowerCase();
const padTopic = (address: string) => `0x${address.toLowerCase().replace(/^0x/, '').padStart(64, '0')}`;

type RawLog = { address: string; topics: string[]; data: string; transactionHash: string; blockNumber: string; removed?: boolean; blockTimestamp?: string };

const blockTimes = new Map<bigint, Date>();
async function blockTime(n: bigint): Promise<Date> {
  const hit = blockTimes.get(n);
  if (hit) return hit;
  const b = await bscRpc<{ timestamp: string } | null>('eth_getBlockByNumber', [`0x${n.toString(16)}`, false]);
  const at = new Date(Number(hexToBig(b?.timestamp)) * 1000);
  if (blockTimes.size > 5_000) blockTimes.clear();
  blockTimes.set(n, at);
  return at;
}

/** Ek shathe eto block-er shomoy chawa (public RPC-r rate limit-er moddhe) */
const BLOCK_TIME_BATCH = 10;
const logTime = (stamp: string) => new Date(Number(hexToBig(stamp)) * 1000);

/**
 * Loop-er age: jei block-er shomoy log-e nai ar cache-eo nai, segulo 10-ta kore parallel-e cache-e. Tai loop-er
 * bhitore RPC N+1 thake na. B ta notun block: ⌈B/10⌉ round (age B ta ek-er por ek).
 */
async function warmBlockTimes(logs: RawLog[], contract: string): Promise<void> {
  const need = [
    ...new Set(
      logs
        .filter((l) => !l.removed && !l.blockTimestamp && l.address.toLowerCase() === contract)
        .map((l) => hexToBig(l.blockNumber))
        .filter((n) => !blockTimes.has(n)),
    ),
  ];
  for (let i = 0; i < need.length; i += BLOCK_TIME_BATCH) {
    await Promise.all(need.slice(i, i + BLOCK_TIME_BATCH).map(blockTime));
  }
}

/** Log theke amader USDT-er Transfer (onno contract-er nokol "USDT" gona hoy na) */
export async function transfersFromLogs(logs: RawLog[]): Promise<ChainTransfer[]> {
  const contract = bscUsdt();
  await warmBlockTimes(logs, contract);
  const out: ChainTransfer[] = [];
  for (const log of logs) {
    if (log.removed || log.address.toLowerCase() !== contract) continue;
    if (log.topics.length < 3 || log.topics[0]?.toLowerCase() !== TRANSFER_TOPIC) continue;
    const n = hexToBig(log.blockNumber);
    out.push({
      txHash: log.transactionHash.toLowerCase(),
      from: topicAddress(log.topics[1]!),
      to: topicAddress(log.topics[2]!),
      units: hexToBig(log.data),
      contract,
      blockAt: log.blockTimestamp ? logTime(log.blockTimestamp) : await blockTime(n), // warm-er por cache hit
    });
  }
  return out;
}

/** Shudhu paka block (latest - confirmations) */
const safeBlock = async () => hexToBig(await bscRpc<string>('eth_blockNumber', [])) - BigInt(env.BSC_CONFIRMATIONS);

async function transfers(address: string, direction: 'in' | 'out', cursor: bigint | null): Promise<{ transfers: ChainTransfer[]; next: bigint | null }> {
  const safe = await safeBlock();
  let from = cursor ?? (safe > FIRST_SCAN_BLOCKS ? safe - FIRST_SCAN_BLOCKS : 0n);
  if (from > safe) return { transfers: [], next: null };
  const range = BigInt(env.BSC_LOG_RANGE);
  const out: ChainTransfer[] = [];
  for (let i = 0; i < MAX_CHUNKS && from <= safe; i++) {
    const to = from + range - 1n < safe ? from + range - 1n : safe;
    const logs = await bscRpc<RawLog[]>('eth_getLogs', [
      {
        address: bscUsdt(),
        fromBlock: `0x${from.toString(16)}`,
        toBlock: `0x${to.toString(16)}`,
        topics: [TRANSFER_TOPIC, direction === 'out' ? padTopic(address) : null, direction === 'in' ? padTopic(address) : null],
      },
    ]);
    out.push(...(await transfersFromLogs(logs)));
    from = to + 1n;
  }
  return { transfers: out, next: from };
}

async function balances(address: string) {
  const data = `0x70a08231${padTopic(address).slice(2)}`;
  const [usdt, bnb] = await Promise.all([
    bscRpc<string>('eth_call', [{ to: bscUsdt(), data }, 'latest']),
    bscRpc<string>('eth_getBalance', [address, 'latest']),
  ]);
  return { usdtUnits: hexToBig(usdt), gasUnits: hexToBig(bnb) };
}

type Receipt = { status: string; blockNumber: string; logs: RawLog[] } | null;

async function confirmed(receipt: NonNullable<Receipt>) {
  return hexToBig(receipt.blockNumber) <= (await safeBlock());
}

/** Investor-er TXID (user opekkha kore): receipt ar head ek shathe, log-e shomoy thakle block chawa lage na. RPC depth 3 → 1–2 */
export async function lookupBscTx(txHash: string): Promise<TxLookup> {
  const [receipt, head] = await Promise.all([
    bscRpc<Receipt>('eth_getTransactionReceipt', [txHash]),
    bscRpc<string>('eth_blockNumber', []),
  ]);
  if (!receipt) {
    const tx = await bscRpc<unknown>('eth_getTransactionByHash', [txHash]);
    return tx ? { state: 'pending' } : { state: 'not_found' };
  }
  if (receipt.status !== '0x1') return { state: 'failed', reason: 'The transaction was reverted on chain.' };
  const n = hexToBig(receipt.blockNumber);
  if (n > hexToBig(head) - BigInt(env.BSC_CONFIRMATIONS)) return { state: 'pending' };
  const stamp = receipt.logs.find((l) => l.blockTimestamp)?.blockTimestamp;
  const blockAt = stamp ? logTime(stamp) : await blockTime(n);
  const list = await transfersFromLogs(receipt.logs.map((l) => ({ ...l, transactionHash: txHash, blockNumber: receipt.blockNumber })));
  return { state: 'ok', blockAt, transfers: list.map((t) => ({ ...t, blockAt })) };
}

async function outcome(txHash: string): Promise<SendOutcome> {
  const receipt = await bscRpc<Receipt>('eth_getTransactionReceipt', [txHash]);
  if (!receipt) return null;
  if (receipt.status !== '0x1') return { success: false, reason: 'reverted' };
  return (await confirmed(receipt)) ? { success: true, reason: null } : null;
}

/** Payout wallet theke USDT: nonce, gas nije hisab kore sign; broadcast alada (txHash age DB-te) */
export async function signBscTransfer(privateKey: `0x${string}`, to: string, units: bigint): Promise<SignedTransfer> {
  const account = privateKeyToAccount(privateKey);
  const contract = bscUsdt() as Hex;
  const data = encodeFunctionData({ abi: erc20, functionName: 'transfer', args: [to.toLowerCase() as Hex, units] });
  const [nonce, gasPrice, estimate] = await Promise.all([
    bscRpc<string>('eth_getTransactionCount', [account.address, 'pending']),
    bscRpc<string>('eth_gasPrice', []),
    bscRpc<string>('eth_estimateGas', [{ from: account.address, to: contract, data }]).catch((e: unknown) => {
      throw new BroadcastRefused(`Can't send: ${e instanceof Error ? e.message : 'gas estimate failed'}`.slice(0, 140));
    }),
  ]);
  const serialized = await account.signTransaction({
    type: 'legacy',
    chainId: cfg().chainId,
    nonce: Number(hexToBig(nonce)),
    gasPrice: hexToBig(gasPrice),
    gas: (hexToBig(estimate) * 12n) / 10n,
    to: contract,
    data,
    value: 0n,
  });
  const txHash = keccak256(serialized).toLowerCase();
  return {
    txHash,
    from: account.address.toLowerCase(),
    broadcast: async () => {
      try {
        await bscRpc<string>('eth_sendRawTransaction', [serialized]);
      } catch (e) {
        if (e instanceof RpcError) {
          if (/already known|known transaction/i.test(e.message)) return;
          throw new BroadcastRefused(e.message.slice(0, 140));
        }
        throw e; // ojana (timeout): pathano hoyeche kina chain bolbe
      }
    },
  };
}

export const bscAdapter: ChainAdapter = {
  network: 'BEP20',
  unitsPerCent: BSC_UNITS_PER_CENT,
  explorerUrl: bscExplorerUrl,
  normalizeTx: (txHash) => {
    const t = txHash.trim();
    return /^0x[0-9a-fA-F]{64}$/.test(t) ? t.toLowerCase() : /^[0-9a-fA-F]{64}$/.test(t) ? `0x${t.toLowerCase()}` : null;
  },
  isAddress: (a) => /^0x[0-9a-fA-F]{40}$/.test(a) && isAddress(a),
  sameAddress: (a, b) => a.toLowerCase() === b.toLowerCase(),
  usdtContract: bscUsdt,
  transfers: (address, direction, cursor) => transfers(address, direction, cursor),
  balances,
  lowGasUnits: 2_000_000_000_000_000n, // 0.002 BNB
  gasSymbol: 'BNB',
  lookup: lookupBscTx,
  outcome,
  signTransfer: signBscTransfer,
  addressOf: (privateKey) => privateKeyToAddress(privateKey).toLowerCase(),
};
