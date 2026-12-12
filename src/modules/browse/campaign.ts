/**
 * Campaign status (docs/admin/backend-docs/03-products-campaigns.md, "What the system does on its own").
 * Somoy ar pool dekhe porar shomoy-i hisab hoy, tai kono job-er opekkha nai.
 */
import type { CampaignStatus } from '@prisma/client';

export type CampaignTimes = {
  status: CampaignStatus;
  startsAt: number;
  endsAt: number;
  poolCents: number;
  targetCapCents: number;
};

export function effectiveStatus(c: CampaignTimes, now: number): CampaignStatus {
  if (c.status === 'completed' || c.status === 'closed') return c.status;
  if (c.endsAt <= now) return 'closed';
  if (c.status === 'scheduled' && c.startsAt > now) return 'scheduled';
  if (c.status === 'paused') return 'paused';
  return c.poolCents >= c.targetCapCents ? 'fully_funded' : 'live';
}

/** Investor list-e (endpoint 24) ei status gulo-i */
export const LISTED_STATUSES: CampaignStatus[] = ['live', 'paused', 'fully_funded'];

/**
 * Website-e dekhano (0016): coming soon (scheduled), live, ar funding shesh kintu payout baki ("closed", pool-e taka).
 * Shesh payout-er por (completed ba pool khali) list theke sore company page-er "Past rounds"-e jay.
 */
export function isShown(c: CampaignTimes, now: number) {
  const status = effectiveStatus(c, now);
  if (status === 'closed') return c.poolCents > 0;
  return status !== 'completed';
}

export const spaceLeftCents = (c: CampaignTimes) => Math.max(0, c.targetCapCents - c.poolCents);
