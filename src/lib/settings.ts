/** Fee, rule ar emergency switch (admin docs 08, A108-A110). Rule ar emergency `app_settings`-e JSON. */
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { PAYOUT_FEE_PERCENT } from './payout';

type Db = Prisma.TransactionClient | typeof prisma;

export const DEFAULT_RULES = {
  cancelWindowMinutes: 15,
  addressCoolingOffHours: 0, // 0 = confirm korlei address chalu
  newAddressEveryHours: 4, // ek user ei koy ghontay ekta notun withdraw address
  dataLateAfterMinutes: 60,
  unusualValueFactor: 3,
  companyPaymentDueDays: 7,
  reserveAlertBelowCents: 1_000_000,
};
export type Rules = typeof DEFAULT_RULES;

export const DEFAULT_EMERGENCY = {
  pauseInvestments: false,
  pauseDeposits: false,
  pauseWithdrawals: false,
  platformNotice: null as string | null,
  changedBy: null as unknown,
  changedAt: null as string | null,
  reason: null as string | null,
};
export type Emergency = typeof DEFAULT_EMERGENCY;

async function read<T>(db: Db, key: string, fallback: T): Promise<T> {
  const row = await db.appSetting.findUnique({ where: { key } });
  return row ? { ...fallback, ...(JSON.parse(row.value) as Partial<T>) } : fallback;
}
const write = (db: Db, key: string, value: unknown) => {
  const json = JSON.stringify(value);
  return db.appSetting.upsert({ where: { key }, create: { key, value: json }, update: { value: json } });
};

export const getRules = (db: Db = prisma) => read<Rules>(db, 'rules', DEFAULT_RULES);
export const saveRules = (db: Db, rules: Rules) => write(db, 'rules', rules);
export const getEmergency = (db: Db = prisma) => read<Emergency>(db, 'emergency', DEFAULT_EMERGENCY);
export const saveEmergency = (db: Db, state: Emergency) => write(db, 'emergency', state);

/** `at` shomoye je fee cholche. Kono row na thakle launch-er 2.5% */
export async function feesAt(at: Date, db: Db = prisma) {
  const row = await db.feeSetting.findFirst({ where: { effectiveFrom: { lte: at } }, orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }] });
  return {
    transactionFeePercent: row?.transactionFeePercent ?? PAYOUT_FEE_PERCENT,
    withdrawalFeePercent: row?.withdrawalFeePercent ?? PAYOUT_FEE_PERCENT,
  };
}
