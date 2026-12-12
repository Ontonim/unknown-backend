/** Team-er niyom, database chhara (TEAM_FEATURE_PLAN.md, dhap 1). Test: rules.test.ts */
import type { TeamRole, TeamVisibility } from '@prisma/client';

/** Invite ar join request dutoi 24 ghonta */
export const JOIN_TTL_MS = 24 * 3_600_000;
export const LOGO_MAX_BYTES = 2 * 1024 * 1024;

/** 25 jon porjonto 1, 26-49 hole 2, 50+ hole 3 */
export function moderatorLimit(members: number): number {
  if (members >= 50) return 3;
  return members > 25 ? 2 : 1;
}

/** Address-e je shobdo app-er nijer */
const RESERVED = new Set([
  'admin', 'support', 'help', 'api', 'app', 'new', 'me', 'team', 'teams', 'join', 'invite', 'invites', 'settings',
  'check-slug', 'join-requests', 'search', 'leave', 'close', 'login', 'register', 'unisonex', 'official', 'staff',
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
export function moderatorsToDemote<M extends RankedMember>(members: M[]): M[] {
  const mods = members.filter((m) => m.role === 'moderator');
  const extra = mods.length - moderatorLimit(members.length);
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
