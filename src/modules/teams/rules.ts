/** Team-er niyom, database chhara (TEAM_FEATURE_PLAN.md, dhap 1). Test: rules.test.ts */
import type { TeamRole, TeamVisibility } from '@prisma/client';

export const LOGO_MAX_BYTES = 2 * 1024 * 1024;

export type Tiers = readonly (readonly [number, number])[];
/** Default (Team rules-e bodlano jay): 25 jon porjonto 1, 26-49 hole 2, 50+ hole 3 */
export const MODERATOR_TIERS: Tiers = [[1, 1], [26, 2], [50, 3]];

/** [kompokkhe, man] tier-e: je shesh tier-e pouchheche tar man, kono tier-e na hole 0 */
export function tierValue(n: number, tiers: Tiers): number {
  let v = 0;
  for (const [from, value] of [...tiers].sort((a, b) => a[0] - b[0])) if (n >= from) v = value;
  return v;
}

export function moderatorLimit(members: number, tiers: Tiers = MODERATOR_TIERS): number {
  return tierValue(members, tiers);
}

/** Address-e je shobdo app-er nijer */
const RESERVED = new Set([
  'admin', 'support', 'help', 'api', 'app', 'new', 'me', 'team', 'teams', 'join', 'invite', 'invites', 'settings',
  'check-slug', 'join-requests', 'search', 'leave', 'close', 'login', 'register', 'unisonex', 'official', 'staff',
  // dhap 2 theke /api/teams/<eta> nijer address
  'leaderboard', 'credit-preview', 'rewards', 'recruits', 'benefits', 'notification-settings',
]);
export const isReservedSlug = (slug: string) => RESERVED.has(slug);
/** 3-30 akkhor, shuru ar shesh letter ba number */
export const SLUG = /^[a-z0-9][a-z0-9_-]{1,28}[a-z0-9]$/;

export type RankedMember = { userId: string; role: TeamRole; joinedAt: Date; promotedAt: Date | null };

const byTime = (a: Date, b: Date, x: string, y: string) => a.getTime() - b.getTime() || (x < y ? -1 : 1);

/** Leader gele ke: shobcheye purono moderator, na thakle shobcheye age join kora member */
export function pickSuccessor<M extends RankedMember>(members: M[]): M | null {
  const mods = members.filter((m) => m.role === 'moderator');
  if (mods.length) return [...mods].sort((a, b) => byTime(a.promotedAt ?? a.joinedAt, b.promotedAt ?? b.joinedAt, a.userId, b.userId))[0]!;
  const rest = members.filter((m) => m.role === 'member');
  return [...rest].sort((a, b) => byTime(a.joinedAt, b.joinedAt, a.userId, b.userId))[0] ?? null;
}

/** Team chhoto hole shima-r beshi moderator: sobar sheshe jara hoyeche */
export function moderatorsToDemote<M extends RankedMember>(members: M[], tiers: Tiers = MODERATOR_TIERS): M[] {
  const mods = members.filter((m) => m.role === 'moderator');
  const extra = mods.length - moderatorLimit(members.length, tiers);
  if (extra <= 0) return [];
  return [...mods].sort((a, b) => byTime(b.promotedAt ?? b.joinedAt, a.promotedAt ?? a.joinedAt, b.userId, a.userId)).slice(0, extra);
}

export const canManage = (role: TeamRole | null) => role === 'leader' || role === 'moderator';

/** Leader shobaike, moderator shudhu sadharon member-ke */
export function canRemove(actor: TeamRole | null, target: TeamRole): boolean {
  if (target === 'leader') return false;
  return actor === 'leader' || (actor === 'moderator' && target === 'member');
}

/** Member list-e ke kake dekhbe. null = list dekhano jabe na (shudhu songkhya) */
export function visibleMembers<M extends { userId: string; role: TeamRole }>(
  members: M[],
  viewer: { userId: string; role: TeamRole | null },
  visibility: TeamVisibility,
): M[] | null {
  if (canManage(viewer.role) || visibility === 'public') return members;
  if (!viewer.role) return null;
  if (visibility === 'members') return members;
  return members.filter((m) => m.userId === viewer.userId || m.role === 'leader');
}

/* ------------------------------ cycle (dhap 2) ------------------------------ */

const HOUR_MS = 3_600_000;

/**
 * Gona obodan (§7.2) = amount x (lock ghonta / fullHours), shorbochcho amount. Cent-e niche round.
 * Lock = maturesAt - createdAt. Ek-i taka ghuriye bar bar cycle puron kora jay na.
 */
export function teamCredit(amountCents: bigint, lockMs: number, fullHours: number): bigint {
  if (amountCents <= 0n || !(lockMs > 0)) return 0n;
  const full = BigInt(Math.round(fullHours * HOUR_MS));
  const lock = BigInt(Math.round(lockMs));
  if (full <= 0n || lock >= full) return amountCents;
  return (amountCents * lock) / full;
}

/** Cycle shuru-r muhurte target ar minimum (§6.2); cycle cholar shomoy bodlay na */
export function cycleTerms(members: number, r: { perMemberTargetCents: number; minShareRatio: number }) {
  const per = Math.round(r.perMemberTargetCents);
  return { targetCents: BigInt(per) * BigInt(members), minimumCents: BigInt(Math.round(per * r.minShareRatio)) };
}

/** Target-er koto %, 2 dosomik porjonto, niche round (dollar na dekhiye) */
export const percentOf = (part: bigint, whole: bigint): number => (whole > 0n && part > 0n ? Number((part * 10_000n) / whole) / 100 : 0);

/** Minimum-e pouchhate target-er aro koto % lagbe, upore round. 0 = puron */
export function needPercent(contributed: bigint, minimum: bigint, target: bigint): number {
  const gap = minimum - contributed;
  if (gap <= 0n || target <= 0n) return 0;
  return Number((gap * 10_000n + target - 1n) / target) / 100;
}

export type CycleSeat = { userId: string; required: boolean; contributedCents: bigint; leftAt: Date | null };

/**
 * Cycle puron (§8.1): mot >= target, team-e thaka protita shuru-r member nijer minimum puron,
 * ar team-e kompokkhe minMembers jon. Kom hole cycle theme thake (running = false).
 */
export function cycleState(
  c: { targetCents: bigint; minimumCents: bigint; totalCents: bigint },
  seats: CycleSeat[],
  teamMembers: number,
  minMembers: number,
) {
  const behind = seats.filter((s) => !s.leftAt && s.required && s.contributedCents < c.minimumCents);
  const reached = c.totalCents >= c.targetCents;
  const running = teamMembers >= minMembers;
  return { behind, reached, running, complete: reached && running && behind.length === 0 };
}

/** Leaderboard-er top list-e ke dhuklo ar ke ber holo */
export function topChanges(before: string[], after: string[]) {
  const was = new Set(before);
  const now = new Set(after);
  return { entered: after.filter((id) => !was.has(id)), left: before.filter((id) => !now.has(id)) };
}

/* ---------------------------- shubidha (dhap 3) ---------------------------- */

type BenefitRules = { feeWaiverMin: number };

/** 0: kichu na, 2: withdraw fee maaf (10+ active). 1 chhilo early access: bad (2026-12), ar lekha hoy na */
export const benefitLevel = (active: number, r: BenefitRules): 0 | 2 => (active >= r.feeWaiverMin ? 2 : 0);

export const benefitsFor = (active: number, r: BenefitRules) => ({ feeWaiver: active >= r.feeWaiverMin });

/* ---------------------------- reward (dhap 4) ---------------------------- */

/** Cycle member onujayi target-er bhag (§8.2): tier [shuru member, bhag], beshi member-er tier jitbe */
export function rewardRate(members: number, tiers: Tiers): number {
  return tierValue(members, tiers);
}

/** Reward = target x bhag, cent-e niche */
export function rewardAmount(targetCents: bigint, rate: number): bigint {
  if (rate <= 0) return 0n;
  // 1e6 diye gun kore BigInt-e: 1.25% er moto bhag-e float bhul hoy na
  return (targetCents * BigInt(Math.round(rate * 1_000_000))) / 1_000_000n;
}

export type RewardSeat = { userId: string; contributedCents: bigint };
export type RewardSplit = { userId: string; amountCents: bigint; sharePercent: number; contributedCents: bigint };

/**
 * Protyeker bhag = reward x (tar obodan / mot obodan), cent-e niche (§8.3).
 * Baki cent shobcheye beshi obodan-wala pay (shoman hole je age list-e). Obodan 0 hole bhag nai.
 */
export function splitReward(totalCents: bigint, seats: RewardSeat[]): RewardSplit[] {
  const giving = seats.filter((s) => s.contributedCents > 0n);
  const whole = giving.reduce((n, s) => n + s.contributedCents, 0n);
  if (!giving.length || whole === 0n || totalCents <= 0n) return [];
  const out = giving.map((s) => ({
    userId: s.userId,
    amountCents: (totalCents * s.contributedCents) / whole,
    sharePercent: percentOf(s.contributedCents, whole),
    contributedCents: s.contributedCents,
  }));
  const left = totalCents - out.reduce((n, s) => n + s.amountCents, 0n);
  let top = 0;
  for (let i = 1; i < out.length; i++) if (out[i]!.contributedCents > out[top]!.contributedCents) top = i;
  out[top]!.amountCents += left;
  return out;
}

/* ------------------------- commission (TEAM_COMMISSION_PLAN.md) ------------------------- */

/**
 * Leader commission shudhu jokhon member je team theke invest korechhe, payout porjonto ektana shei team-e.
 * Chhere abar fire ashle joinedAt notun, tai purono investment bad. Dui shomoy-i clockNow() theke.
 */
export function stayedInTeam(member: { teamId: string; joinedAt: Date } | null, inv: { teamId: string | null; investedAt: Date }): boolean {
  return !!member && member.teamId === inv.teamId && member.joinedAt.getTime() <= inv.investedAt.getTime();
}

export type CommissionKind = 'recruiter' | 'leader';
export type CommissionInput = {
  investorId: string;
  profitCents: bigint; // fee kata-r ager labh
  recruiterId: string | null; // je anlo (account chalu na hole null)
  leaderId: string | null; // je team theke invest, member ekhono ektana shekhane thakle tar ekhonkar leader (na hole null)
  recruiterPercent: number;
  leaderPercent: number;
};
export type CommissionShare = { kind: CommissionKind; userId: string; percent: number; amountCents: bigint };

/** % (2 dosomik porjonto) diye cent-e niche */
export const commissionAmount = (profitCents: bigint, percent: number): bigint =>
  profitCents > 0n && percent > 0 ? (profitCents * BigInt(Math.round(percent * 100))) / 10_000n : 0n;

/**
 * Ke koto pabe. Labh na thakle keu na. Nijer labh-e nije na.
 * Leader nijei je anlo hole ekta-i pay: boro % (§8-er ga).
 */
export function commissionsFor(c: CommissionInput): CommissionShare[] {
  if (c.profitCents <= 0n) return [];
  const recruiter = c.recruiterId && c.recruiterId !== c.investorId ? c.recruiterId : null;
  const leader = c.leaderId && c.leaderId !== c.investorId ? c.leaderId : null;
  const out: CommissionShare[] = [];
  if (recruiter && recruiter === leader) {
    const kind: CommissionKind = c.recruiterPercent >= c.leaderPercent ? 'recruiter' : 'leader';
    const percent = Math.max(c.recruiterPercent, c.leaderPercent);
    out.push({ kind, userId: recruiter, percent, amountCents: commissionAmount(c.profitCents, percent) });
  } else {
    if (recruiter) out.push({ kind: 'recruiter', userId: recruiter, percent: c.recruiterPercent, amountCents: commissionAmount(c.profitCents, c.recruiterPercent) });
    if (leader) out.push({ kind: 'leader', userId: leader, percent: c.leaderPercent, amountCents: commissionAmount(c.profitCents, c.leaderPercent) });
  }
  return out.filter((x) => x.amountCents > 0n);
}
