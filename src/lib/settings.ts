/** Fee, rule ar emergency switch (admin docs 08, A108-A110). Rule ar emergency `app_settings`-e JSON. */
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { cacheDel, cacheGetOrSet } from './cache';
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

/**
 * Setting khub kom bodlay, kintu invest/deposit/withdraw/`/me`-e protibar pora hoy: SETTINGS_TTL_SEC cache.
 * Shudhu `prisma` diye porle cache; transaction-er `tx` diye porle shobshomoy DB (save-er "before" thik thake).
 * Admin save korle transaction commit-er POR `forgetSettings()` (modules/staff/settings).
 */
const SETTINGS_TTL_SEC = 30;
const settingKey = (key: string) => `settings:${key}`;
const FEES_KEY = 'settings:fees';

async function read<T>(db: Db, key: string, fallback: T): Promise<T> {
  const load = async () => {
    const row = await db.appSetting.findUnique({ where: { key } });
    return row ? { ...fallback, ...(JSON.parse(row.value) as Partial<T>) } : fallback;
  };
  if (db !== prisma) return load();
  return (await cacheGetOrSet(settingKey(key), SETTINGS_TTL_SEC, load)).data;
}

export const forgetSettings = () => cacheDel(settingKey('rules'), settingKey('team_rules'), settingKey('emergency'), FEES_KEY);
const write = (db: Db, key: string, value: unknown) => {
  const json = JSON.stringify(value);
  return db.appSetting.upsert({ where: { key }, create: { key, value: json }, update: { value: json } });
};

/**
 * Investor team cycle-er niyom (TEAM_FEATURE_PLAN.md §6, §7, §11). `app_settings.team_rules`-e JSON.
 * Admin bodlay Settings -> Team rules (PUT /api/admin/settings/team-rules); row na thakle ei default.
 * Notun cycle shuru-r shomoy target, minimum ar reward bhag lock hoy, tai bodlale shudhu porer cycle theke khate.
 */
export const DEFAULT_TEAM_RULES = {
  minMembersForCycle: 5,
  perMemberTargetCents: 100_000, // $1,000
  minShareRatio: 0.5, // shoman bhager 50%
  weightFullHours: 720, // 30 din lock = puro obodan
  progressAlertPercent: 80,
  remindEveryHours: 24,
  // Shubidha (§10): "active member" = KYC, account chalu, gato activeDays-e activeMinCents invest
  activeMinCents: 5_000, // $50
  activeDays: 30,
  earlyAccessMin: 5,
  earlyAccessHours: 4,
  feeWaiverMin: 10,
  activeRecheckMinutes: 10, // 30 diner janala shore, tai job abar gone
  // Dhap 4 (§8.2): [cycle member, target-er bhag]. 5-9 jon 1%, 10-24 1.25%, 25-49 1.5%, 50+ 2%
  rewardTiers: [[5, 0.01], [10, 0.0125], [25, 0.015], [50, 0.02]] as [number, number][],
  // Dhap 1 (§4): [member, moderator]. 25 porjonto 1, 26+ 2, 50+ 3
  moderatorTiers: [[1, 1], [26, 2], [50, 3]] as [number, number][],
  inviteExpiryHours: 24,
  requestExpiryHours: 24,
  // TEAM_COMMISSION_PLAN.md: default-e BONDHO. Chalu korle shudhu tarpor asha manush-er "je anlo" lekha hoy.
  // Member-er protita labh (fee-r age) theke, reserve fund theke: je anlo recruiterPercent, leader leaderPercent
  commissionEnabled: false,
  recruiterPercent: 5,
  leaderPercent: 2,
  milestonesEnabled: false,
  milestones: { '10': 0, '25': 0, '50': 0 } as Record<string, number>, // prothombar X active member: leader-er bonus (cent)
};
export type TeamRules = typeof DEFAULT_TEAM_RULES;

export const getRules = (db: Db = prisma) => read<Rules>(db, 'rules', DEFAULT_RULES);
/** Shudhu jana field: purono (bad deya) field, jemon recruitCents, fele dey */
const knownTeamRules = (r: TeamRules): TeamRules =>
  Object.fromEntries(Object.keys(DEFAULT_TEAM_RULES).map((k) => [k, r[k as keyof TeamRules]])) as TeamRules;
export const getTeamRules = async (db: Db = prisma) => knownTeamRules(await read<TeamRules>(db, 'team_rules', DEFAULT_TEAM_RULES));
export const saveTeamRules = (db: Db, rules: TeamRules) => write(db, 'team_rules', knownTeamRules(rules));
export const saveRules = (db: Db, rules: Rules) => write(db, 'rules', rules);
export const getEmergency = (db: Db = prisma) => read<Emergency>(db, 'emergency', DEFAULT_EMERGENCY);
export const saveEmergency = (db: Db, state: Emergency) => write(db, 'emergency', state);

type FeeRow = { effectiveFrom: number; transactionFeePercent: number; withdrawalFeePercent: number };

/** Shob fee row (admin-er bodol, kayekta matro), notun theke purono. Cache-e JSON, tai shomoy ms-e */
async function feeRows(): Promise<FeeRow[]> {
  const load = async () =>
    (
      await prisma.feeSetting.findMany({
        orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }],
        select: { effectiveFrom: true, transactionFeePercent: true, withdrawalFeePercent: true },
      })
    ).map((r) => ({ ...r, effectiveFrom: r.effectiveFrom.getTime() }));
  return (await cacheGetOrSet(FEES_KEY, SETTINGS_TTL_SEC, load)).data;
}

/** `at` shomoye je fee cholche. Kono row na thakle launch-er 2.5%. Cache theke O(F), F = fee row (kayekta) */
export async function feesAt(at: Date, db: Db = prisma) {
  const row =
    db === prisma
      ? (await feeRows()).find((r) => r.effectiveFrom <= at.getTime())
      : await db.feeSetting.findFirst({ where: { effectiveFrom: { lte: at } }, orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }] });
  return {
    transactionFeePercent: row?.transactionFeePercent ?? PAYOUT_FEE_PERCENT,
    withdrawalFeePercent: row?.withdrawalFeePercent ?? PAYOUT_FEE_PERCENT,
  };
}
