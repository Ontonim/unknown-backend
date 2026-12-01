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

export const spaceLeftCents = (c: CampaignTimes) => Math.max(0, c.targetCapCents - c.poolCents);
