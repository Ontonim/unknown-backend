/**
 * Funding round (admin docs 03 "Funding rounds", 07 "Round payouts", 09 "Round money").
 *
 * Classic product-er unit value nai ekhane. Invest-er muhurte % lock hoy (`returnPercent`):
 *  - low_risk: company-r deya nishchit %, shobai `payoutAt`-e pay.
 *  - high_risk: slot-er gopon %, slot shesh hole pay; tar age investor % dekhe na.
 *
 * Taka (ledger):
 *  - Principal `product_pool:<product>`-e thake (ledger check-er niyom bodlay na).
 *  - Round-er baki shob `round:<campaign>` account-e: company-ke pathano (round -> company),
 *    company-r ferot (company -> round), profit (round -> investor), loss (pool -> round).
 *  - Payout-er shomoy round-e taka kom thakle reserve deye (reserve -> round) ar campaign-e dena lekha hoy.
 */
import type { Campaign, ListedInvestment, Prisma, PrismaClient } from '@prisma/client';
import { cacheGetOrSet } from '../../lib/cache';
import { ApiError, validationError } from '../vestora/core/errors';
import { post, RESERVE } from './ledger';
import type { Figures } from './payout';

type Tx = Prisma.TransactionClient;
/** dto.ts-er RUNNING (import cycle na hote ekhane) */
const RUNNING = ['active', 'calculating'] as const;

export const ROUND_SLOTS = [4, 8, 12, 16, 24] as const;
export type RoundSlot = (typeof ROUND_SLOTS)[number];
/** Round-e invest-er por eto minute cancel kora jay (Settings-er cancelWindowMinutes classic-er jonno) */
export const ROUND_CANCEL_MINUTES = 5;
export const RATE_MIN = -100;
export const RATE_MAX = 1000;

export const roundAccount = (campaignId: string) => `round:${campaignId}`;
export const isRoundInvestment = (i: Pick<ListedInvestment, 'returnPercent'>) => i.returnPercent !== null;
export const isRoundProduct = (p: { fundingModel: string }) => p.fundingModel === 'round';

/** `{ "4": 5, "8": -20 }` theke shudhu thik slot ar sonkhya */
export function slotRatesOf(json: Prisma.JsonValue | null | undefined): Partial<Record<RoundSlot, number>> {
  const out: Partial<Record<RoundSlot, number>> = {};
  if (!json || typeof json !== 'object' || Array.isArray(json)) return out;
  for (const slot of ROUND_SLOTS) {
    const v = (json as Record<string, unknown>)[String(slot)];
    if (typeof v === 'number' && Number.isFinite(v)) out[slot] = v;
  }
  return out;
}

/** High risk slot-er estimate, x-e: 0x = shob haray, 1x = nijer taka ferot, 4x = $100 theke $400 */
export const X_MIN = 0;
export const X_MAX = 1 + RATE_MAX / 100;
export type SlotTerm = { minX: number; maxX: number; reason: string };

/** `{ "4": { minX, maxX, reason } }` theke shudhu thik slot */
export function slotTermsOf(json: Prisma.JsonValue | null | undefined): Partial<Record<RoundSlot, SlotTerm>> {
  const out: Partial<Record<RoundSlot, SlotTerm>> = {};
  if (!json || typeof json !== 'object' || Array.isArray(json)) return out;
  for (const slot of ROUND_SLOTS) {
    const v = (json as Record<string, unknown>)[String(slot)];
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const { minX, maxX, reason } = v as Record<string, unknown>;
    if (typeof minX === 'number' && typeof maxX === 'number') out[slot] = { minX, maxX, reason: typeof reason === 'string' ? reason : '' };
  }
  return out;
}

/** Slot-er % ki estimate range-er moddhe: +300% = 4x */
export function percentInX(percent: number, t: Pick<SlotTerm, 'minX' | 'maxX'>) {
  const x = 1 + percent / 100;
  return x >= t.minX - 1e-9 && x <= t.maxX + 1e-9;
}

/** Percent 2 decimal porjonto, basis point-e */
const basisPoints = (percent: number) => BigInt(Math.round(percent * 100));

/**
 * Profit ba loss, cents-e. BigInt bhag shunno-r dike kate: profit niche, loss-er poriman-o niche
 * (investor kokhono beshi pay na, ar beshi haray-o na).
 */
export function roundProfitCents(amountCents: bigint, percent: number): bigint {
  if (!Number.isFinite(percent) || percent <= RATE_MIN) return -amountCents;
  const cents = (amountCents * basisPoints(percent)) / 10_000n;
  // Shesh pahara: loss kokhono invest kora takar beshi na
  return cents < -amountCents ? -amountCents : cents;
}

/** Round-e lav-e kono fee nai (shudhu wallet withdraw-er fee) */
export function roundFigures(i: Pick<ListedInvestment, 'amountCents' | 'returnPercent'>): Figures {
  const percent = i.returnPercent ?? 0;
  const profitCents = roundProfitCents(i.amountCents, percent);
  return {
    startUnitValue: 1,
    endUnitValue: Math.max(0, 1 + percent / 100),
    grossCents: i.amountCents + profitCents,
    profitCents,
    transactionFeeCents: 0n,
    payoutCents: i.amountCents + profitCents,
    lowRiskFloorApplied: false,
  };
}

/* --------------------------------- balance --------------------------------- */

/** Account-er net (ashe - jay) EK query-te: `toAccount` ar `fromAccount` index duto BitmapOr. O(E_account) */
export async function accountNet(db: Tx | PrismaClient, account: string): Promise<bigint> {
  const [row] = await db.$queryRaw<{ net: bigint }[]>`
    SELECT COALESCE(SUM(CASE WHEN "toAccount" = ${account} THEN "amountCents" ELSE -"amountCents" END), 0)::bigint AS net
    FROM platform_ledger
    WHERE "toAccount" = ${account} OR "fromAccount" = ${account}`;
  return row?.net ?? 0n;
}

export type RoundMoney = {
  /** Ekhono pay na howa investment-er principal (pool-e lekha) */
  runningCents: bigint;
  /** Ekhono pay na howa investment-er principal + profit (low risk: nishchit; high risk: lock kora %) */
  owedCents: bigint;
  /** round:<campaign> account-er net (company-ke pathale negative) */
  roundNetCents: bigint;
  /**
   * Asole hate ache: low risk-e principal + round net (pathano taka bad);
   * high risk-e principal escrow-e, tai shudhu round net.
   */
  cashCents: bigint;
  /** Company aro koto dile shobai pay pabe */
  shortCents: bigint;
  /** Admin company-ke ekhon koto pathate pare (low risk: hate thaka shob; high risk: lav deyar por baki) */
  releasableCents: bigint;
  /** Investor-der pawna mitiye round-e baki (dena shodhe) */
  surplusCents: bigint;
  /** Reserve-er kache company-r dena */
  debtCents: bigint;
};

/** Cholti investment ar round net ek shathe (prisma-y 1 round trip; tx-e ek connection-e pore pore) */
export async function roundMoney(db: Tx | PrismaClient, campaign: Campaign, plan: string): Promise<RoundMoney> {
  const [running, roundNet] = await Promise.all([
    db.listedInvestment.findMany({
      where: { campaignId: campaign.id, status: { in: [...RUNNING] } },
      select: { amountCents: true, returnPercent: true },
    }),
    accountNet(db, roundAccount(campaign.id)),
  ]);
  return moneyOf(campaign, plan, running, roundNet);
}

/**
 * Round money ar company-r hisab ei round-e (admin docs 09), `balanceCents`: positive = admin company-ke debe,
 * negative = company admin-ke debe. round net - cholti investment-er lav (loss hole jog) - reserve-er dena.
 */
export type RoundMoneyWithBalance = RoundMoney & { balanceCents: bigint };
type RunningRow = { amountCents: bigint; returnPercent: number | null };

/**
 * Onek campaign-er round money 3 ta query-te (campaign proti 6 query-r bodole): cholti investment ek `findMany`,
 * round account-er net duto `groupBy`, tarpor Map join. Query O(1), kaj O(I + R).
 * Investment row-e ana hoy (SQL SUM na) karon lav protita row-e alada kate (roundProfitCents), tai shongkha huhu ek.
 */
export async function roundMoneyMany(
  db: Tx | PrismaClient,
  items: { campaign: Campaign; plan: string }[],
): Promise<Map<string, RoundMoneyWithBalance>> {
  if (!items.length) return new Map();
  const ids = [...new Set(items.map((x) => x.campaign.id))];
  const accounts = ids.map(roundAccount);
  const [running, into, out] = await Promise.all([
    db.listedInvestment.findMany({
      where: { campaignId: { in: ids }, status: { in: [...RUNNING] } },
      select: { campaignId: true, amountCents: true, returnPercent: true },
    }),
    db.platformLedgerEntry.groupBy({ by: ['toAccount'], where: { toAccount: { in: accounts } }, _sum: { amountCents: true } }),
    db.platformLedgerEntry.groupBy({ by: ['fromAccount'], where: { fromAccount: { in: accounts } }, _sum: { amountCents: true } }),
  ]);
  const byCampaign = new Map<string, RunningRow[]>();
  for (const r of running) {
    const list = byCampaign.get(r.campaignId);
    if (list) list.push(r);
    else byCampaign.set(r.campaignId, [r]);
  }
  const net = new Map<string, bigint>();
  for (const r of into) net.set(r.toAccount, (net.get(r.toAccount) ?? 0n) + (r._sum.amountCents ?? 0n));
  for (const r of out) net.set(r.fromAccount, (net.get(r.fromAccount) ?? 0n) - (r._sum.amountCents ?? 0n));
  return new Map(
    items.map(({ campaign, plan }) => {
      const rows = byCampaign.get(campaign.id) ?? [];
      const roundNet = net.get(roundAccount(campaign.id)) ?? 0n;
      const money = moneyOf(campaign, plan, rows, roundNet);
      // owed - running = cholti investment-er lav (loss hole negative)
      return [campaign.id, { ...money, balanceCents: roundNet - (money.owedCents - money.runningCents) - money.debtCents }];
    }),
  );
}

function moneyOf(campaign: Pick<Campaign, 'reserveCents' | 'reserveRepaidCents'>, plan: string, running: RunningRow[], roundNetCents: bigint): RoundMoney {
  const runningCents = running.reduce((n, i) => n + i.amountCents, 0n);
  const profit = running.reduce((n, i) => n + roundProfitCents(i.amountCents, i.returnPercent ?? 0), 0n);
  const low = plan === 'low_risk';
  // High risk: loss pool theke round-e ashe, tai shudhu lav-er ongsho round theke lage
  const owedFromRound = low ? runningCents + profit : running.reduce((n, i) => {
    const p = roundProfitCents(i.amountCents, i.returnPercent ?? 0);
    return n + (p > 0n ? p : 0n);
  }, 0n);
  const cashCents = low ? runningCents + roundNetCents : roundNetCents;
  const short = owedFromRound - cashCents;
  const debt = campaign.reserveCents - campaign.reserveRepaidCents;
  const surplus = cashCents - owedFromRound;
  const releasable = low ? cashCents : surplus;
  return {
    runningCents,
    owedCents: runningCents + profit,
    roundNetCents,
    cashCents,
    shortCents: short > 0n ? short : 0n,
    releasableCents: releasable > 0n ? releasable : 0n,
    surplusCents: surplus > 0n ? surplus : 0n,
    debtCents: debt > 0n ? debt : 0n,
  };
}

/* ---------------------------------- payout --------------------------------- */

/**
 * Pay-er age: round-e ei investment-er jonno taka na thakle reserve theke ghatti (campaign-e dena).
 * Lock kora campaign row-er bhitore, payout claim-er AGE call koro (investment tokhono running).
 */
export async function coverShortfall(tx: Tx, i: ListedInvestment, f: Figures, campaign: Campaign, plan: string, now: Date) {
  const roundNet = await accountNet(tx, roundAccount(campaign.id));
  let need: bigint;
  if (plan === 'low_risk') {
    // Principal + round = hate thaka taka; ei investment-er payout tar theke
    const running = await tx.listedInvestment.aggregate({
      where: { campaignId: campaign.id, status: { in: [...RUNNING] } },
      _sum: { amountCents: true },
    });
    need = f.payoutCents - ((running._sum.amountCents ?? 0n) + roundNet);
  } else {
    need = f.profitCents > 0n ? f.profitCents - (roundNet > 0n ? roundNet : 0n) : 0n;
  }
  if (need <= 0n) return 0n;
  await post(tx, { investmentId: i.id, productId: i.productId, at: now }, [
    { type: 'round_shortfall', from: RESERVE, to: roundAccount(campaign.id), amountCents: need, note: 'The company had not paid enough back; the reserve fund paid it.' },
  ]);
  await tx.campaign.update({ where: { id: campaign.id }, data: { reserveCents: { increment: need } } });
  return need;
}

/**
 * Round payout-er ledger: principal pool theke, lav round theke, loss round-e (company-r).
 * Low risk-e principal company-te gechilo: ferot round-e ashe, pool tobu running principal-er soman thake.
 */
export function roundEntries(i: ListedInvestment, f: Figures, pool: string, available: string) {
  const round = roundAccount(i.campaignId);
  const loss = f.profitCents < 0n ? -f.profitCents : 0n;
  return [
    { type: 'payout_amount' as const, from: pool, to: available, amountCents: i.amountCents - loss },
    { type: 'round_return' as const, from: round, to: available, amountCents: f.profitCents > 0n ? f.profitCents : 0n },
    { type: 'round_loss' as const, from: pool, to: round, amountCents: loss },
  ];
}

/* ---------------------------------- invest --------------------------------- */

type RoundProduct = { plans: string[]; slotHours: number[]; slotRates: Prisma.JsonValue | null; slotTerms: Prisma.JsonValue | null; fixedReturnPercent: number | null };

/** Invest-er muhurte ki lock hobe: kokhon shesh, koto % */
export function roundTermsAt(
  p: RoundProduct,
  campaign: Pick<Campaign, 'payoutAt'>,
  plan: string,
  slotHours: number | null | undefined,
  now: Date,
): { maturesAt: Date; returnPercent: number; slotHours: number | null; lockDays: number; resultReason: string | null } {
  if (plan === 'low_risk') {
    if (!campaign.payoutAt || p.fixedReturnPercent === null) throw new ApiError(409, 'campaign_closed', 'This round is not ready for investment.');
    const days = Math.max(1, Math.ceil((campaign.payoutAt.getTime() - now.getTime()) / 86_400_000));
    return { maturesAt: campaign.payoutAt, returnPercent: p.fixedReturnPercent, slotHours: null, lockDays: days, resultReason: null };
  }
  const slot = Number(slotHours);
  const rate = slotRatesOf(p.slotRates)[slot as RoundSlot];
  if (!p.slotHours.includes(slot) || rate === undefined) throw validationError({ slotHours: 'Choose one of the open slots.' });
  // Karon-o lock: pore bodlaleo investor tar slot-er ashol karon dekhe
  const reason = slotTermsOf(p.slotTerms)[slot as RoundSlot]?.reason.trim() || null;
  return { maturesAt: new Date(now.getTime() + slot * 3_600_000), returnPercent: rate, slotHours: slot, lockDays: 0, resultReason: reason };
}

/* --------------------------------- tracking -------------------------------- */

const REPAID_TTL_SEC = 15;

/**
 * Low risk round-e company shob pawna ferot diyeche kina. Campaign proti REPAID_TTL_SEC cache: campaign-er
 * shob investor poll korleo cholti row (O(I_c)) 15s-e ekbar pora, tai mot O(I_c²) theke request proti O(1) amortized.
 * Row-e pora (SQL SUM na) karon lav protita row-e alada kate (`roundProfitCents`).
 */
async function companyRepaid(db: Tx | PrismaClient, campaign: Campaign): Promise<boolean> {
  const load = async () => {
    const money = await roundMoney(db, campaign, 'low_risk');
    return money.shortCents === 0n && money.owedCents > 0n;
  };
  return (await cacheGetOrSet(`round:repaid:${campaign.id}`, REPAID_TTL_SEC, load)).data;
}

export type StepState = 'done' | 'now' | 'next';
export type InvestmentStep = { key: string; label: string; at: string | null; state: StepState };

/**
 * Investor-er "amar taka ekhon kothay" (0016): shudhu dhap, kono admin ba company-r poriman na.
 * Low risk: invest -> funding bondho -> company-ke deya -> kaj -> company ferot -> payout.
 * High risk: invest -> slot cholche -> slot shesh -> payout.
 */
export async function investmentSteps(db: Tx | PrismaClient, i: ListedInvestment, campaign: Campaign, now: Date): Promise<InvestmentStep[]> {
  const iso = (d: Date | null) => (d ? d.toISOString() : null);
  const paid = i.status === 'paid_out';
  const t = now.getTime();
  const step = (key: string, label: string, at: Date | null, done: boolean, started: boolean): InvestmentStep => ({
    key, label, at: iso(at), state: done ? 'done' : started ? 'now' : 'next',
  });
  if (i.status === 'cancelled') {
    return [
      step('invested', 'You invested', i.createdAt, true, true),
      step('cancelled', 'You cancelled; the money is back in your wallet', i.cancelledAt, true, true),
    ];
  }
  if (i.plan === 'high_risk') {
    const ended = paid || i.maturesAt.getTime() <= t;
    return [
      step('invested', 'You invested', i.createdAt, true, true),
      step('slot', `Your ${i.slotHours ?? ''} hour slot is running`.replace('  ', ' '), i.createdAt, ended, true),
      step('slot_ended', 'Slot ended', i.maturesAt, ended, ended),
      step('payout', 'Paid to your wallet', i.paidOutAt ?? i.maturesAt, paid, ended),
    ];
  }
  const closed = campaign.status === 'closed' || campaign.status === 'completed' || campaign.endsAt.getTime() <= t;
  const sent = campaign.releasedCents > 0n;
  const workEnded = !!campaign.workEndsAt && campaign.workEndsAt.getTime() <= t;
  // Company-ke na pathano porjonto "ferot" hote pare na: tokhon kono query lage na
  const repaid = paid || (sent && (await companyRepaid(db, campaign)));
  return [
    step('invested', 'You invested', i.createdAt, true, true),
    step('funding_closed', 'Funding closed', campaign.endsAt, closed || paid, closed),
    step('sent', 'Money sent to the company', campaign.releasedAt, sent || paid, closed),
    step('working', 'The company is working with the money', campaign.workEndsAt, workEnded || paid, sent),
    step('repaid', 'The company paid the money back', null, repaid, workEnded),
    step('payout', 'Paid to your wallet', i.paidOutAt ?? campaign.payoutAt, paid, repaid || (!!campaign.payoutAt && campaign.payoutAt.getTime() <= t)),
  ];
}
