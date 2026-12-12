/**
 * Investor notification (docs/backend-docs/08-notifications-account.md). List/read `routes.ts`, email switch `modules/account`,
 * email (demo) `email.ts`. KYC (Phase 3), wallet (5), payout (7) eta diyei pathay.
 */
import type { Notification, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { iso } from '../vestora/core/format';
import { actingFor } from '../../lib/actAs';

export const NOTIFICATION_TYPES = [
  'kyc_approved',
  'kyc_rejected',
  'deposit_received',
  'payout',
  'renewed',
  'unlocked',
  'withdrawal_sent',
  'withdrawal_rejected',
  'closing_soon',
  'company_update',
  'new_device',
  'campaign_resumed',
  'renew_skipped',
  'platform_message',
  // Funding round (0016)
  'invested',
  'funding_closed',
  'product_live',
  // Investor team (0020)
  'team_invite',
  'team_join_request',
  'team_request_approved',
  'team_request_rejected',
  'team_removed',
  'team_role_changed',
  'team_leader_changed',
  'team_closed',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/** Tap korle app kon screen khulbe */
export type NotificationLink = { kind: 'product' | 'investment' | 'transaction' | 'team'; id: string } | { kind: 'kyc' | 'security' | 'none' };

/** Doc 08: link id = letter, number, _ - . , max 100. Onno kichu hole app "none" dhore */
export const LINK_ID = /^[A-Za-z0-9_.-]{1,100}$/;

export type NewNotification = { userId: string; type: NotificationType; title: string; body?: string; link?: NotificationLink };

/** Shesh na howa shobdo kete na: "..." diye (doc 09: title 60, body 140) */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 3);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}...`;
}

/** DB row: length ar link-er niyom ek jaygay */
export function notificationRow(n: NewNotification) {
  const link = n.link ?? { kind: 'none' as const };
  const linkId = 'id' in link ? link.id : null;
  const usable = linkId === null || LINK_ID.test(linkId);
  return {
    userId: n.userId,
    type: n.type,
    title: clip(n.title, 60),
    body: clip(n.body ?? '', 140),
    linkKind: usable ? link.kind : 'none',
    linkId: usable ? linkId : null,
  };
}

/** `db` hishebe transaction dile notification oi change-er sathei commit hoy */
export const notify = async (db: Prisma.TransactionClient | typeof prisma, n: NewNotification) => {
  if (actingFor(n.userId)) return null; // act-as-er kaj investor jane na
  return db.notification.create({ data: notificationRow(n) });
};

/** 51-er shape */
export const toNotification = (n: Notification) => ({
  id: n.id,
  type: n.type,
  title: n.title,
  body: n.body,
  createdAt: iso(n.createdAt),
  readAt: n.readAt && iso(n.readAt),
  link: n.linkId === null ? { kind: n.linkKind } : { kind: n.linkKind, id: n.linkId },
});

export const unreadCount = (userId: string) => prisma.notification.count({ where: { userId, readAt: null } });
