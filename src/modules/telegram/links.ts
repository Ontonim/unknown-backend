/**
 * Kon admin-er kon Telegram chat (`app_settings`, "telegram_link:<staffId>"). Jurte dashboard theke 10 minute-er,
 * ek bar-er link lage; link-er code memory-te (bot ar API ek-i process), server restart hole abar banate hoy.
 */
import { prisma } from '../../lib/prisma';
import { audit } from '../../lib/audit';
import { newToken, sha256 } from '../vestora/core/format';
import { mailAdmins } from '../staff/core';

const PREFIX = 'telegram_link:';
export const LINK_TTL_MS = 10 * 60_000;

export type TelegramLink = { staffId: string; chatId: number; username: string | null; linkedAt: string };

const codes = new Map<string, { staffId: string; expiresAt: number }>();

export function newLinkCode(staffId: string, now = Date.now()) {
  for (const [k, v] of codes) if (v.staffId === staffId || v.expiresAt <= now) codes.delete(k);
  const code = newToken().replace(/[^A-Za-z0-9]/g, '').slice(0, 32);
  codes.set(sha256(code), { staffId, expiresAt: now + LINK_TTL_MS });
  return { code, expiresAt: new Date(now + LINK_TTL_MS) };
}

const activeAdmin = (id: string) => prisma.staffUser.findFirst({ where: { id, kind: 'admin', status: 'active' } });

/** Link-er code diye chat jora. Na mille null */
export async function redeemCode(code: string, chatId: number, username: string | null, now = Date.now()) {
  const key = sha256(code);
  const found = codes.get(key);
  codes.delete(key);
  if (!found || found.expiresAt <= now) return null;
  // Duto ek shathe (2 → 1 RTT): link list staff-er upor nirbhor kore na
  const [staff, links] = await Promise.all([activeAdmin(found.staffId), allLinks()]);
  if (!staff) return null;
  const link: TelegramLink = { staffId: staff.id, chatId, username, linkedAt: new Date(now).toISOString() };
  const value = JSON.stringify(link);
  const others = links.filter((l) => l.chatId === chatId && l.staffId !== staff.id).map((l) => PREFIX + l.staffId);
  await prisma.$transaction(async (tx) => {
    if (others.length) await tx.appSetting.deleteMany({ where: { key: { in: others } } });
    await tx.appSetting.upsert({ where: { key: PREFIX + staff.id }, create: { key: PREFIX + staff.id, value }, update: { value } });
    await audit(tx, { actorId: staff.id, actorKind: 'admin', actorName: staff.name, action: 'telegram.connect', entity: 'StaffUser', entityId: staff.id, entityLabel: username ? `@${username}` : 'Telegram' });
  });
  await mailAdmins('Telegram was connected', `${staff.name} connected Telegram${username ? ` (@${username})` : ''}. It gets withdrawal requests and can confirm them with the authenticator code.\n\nIf this wasn't expected, disconnect it on the Wallet page.`);
  return staff;
}

export async function allLinks(): Promise<TelegramLink[]> {
  const rows = await prisma.appSetting.findMany({ where: { key: { startsWith: PREFIX } } });
  return rows.map((r) => JSON.parse(r.value) as TelegramLink);
}
/** Key = PREFIX + staffId, tai shob link na pore ek row (O(L) → O(1)) */
export async function linkOf(staffId: string): Promise<TelegramLink | null> {
  const row = await prisma.appSetting.findUnique({ where: { key: PREFIX + staffId } });
  return row ? (JSON.parse(row.value) as TelegramLink) : null;
}
export const unlink = async (staffId: string) => (await prisma.appSetting.deleteMany({ where: { key: PREFIX + staffId } })).count > 0;

/** Ei chat-er admin, ekhono chalu thakle */
export async function staffOfChat(chatId: number) {
  const link = (await allLinks()).find((l) => l.chatId === chatId);
  return link ? activeAdmin(link.staffId) : null;
}
/** Khobor jader jabe: shudhu ekhono chalu admin */
export async function activeLinks() {
  const links = await allLinks();
  if (!links.length) return [];
  const ok = new Set((await prisma.staffUser.findMany({ where: { id: { in: links.map((l) => l.staffId) }, kind: 'admin', status: 'active' }, select: { id: true } })).map((s) => s.id));
  return links.filter((l) => ok.has(l.staffId));
}
