/**
 * Platform ledger (admin docs 09): prottek taka ek account theke arekta-y. Wallet bodlanor ek-i `tx`-e likhte hobe.
 * Ekhane investment ar payout-er entry; deposit/withdraw-er history `wallet_transactions`-e (Phase 5).
 */
import type { Prisma } from '@prisma/client';

export const AVAILABLE = 'investor_available';
export const RESERVE = 'reserve_fund';
export const REVENUE = 'platform_revenue';
export const PENDING = 'investor_pending';
export const OUTSIDE = 'outside';
/** Admin-er hate lekha khoroch (server, beton, marketing): platform theke ber hoye jay */
export const EXPENSES = 'expenses';
export const companyAccount = (companyId: string) => `company:${companyId}`;
export const poolAccount = (productId: string) => `product_pool:${productId}`;

export type LedgerType =
  | 'invest'
  | 'invest_cancel'
  | 'payout_amount'
  | 'payout_profit'
  | 'payout_loss'
  | 'transaction_fee'
  | 'low_risk_protection'
  | 'settlement'
  | 'not_recovered'
  | 'deposit'
  | 'deposit_reversal'
  | 'withdrawal_hold'
  | 'withdrawal_sent'
  | 'withdrawal_release'
  | 'withdrawal_fee'
  | 'withdrawal_fee_waived' // 0022: team benefit, amount 0, memoCents = maaf
  | 'team_reward' // 0023: reserve_fund -> investor_available, admin approve-er por
  | 'team_commission' // 0025: reserve_fund -> investor_available, je anlo ba leader
  | 'network_fee'
  | 'adjustment'
  // Funding round (admin docs 09, "Round money")
  | 'round_release'
  | 'round_repayment'
  | 'round_return'
  | 'round_loss'
  | 'round_shortfall'
  | 'round_debt_repaid';

type Entry = {
  type: LedgerType;
  from: string;
  to: string;
  amountCents: bigint;
  /** 0 cent-er entry-te platform-er khoroch dekhate */
  memoCents?: bigint;
  note?: string;
};
type About = { userId?: string; investmentId?: string; productId?: string; at?: Date; actorId?: string | null; reference?: string };

/** 0 poriman-er entry bad, jodi na memo thake */
export async function post(tx: Prisma.TransactionClient, about: About, entries: Entry[]) {
  await postMany(tx, [{ about, entries }]);
}

/** Onek kaj-er entry (protita-r nijer user/reference) ek query-te. O(E). */
export async function postMany(tx: Prisma.TransactionClient, items: { about: About; entries: Entry[] }[]) {
  const data = items.flatMap(({ about, entries }) =>
    entries
      .filter((e) => e.amountCents > 0n || (e.memoCents ?? 0n) > 0n)
      .map(({ from, to, ...e }) => ({ ...about, ...e, fromAccount: from, toAccount: to })),
  );
  if (!data.length) return;
  await tx.platformLedgerEntry.createMany({ data });
}
