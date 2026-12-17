/**
 * Payout wallet-er private key, shob shomoy ENCRYPTED (AES-256-GCM, `WALLET_MASTER_KEY` diye). Dui jaygar ekta:
 *  1. DB (`app_settings`, admin Wallet page theke dey): age eta.
 *  2. Server env (`scripts/set-payout-key.ts`): DB-te na thakle.
 * Master key shudhu server env-e: DB churi holeo key khola jay na. Hash na, karon hash theke key ferot ashe na.
 * Khola key kokhono API answer, dashboard ba log-e na; shudhu pathanor muhurte memory-te, tarpor fele deya.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import type { ChainNetwork } from './types';

const PREFIX = 'pk1:';

function master(hex = env.WALLET_MASTER_KEY): Buffer | null {
  if (!hex || !/^[0-9a-fA-F]{64}$/.test(hex)) return null;
  return Buffer.from(hex, 'hex');
}

/**
 * Key (0x + 64 hex) encrypt: "pk1:<base64 iv|tag|data>". Network naam-o bandha, onno network-e chole na.
 * `scope` = kon chain ("testnet"), DB-r key-te: test-er key mainnet-e khole na.
 */
export function encryptPayoutKey(network: ChainNetwork, privateKey: string, masterHex: string, scope = ''): string {
  const key = master(masterHex);
  if (!key) throw new Error('WALLET_MASTER_KEY must be 64 hex characters');
  if (!/^0x[0-9a-fA-F]{64}$/.test(privateKey)) throw new Error('private key must be 0x + 64 hex characters');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`payout:${network}${scope && `:${scope}`}`));
  const data = Buffer.concat([cipher.update(privateKey.toLowerCase(), 'utf8'), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

export function decryptPayoutKey(network: ChainNetwork, stored: string, masterHex = env.WALLET_MASTER_KEY, scope = ''): `0x${string}` {
  const key = master(masterHex);
  if (!key) throw new Error('WALLET_MASTER_KEY is missing or not 64 hex characters');
  if (!stored.startsWith(PREFIX)) throw new Error('payout key is not in the pk1: format');
  const raw = Buffer.from(stored.slice(PREFIX.length), 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  decipher.setAAD(Buffer.from(`payout:${network}${scope && `:${scope}`}`));
  decipher.setAuthTag(raw.subarray(12, 28));
  const out = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  if (!/^0x[0-9a-f]{64}$/.test(out)) throw new Error('payout key did not decrypt to a key');
  return out as `0x${string}`;
}

export const masterReady = () => !!master();
/** Ei server kon chain-e: DB-r key er sathe bandha */
export const chainScope = (network: ChainNetwork) => (network === 'TRC20' ? env.TRON_NETWORK : env.BSC_NETWORK);

type SavedKey = { enc: string; address: string; chain: string; addedById: string; addedAt: string };
export const payoutKeyRow = (network: ChainNetwork) => `payout_key:${network}`;

/** Admin-er deya key encrypt kore rakha. Purono thakle bodle jay */
export async function savePayoutKey(db: Prisma.TransactionClient, network: ChainNetwork, privateKey: string, address: string, staffId: string) {
  const chain = chainScope(network);
  const saved: SavedKey = {
    enc: encryptPayoutKey(network, privateKey, env.WALLET_MASTER_KEY ?? '', chain),
    address,
    chain,
    addedById: staffId,
    addedAt: new Date().toISOString(),
  };
  const key = payoutKeyRow(network);
  const value = JSON.stringify(saved);
  await db.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

type Stored = { enc: string; scope: string; saved: SavedKey | null };
/** DB-r ta age (ei chain-er hole), na hole env */
async function stored(network: ChainNetwork): Promise<Stored | null> {
  const row = await prisma.appSetting.findUnique({ where: { key: payoutKeyRow(network) } });
  if (row) {
    const saved = JSON.parse(row.value) as SavedKey;
    if (saved.chain === chainScope(network)) return { enc: saved.enc, scope: saved.chain, saved };
  }
  const enc = network === 'TRC20' ? env.TRON_PAYOUT_KEY_ENC : env.BSC_PAYOUT_KEY_ENC;
  return enc ? { enc, scope: '', saved: null } : null;
}

/** Ei network-e server nije pathate pare kina (key ar master duto-i ache) */
export const hasPayoutKey = async (network: ChainNetwork) => !!master() && !!(await stored(network));

/** Pathanor muhurte: key khule `use`-ke dey. Caller key rakhe na, log kore na */
export async function withPayoutKey<T>(network: ChainNetwork, use: (key: `0x${string}`) => Promise<T>): Promise<T> {
  const s = await stored(network);
  if (!s) throw new Error(`no payout key for ${network}`);
  return use(decryptPayoutKey(network, s.enc, env.WALLET_MASTER_KEY, s.scope));
}

export type PayoutKeyInfo = { address: string; source: 'dashboard' | 'server'; addedById: string | null; addedAt: string | null };

/** Key-er address ar kotha theke (dashboard-e "loaded ✓"); key nije bairer kichu-te jay na. null = nai ba khola jay na */
export async function payoutKeyInfo(network: ChainNetwork, addressOf: (k: `0x${string}`) => string): Promise<PayoutKeyInfo | null> {
  const s = await stored(network);
  if (!s || !master()) return null;
  try {
    const address = addressOf(decryptPayoutKey(network, s.enc, env.WALLET_MASTER_KEY, s.scope));
    return { address, source: s.saved ? 'dashboard' : 'server', addedById: s.saved?.addedById ?? null, addedAt: s.saved?.addedAt ?? null };
  } catch {
    return null;
  }
}
