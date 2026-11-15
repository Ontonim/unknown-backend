import { emit } from './realtime';

/**
 * Business event gulo (DB commit hoyar PORE call koro).
 * Client ei event pele related data refresh kore ar `message` thakle toast dekhay.
 *   toUser   -> shudhu oi user (wallet, investment, deposit, company...)
 *   toStaff  -> shob ADMIN + MODERATOR (queue, dashboard)
 *   toMarket -> login kora shobai (product raised/status)
 *   toAll    -> shobai: shob data refresh (demo clock egiye gele)
 */
export type Level = 'success' | 'info' | 'warning' | 'error';
export type RtPayload = { type: string; message?: string; level?: Level; productId?: string; at: number };

const payload = (type: string, message?: string, level: Level = 'info', productId?: string): RtPayload => ({
  type,
  ...(message ? { message } : {}),
  level,
  ...(productId ? { productId } : {}),
  at: Date.now(),
});

export const toUser = (userId: string, type: string, message?: string, level?: Level, productId?: string) =>
  emit(`user:${userId}`, 'user', payload(type, message, level, productId));

export const toStaff = (type: string, message?: string, level?: Level, productId?: string) =>
  emit('staff', 'staff', payload(type, message, level, productId));

export const toMarket = (type: string, productId?: string) => emit('market', 'market', payload(type, undefined, 'info', productId));

export const toAll = (type: string) => emit('market', 'all', payload(type));

export const taka = (poisha: bigint) => `৳${(Number(poisha) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
