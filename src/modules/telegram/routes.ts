/** Wallet page-er "Telegram" ongsho (`/api/admin/treasury-wallets/telegram`): jora (2-step code) ar khola. */
import { Router } from 'express';
import { env } from '../../config/env';
import { audience, publish } from '../../lib/live';
import { prisma } from '../../lib/prisma';
import { record, stepUp } from '../staff/core';
import { ApiError, notFoundError } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { botUsername } from './bot';
import { linkOf, newLinkCode, unlink } from './links';

/** Ei admin-er Telegram: token ache kina, bot chalu kina, jora kina */
export async function telegramStatus(staffId: string) {
  const link = await linkOf(staffId);
  return { tokenSet: !!env.TELEGRAM_BOT_TOKEN, bot: botUsername(), linked: link && { username: link.username, linkedAt: link.linkedAt } };
}

export const telegramRouter = Router();

telegramRouter.post('/link', stepUp, async (req, res) => {
  const bot = botUsername();
  if (!bot) {
    throw new ApiError(409, 'telegram_off', env.TELEGRAM_BOT_TOKEN ? 'The Telegram bot is not answering yet. Check TELEGRAM_BOT_TOKEN, then try again.' : 'TELEGRAM_BOT_TOKEN is not set on the server. Create a bot with @BotFather first.');
  }
  const { code, expiresAt } = newLinkCode(req.staff!.id);
  res.json({ url: `https://t.me/${bot}?start=${code}`, expiresAt: iso(expiresAt) });
});

telegramRouter.delete('/link', async (req, res) => {
  if (!(await unlink(req.staff!.id))) throw notFoundError('Telegram is not connected.');
  await record(prisma, req, { action: 'telegram.disconnect', entity: 'StaffUser', entityId: req.staff!.id });
  publish([audience.staff], 'wallet');
  res.json(await telegramStatus(req.staff!.id));
});
