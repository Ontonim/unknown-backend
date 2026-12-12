/**
 * Payout wallet-er private key: shudhu server env-e, ENCRYPTED (AES-256-GCM, `WALLET_MASTER_KEY` diye).
 * Kokhono DB, API answer, dashboard ba log-e na. Shudhu pathanor muhurte memory-te khola hoy, tarpor fele deya.
 * Banano: `npx tsx scripts/set-payout-key.ts` (key terminal-e ditey hoy, kothao save hoy na).
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { env } from '../../config/env';
import type { ChainNetwork } from './types';

const PREFIX = 'pk1:';

function master(hex = env.WALLET_MASTER_KEY): Buffer | null {
  if (!hex || !/^[0-9a-fA-F]{64}$/.test(hex)) return null;
  return Buffer.from(hex, 'hex');
}

/** Key (0x + 64 hex) encrypt: "pk1:<base64 iv|tag|data>". Network naam-o bandha, onno network-e chole na */
export function encryptPayoutKey(network: ChainNetwork, privateKey: string, masterHex: string): string {
  const key = master(masterHex);
  if (!key) throw new Error('WALLET_MASTER_KEY must be 64 hex characters');
  if (!/^0x[0-9a-fA-F]{64}$/.test(privateKey)) throw new Error('private key must be 0x + 64 hex characters');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`payout:${network}`));
  const data = Buffer.concat([cipher.update(privateKey.toLowerCase(), 'utf8'), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

export function decryptPayoutKey(network: ChainNetwork, stored: string, masterHex = env.WALLET_MASTER_KEY): `0x${string}` {
  const key = master(masterHex);
  if (!key) throw new Error('WALLET_MASTER_KEY is missing or not 64 hex characters');
  if (!stored.startsWith(PREFIX)) throw new Error('payout key is not in the pk1: format');
  const raw = Buffer.from(stored.slice(PREFIX.length), 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  decipher.setAAD(Buffer.from(`payout:${network}`));
  decipher.setAuthTag(raw.subarray(12, 28));
  const out = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  if (!/^0x[0-9a-f]{64}$/.test(out)) throw new Error('payout key did not decrypt to a key');
  return out as `0x${string}`;
}

const stored = (network: ChainNetwork) => (network === 'TRC20' ? env.TRON_PAYOUT_KEY_ENC : env.BSC_PAYOUT_KEY_ENC);

/** Ei network-e server nije pathate pare kina (key ar master duto-i ache) */
export const hasPayoutKey = (network: ChainNetwork) => !!stored(network) && !!master();

/** Pathanor muhurte: key khule `use`-ke dey. Caller key rakhe na, log kore na */
export async function withPayoutKey<T>(network: ChainNetwork, use: (key: `0x${string}`) => Promise<T>): Promise<T> {
  const enc = stored(network);
  if (!enc) throw new Error(`no payout key for ${network}`);
  return use(decryptPayoutKey(network, enc));
}

/** Key-er address (dashboard-e "loaded ✓"); key nije bairer kichu-te jay na */
export function payoutAddress(network: ChainNetwork, addressOf: (k: `0x${string}`) => string): string | null {
  const enc = stored(network);
  if (!enc || !master()) return null;
  try {
    return addressOf(decryptPayoutKey(network, enc));
  } catch {
    return null;
  }
}
