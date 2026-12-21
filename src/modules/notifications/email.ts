/**
 * Email (doc 08, endpoint 53). DEMO: account-e email nai ar provider thik hoyni, tai "kake ki email jeto" server log-e.
 * Asol provider ar email field asle shudhu `sendEmail` (vestora/core/notify.ts) ar `addressOf` bodlate hobe.
 * Production-e kichu kora hoy na.
 */
import { actingFor } from '../../lib/actAs';
import { prisma } from '../../lib/prisma';
import { env } from '../../config/env';
import { logger } from '../../lib/logger';
import { sendEmailSafely } from '../vestora/core/notify';
import type { NotificationType } from './service';

type Switch = 'investments' | 'wallet' | 'watchlist' | 'companyUpdates';

/** Switch-er naam, ba 'always' (security, identity check), ba null = email nai */
export const EMAIL_RULE: Record<NotificationType, Switch | 'always' | null> = {
  payout: 'investments',
  renewed: 'investments',
  unlocked: 'investments',
  renew_skipped: 'investments', // docs-e bola nai: investment-er khobor
  deposit_received: 'wallet',
  withdrawal_sent: 'wallet',
  withdrawal_rejected: 'wallet',
  closing_soon: 'watchlist',
  campaign_resumed: 'watchlist', // docs-e bola nai: watch kora product
  company_update: 'companyUpdates',
  kyc_approved: 'always',
  kyc_rejected: 'always',
  new_device: 'always',
  platform_message: null, // docs-e bola nai
  // Funding round (0016): shudhu app-er bhitore, email na
  invested: null,
  funding_closed: null,
  product_live: null,
  // Investor team: shudhu app-er bhitore
  team_invite: null,
  team_join_request: null,
  team_request_approved: null,
  team_request_rejected: null,
  team_removed: null,
  team_role_changed: null,
  team_leader_changed: null,
  team_closed: null,
  team_reminder: null,
  team_behind_alert: null,
  team_progress: null,
  team_cycle_completed: null,
  team_rank_changed: null,
  team_benefit_unlocked: null,
  team_benefit_lost: null,
  team_early_access: null,
  team_reward_paid: null,
  team_reward_rejected: null,
  team_commission: null,
  team_referrer_moved: null,
  team_recruit_reward: null,
};

const enabled = () => env.NODE_ENV !== 'production';
const addressOf = (username: string) => `${username} (account-e email nai)`;

/** Password bodol, two-step on/off: shobsomoy jay */
export async function sendSecurityEmail(userId: string, subject: string, text: string): Promise<void> {
  if (!enabled() || actingFor(userId)) return;
  try {
    const { username } = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { username: true } });
    sendEmailSafely({ to: addressOf(username), subject, text });
  } catch (err) {
    logger.error({ err }, 'security email failed'); // email-er jonno asol kaj fail kore na
  }
}

/**
 * Notun notification-er email (scheduler theke). Prottek-ta ekbar: `emailedAt` claim, tai dui server-eo dubar na.
 * 24 ghontar purono gulo bad. Koyta "pathano" holo ferot dey.
 */
export async function sendPendingEmails(): Promise<number> {
  if (!enabled()) return 0;
  const rows = await prisma.notification.findMany({
    where: { emailedAt: null, createdAt: { gt: new Date(Date.now() - 86_400_000) } },
    include: { user: { select: { username: true, notificationSettings: true } } },
    orderBy: { createdAt: 'asc' },
    take: 200,
  });
  if (!rows.length) return 0;
  // Ek query-te claim: shudhu je gulo ei server pelo shegula ferot ashe (onno server age nile bad)
  const claimed = await prisma.notification.updateManyAndReturn({
    where: { id: { in: rows.map((n) => n.id) }, emailedAt: null },
    data: { emailedAt: new Date() },
    select: { id: true },
  });
  const mine = new Set(claimed.map((c) => c.id));
  let sent = 0;
  for (const n of rows) {
    if (!mine.has(n.id)) continue;
    const rule = EMAIL_RULE[n.type as NotificationType];
    if (!rule || (rule !== 'always' && n.user.notificationSettings?.[rule] === false)) continue;
    sendEmailSafely({ to: addressOf(n.user.username), subject: n.title, text: n.body });
    sent++;
  }
  return sent;
}
