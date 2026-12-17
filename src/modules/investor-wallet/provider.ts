/**
 * Crypto payment provider-er interface. Asol provider thik hole `CryptoProvider` implement kore `provider()`-e jorte hobe:
 * baki wallet code bodlate hobe na.
 *
 * Ekhon shudhu `test`: NOKOL provider (development / test). Tar address asol na; production-e kokhono chalu hoy na.
 */
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { cryptoNetworkWarnings, env } from '../../config/env';
import { logger } from '../../lib/logger';
import { ASSETS, NETWORKS, tronAddress, type Asset, type Network } from './chain';

const txHash = z.string().min(8).max(100).regex(/^[A-Za-z0-9]+$/);
const eventId = z.string().min(1).max(100);

/** Provider webhook-er event (ei shape-e anuban korte hobe) */
export const providerEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('deposit'),
    eventId,
    status: z.enum(['pending', 'confirmed', 'failed']),
    address: z.string().min(20).max(100),
    asset: z.string().max(10), // ja ashe: bhul coin-o hote pare
    network: z.string().max(10),
    amount: z.string().max(40), // coin, jemon "1019.904512"
    txHash,
    explorerUrl: z.url({ protocol: /^https$/ }).max(300).nullish(),
    confirmations: z.number().int().min(0).nullish(),
    confirmationsRequired: z.number().int().min(0).nullish(),
  }),
  z.object({
    type: z.literal('withdrawal'),
    eventId,
    status: z.enum(['broadcast', 'completed', 'failed']),
    withdrawalId: z.string().min(1).max(64),
    txHash: txHash.nullish(),
    explorerUrl: z.url({ protocol: /^https$/ }).max(300).nullish(),
    confirmations: z.number().int().min(0).nullish(),
    confirmationsRequired: z.number().int().min(0).nullish(),
    reason: z.string().max(140).nullish(),
  }),
]);
export type ProviderEvent = z.infer<typeof providerEventSchema>;

export type SendResult = { accepted: true; providerRef: string } | { accepted: false; reason: string };
/** `receiveCents` = je poriman coin pathate hobe (amount theke fee ar network fee bad; 1 coin = $1) */
export type SendRequest = { id: string; asset: string; network: string; address: string; receiveCents: bigint };

export type CryptoProvider = {
  name: string;
  /** true = taka admin nije wallet-e (TronLink) sign kore pathay; approve-er por "approved" theke jay, sign-er opekkhay */
  manualSigning?: boolean;
  /** Kon coin/network chalate pare. Na thakle shob */
  supports?(asset: string, network: string): boolean;
  createDepositAddress(userId: string, asset: Asset, network: Network): Promise<{ address: string; memo: string | null }>;
  /**
   * `id` provider-er idempotency key: ek id dubar pathaleo ekbar-i taka jay.
   * Spasto "na" bolle `accepted: false`; obostha ojana (timeout) hole throw: tokhon taka ferot dewa JABE NA.
   */
  sendWithdrawal(w: SendRequest): Promise<SendResult>;
  /** Signature thik na hole null; thik hole event */
  verifyWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): ProviderEvent | null;
};

export const WEBHOOK_SIGNATURE_HEADER = 'x-webhook-signature';

export const signWebhook = (secret: string, rawBody: Buffer | string) => createHmac('sha256', secret).update(rawBody).digest('hex');

/** Test-e provider-er "na" ba timeout dekhate */
export const testProviderHooks: { send?: (w: SendRequest) => Promise<SendResult> } = {};

function testProvider(secret: string): CryptoProvider {
  return {
    name: 'test',
    async createDepositAddress(userId, asset, network) {
      const digest = createHash('sha256').update(`test-address:${userId}:${asset}:${network}`).digest();
      const address = network === 'TRC20' ? tronAddress(digest) : `0x${digest.subarray(0, 20).toString('hex')}`;
      return { address, memo: null };
    },
    async sendWithdrawal(w) {
      if (testProviderHooks.send) return testProviderHooks.send(w);
      return { accepted: true, providerRef: `test_${randomUUID()}` };
    },
    verifyWebhook(rawBody, headers) {
      const given = Buffer.from(String(headers[WEBHOOK_SIGNATURE_HEADER] ?? ''), 'hex');
      const expected = Buffer.from(signWebhook(secret, rawBody), 'hex');
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
      try {
        return providerEventSchema.parse(JSON.parse(rawBody.toString('utf8')));
      } catch {
        return null;
      }
    },
  };
}

/**
 * Amader nijer USDT wallet, TRC20 ar BEP20 (modules/chain). Deposit = token + TXID (chain theke mele);
 * withdraw admin Confirm-er por server payout key diye pathay (chain/payout.ts, approve route theke). Webhook nai.
 */
function chainProvider(): CryptoProvider {
  return {
    name: 'chain',
    supports: (asset, network) => asset === 'USDT' && (network === 'TRC20' || network === 'BEP20'),
    async createDepositAddress() {
      // Investor-er nijer address nai: deposit token + request diye mele
      throw new Error('chain deposits use deposit requests, not per-investor addresses');
    },
    async sendWithdrawal(w) {
      // Pathano chain/payout.ts-er autoSend kore (approve route); ekhane kichu na
      return { accepted: true, providerRef: `chain:${w.id}` };
    },
    verifyWebhook() {
      return null;
    },
  };
}

function load(): CryptoProvider | null {
  if (env.CRYPTO_PROVIDER === 'tron' || env.CRYPTO_PROVIDER === 'chain') {
    if (env.TRON_NETWORK === 'nile' && env.NODE_ENV === 'production') logger.warn('TRON_NETWORK=nile: test network, asol taka na');
    if (env.BSC_NETWORK === 'testnet' && env.NODE_ENV === 'production') logger.warn('BSC_NETWORK=testnet: test network, asol taka na');
    for (const w of cryptoNetworkWarnings) logger.warn(w);
    if (!env.TRONGRID_API_KEY) logger.warn('TRONGRID_API_KEY nai: TronGrid kom request dey, deposit dhorte deri hote pare');
    if (!env.BSC_RPC_URL) logger.warn('BSC_RPC_URL nai: public RPC-te eth_getLogs bondho, BEP20 deposit watcher kaj korbe na (Submit kaj kore)');
    return chainProvider();
  }
  if (env.CRYPTO_PROVIDER !== 'test') return null;
  if (env.NODE_ENV === 'production') {
    logger.error('CRYPTO_PROVIDER=test production-e chole na: deposit ar withdraw bondho');
    return null;
  }
  if (!env.CRYPTO_WEBHOOK_SECRET || env.CRYPTO_WEBHOOK_SECRET.length < 32) {
    logger.error('CRYPTO_WEBHOOK_SECRET (min 32 character) nai: deposit ar withdraw bondho');
    return null;
  }
  return testProvider(env.CRYPTO_WEBHOOK_SECRET);
}

const active = load();
/** null = kono provider nai: shob pair bondho dekhabe */
export const provider = () => active;
export { ASSETS, NETWORKS };
