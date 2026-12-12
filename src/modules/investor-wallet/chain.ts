/** Coin, network, address format ar taka-r choto helper (docs/backend-docs/05-wallet.md) */
import { createHash } from 'node:crypto';

export const ASSETS = ['USDT', 'USDC'] as const;
export const NETWORKS = ['TRC20', 'ERC20', 'BEP20'] as const;
export type Asset = (typeof ASSETS)[number];
export type Network = (typeof NETWORKS)[number];

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function base58Decode(text: string): Buffer | null {
  let n = 0n;
  for (const ch of text) {
    const i = BASE58.indexOf(ch);
    if (i < 0) return null;
    n = n * 58n + BigInt(i);
  }
  let hex = n.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  const zeros = text.length - text.replace(/^1+/, '').length;
  return Buffer.concat([Buffer.alloc(zeros), Buffer.from(n ? hex : '', 'hex')]);
}

const sha256d = (data: Buffer) => createHash('sha256').update(createHash('sha256').update(data).digest()).digest();

/** Tron address-er checksum (base58check). Ek-ta okkhor bhul holei dhora pore */
export function isTronChecksum(address: string): boolean {
  const raw = base58Decode(address);
  return !!raw && raw.length === 25 && raw[0] === 0x41 && sha256d(raw.subarray(0, 21)).subarray(0, 4).equals(raw.subarray(21));
}

/** 21 byte (0x41 + 20) -> "T..." */
export function tronAddress(body: Buffer): string {
  const payload = Buffer.concat([Buffer.from([0x41]), body.subarray(0, 20)]);
  let n = BigInt(`0x${Buffer.concat([payload, sha256d(payload).subarray(0, 4)]).toString('hex')}`);
  let out = '';
  while (n > 0n) {
    out = BASE58[Number(n % 58n)] + out;
    n /= 58n;
  }
  return out;
}

/** Doc 05: TRC20 = T + 33 base58 (checksum shoho); ERC20 / BEP20 = 0x + 40 hex */
export function isValidAddress(network: Network, address: string): boolean {
  if (network === 'TRC20') return /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address) && isTronChecksum(address);
  return /^0x[0-9a-fA-F]{40}$/.test(address);
}

/** EVM address boro/chhoto hater ek-i; Tron na */
export const sameAddress = (network: string, a: string, b: string) =>
  network === 'TRC20' ? a === b : a.toLowerCase() === b.toLowerCase();

/** "1019.904512" -> 101990 cents (niche round). Bhul format null */
export function coinToCents(amount: string): bigint | null {
  const m = /^(\d{1,12})(?:\.(\d{1,18}))?$/.exec(amount);
  if (!m) return null;
  return BigInt(m[1]!) * 100n + BigInt((m[2] ?? '').padEnd(2, '0').slice(0, 2));
}

/** 101990n -> "$1,019.90" (doc 09) */
export function usd(cents: bigint): string {
  const abs = cents < 0n ? -cents : cents;
  const whole = (abs / 100n).toLocaleString('en-US');
  return `${cents < 0n ? '−' : ''}$${whole}.${String(abs % 100n).padStart(2, '0')}`;
}
