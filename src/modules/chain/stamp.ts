/**
 * DB kon network-er: prothom chain server nijer network `app_settings`-e likhe rakhe ("nile/testnet" ba "mainnet/mainnet").
 * Onno network-er server ei DB-te deposit, scan ba withdraw kore na: test USDT-r balance diye jeno asol USDT na jay
 * (ar BSC-r scan cursor = block number, dui network-e alada). Launch-er age test data muchle ei row-o muchte hobe.
 */
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import { logger } from '../../lib/logger';

export const STAMP_KEY = 'chain_network';
export const serverChain = () => `${env.TRON_NETWORK}/${env.BSC_NETWORK}`;

let warned = '';

/** Shesh "thik ache" dekhar por eto shomoy deposit path DB abar dekhe na */
const OK_TTL_MS = 60_000;
let okUntil = 0;

/** null = thik ache; na hole keno na (admin-er jonno). Protibar DB dekhe: taka berono (payout, withdraw, scan) eta use kore. */
export async function chainMismatch(): Promise<string | null> {
  const mine = serverChain();
  let row = await prisma.appSetting.findUnique({ where: { key: STAMP_KEY } });
  if (!row) {
    await prisma.appSetting.createMany({ data: [{ key: STAMP_KEY, value: mine }], skipDuplicates: true });
    row = await prisma.appSetting.findUnique({ where: { key: STAMP_KEY } });
  }
  if (!row || row.value === mine) {
    okUntil = Date.now() + OK_TTL_MS;
    return null;
  }
  okUntil = 0;
  const message = `This database holds money from ${row.value}, but this server is on ${mine}. Deposits and withdrawals are off here.`;
  if (warned !== message) {
    warned = message;
    logger.error(message);
  }
  return message;
}

/**
 * Deposit path-er jonno (user request, hot): "thik ache" 60s mone rakha, 0 RTT. Mismatch kokhono mone rakha hoy na.
 * Onno server DB-te stamp bodlale ei server sorbochcho 60s pore dhore; taka berono path tokhon-i dhore (upore).
 */
export async function chainMismatchCached(): Promise<string | null> {
  if (Date.now() < okUntil) return null;
  return chainMismatch();
}
