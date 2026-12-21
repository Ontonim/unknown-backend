/**
 * Admin-er Telegram bot: notun withdraw request-er khobor, ar sekhan theke Confirm.
 *
 *  - Khobor: protita tick-e DB dekhe (hook na), tai request je server-ei ashuk, restart hok, kono-ta bad jay na.
 *    Koto-tuku janano hoyeche ta "telegram_wd:<id>" row-e; shesh obostha-y row muche jay.
 *  - Confirm: button -> bot 6 digit authenticator code chay -> thik hole dashboard-er ek-i approve (approveAndSend).
 *    Shudhu jora private chat. 5 bar bhul code = chat khule jay. Ek code dubar chole na.
 *  - Request-e investor-er naam, join, identity check, balance ar shesh deposit jay (admin cheyechen). Phone, email jay na.
 *  - Telegram bondho thakle withdraw atke na.
 *  - Long polling: localhost-eo chole. Ek token ek shomoye ek server-e.
 */
import type { CryptoWithdrawal } from '@prisma/client';
import { env } from '../../config/env';
import { logger } from '../../lib/logger';
import { prisma } from '../../lib/prisma';
import { audience, publish } from '../../lib/live';
import { centsToCoin, isChainNetwork } from '../chain/types';
import { adapterFor, chainOn } from '../chain';
import { chainScope } from '../chain/keys';
import { approveAndSend, payProblemOf, withdrawalReview } from '../investor-wallet/admin';
import { checkCode } from '../staff/auth';
import { mailAdmins } from '../staff/core';
import { ApiError } from '../vestora/core/errors';
import { tg, TelegramError, type TgUpdate } from './api';
import { activeLinks, redeemCode, staffOfChat, unlink } from './links';

const MARK = 'telegram_wd:';
const SWEEP_MS = 5_000;
const CODE_WAIT_MS = 3 * 60_000;
const MAX_WRONG = 5;
/** Telegram-er choto kaj (button muche fela, code delete): fail holeo asol kaj chole, kintu log thake */
const softFail = (what: string) => (err: unknown) => logger.warn({ err: err instanceof Error ? err.message : 'failed' }, what);

const waiting = new Map<number, { id: string; until: number }>(); // chat -> je withdraw-er code chaichi
const wrong = new Map<string, number>(); // staff -> bhul code
const lastCode = new Map<string, string>(); // staff -> shesh je code kaje legeche

const say = (chatId: number, text: string, extra: Record<string, unknown> = {}) =>
  tg<{ message_id: number }>('sendMessage', { chat_id: chatId, text, link_preview_options: { is_disabled: true }, ...extra });

/* --------------------------------- lekha ---------------------------------- */

const receive = (w: CryptoWithdrawal) => w.amountCents - w.feeCents - w.networkFeeCents;
const isTest = (w: CryptoWithdrawal) => !chainOn() || !isChainNetwork(w.network) || chainScope(w.network) !== 'mainnet';
const amountLine = (w: CryptoWithdrawal) => `${centsToCoin(receive(w))} ${w.asset} (${w.network})`;
const head = (w: CryptoWithdrawal) => `${w.reference}${isTest(w) ? ' [TESTNET]' : ''}`;

type Mark = { last: string; messages: { chat: number; id: number }[] };

/** Ei obostha-y ki janabo. text null = chup (kintu button shorbe) */
export function statusOf(w: CryptoWithdrawal): { key: string; text: string | null; final: boolean } {
  switch (w.state) {
    case 'approved':
      return w.chainNote ? { key: `approved:${w.chainNote}`, text: `Not sent: ${head(w)}\n${w.chainNote}`, final: false } : { key: 'approved', text: null, final: false };
    case 'on_hold':
      return { key: 'on_hold', text: `On hold: ${head(w)}`, final: false };
    case 'sent': {
      const url = w.txHash && isChainNetwork(w.network) ? `\n${adapterFor(w.network).explorerUrl(w.txHash)}` : '';
      return { key: 'sent', text: `Sent: ${head(w)}\n${amountLine(w)}${url}\nWaiting for the blockchain to confirm it.`, final: false };
    }
    case 'completed':
      return { key: 'completed', text: `Completed: ${head(w)}\n${amountLine(w)}`, final: true };
    case 'rejected':
    case 'failed':
    case 'expired':
      return { key: w.state, text: `${w.state === 'rejected' ? 'Rejected' : 'Not sent'}: ${head(w)}. The money is back with the investor.`, final: true };
    default:
      return { key: 'review', text: null, final: false };
  }
}

const usd = (cents: bigint) => `$${(Number(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (d: Date) => d.toLocaleDateString('en-GB', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short', year: 'numeric' });
const clock = (d: Date) => d.toLocaleTimeString('en-US', { timeZone: 'Asia/Dhaka', hour: 'numeric', minute: '2-digit' });
/** Naam investor nije lekhe: notun line ba lukano okkhor diye jeno nokol line banate na pare */
const oneLine = (s: string) => s.replace(/[\p{C}\p{Z}]+/gu, ' ').trim().slice(0, 60);
const KYC = { not_started: 'Not started', pending: 'Waiting for review', approved: 'Approved', rejected: 'Rejected' } as const;

/** Ke chaiche, tar koto ache, shesh kobe deposit korechilo */
async function investorLines(w: CryptoWithdrawal, name: string) {
  const [user, wallet, last] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: w.userId }, select: { username: true, createdAt: true, kycStatus: true } }),
    prisma.investorWallet.findUnique({ where: { userId: w.userId } }),
    prisma.walletTransaction.findFirst({ where: { userId: w.userId, type: 'deposit', status: 'completed' }, orderBy: { createdAt: 'desc' }, select: { amountCents: true, createdAt: true } }),
  ]);
  const invested = wallet ? wallet.lockedLowRiskCents + wallet.inHighRiskCents : 0n;
  // Pending-e ei withdraw-er taka-o ache: total = ei withdraw shoho
  const total = wallet ? wallet.availableCents + wallet.pendingCents + invested : 0n;
  return [
    `Name: ${oneLine(name)} (@${user.username})`,
    `Joined: ${day(user.createdAt)}`,
    `Identity check: ${KYC[user.kycStatus]}`,
    `Total balance: ${usd(total)}`,
    ...(invested > 0n ? [`In investments: ${usd(invested)}`] : []),
    `Withdrawing now: ${usd(w.amountCents)}`,
    `Left after this: ${usd(total - w.amountCents)}`,
    `Last deposit: ${last ? `${usd(last.amountCents)} on ${day(last.createdAt)}, ${clock(last.createdAt)}` : 'None'}`,
  ];
}

export async function requestMessage(w: CryptoWithdrawal) {
  const { flags, investor } = await withdrawalReview(w.id);
  const blocked = flags.some((f) => f.level === 'alert');
  const site = env.ADMIN_APP_URL.split(',')[0]!.trim();
  const lines = [
    `Withdrawal request ${head(w)}`,
    '',
    ...(await investorLines(w, investor.name)),
    '',
    `Send: ${amountLine(w)}`,
    `To: ${w.address}`,
    ...flags.map((f) => `Check: ${f.message}`),
    ...(blocked ? ['Confirm this one on the dashboard.'] : []),
    ...(site.startsWith('https://') ? [`${site.replace(/\/$/, '')}/withdrawals`] : []),
  ];
  return { text: lines.join('\n'), extra: blocked ? {} : { reply_markup: { inline_keyboard: [[{ text: 'Confirm', callback_data: `c:${w.id}` }]] } } };
}

/* --------------------------------- khobor --------------------------------- */

const saveMark = (id: string, m: Mark) => prisma.appSetting.updateMany({ where: { key: MARK + id }, data: { value: JSON.stringify(m) } });

/** Shobaike pathao; je koyjon-er kache gelo tader message. Keu na pele khali */
async function toAll(chats: number[], text: string, extra: Record<string, unknown> = {}) {
  const sent: Mark['messages'] = [];
  for (const chat of chats) {
    try {
      sent.push({ chat, id: (await say(chat, text, extra)).message_id });
    } catch (err) {
      logger.warn({ err: err instanceof Error ? err.message : 'failed' }, 'telegram message was not delivered');
    }
  }
  return sent;
}

let sweeping = false;
export async function sweep() {
  if (sweeping) return;
  sweeping = true;
  try {
    const chats = (await activeLinks()).map((l) => l.chatId);
    if (!chats.length) return;
    const marks = new Map((await prisma.appSetting.findMany({ where: { key: { startsWith: MARK } } })).map((r) => [r.key.slice(MARK.length), JSON.parse(r.value) as Mark]));
    // Dhora hoyechilo kintu pathanor age server bondho hoyeche: abar pathabo
    const lost = [...marks].filter(([, m]) => !m.messages.length).map(([id]) => id);
    if (lost.length) {
      await prisma.appSetting.deleteMany({ where: { key: { in: lost.map((id) => MARK + id) } } });
      for (const id of lost) marks.delete(id);
    }

    const fresh = await prisma.cryptoWithdrawal.findMany({
      where: { state: 'awaiting_review', confirmedAt: { not: null }, id: { notIn: [...marks.keys()] } },
      orderBy: { requestedAt: 'asc' },
      take: 10,
    });
    for (const w of fresh) {
      const claimed = await prisma.appSetting.createMany({ data: [{ key: MARK + w.id, value: JSON.stringify({ last: 'review', messages: [] }) }], skipDuplicates: true });
      if (claimed.count !== 1) continue;
      const m = await requestMessage(w);
      const messages = await toAll(chats, m.text, m.extra);
      // Keu pay ni: porer tick-e abar
      if (messages.length) await saveMark(w.id, { last: 'review', messages });
      else await prisma.appSetting.deleteMany({ where: { key: MARK + w.id } });
    }

    if (!marks.size) return;
    const rows = await prisma.cryptoWithdrawal.findMany({ where: { id: { in: [...marks.keys()] } } });
    for (const w of rows) {
      const mark = marks.get(w.id)!;
      const now = statusOf(w);
      if (now.key === mark.last) continue;
      let messages = mark.messages;
      if (now.key === 'review') {
        const m = await requestMessage(w); // hold theke ferot: abar button
        messages = await toAll(chats, m.text, m.extra);
        if (!messages.length) continue;
      } else {
        if (now.text && !(await toAll(chats, now.text)).length) continue;
        if (mark.last === 'review') {
          for (const x of mark.messages) await tg('editMessageReplyMarkup', { chat_id: x.chat, message_id: x.id, reply_markup: { inline_keyboard: [] } }).catch(softFail('telegram button clear failed'));
        }
      }
      if (now.final) await prisma.appSetting.deleteMany({ where: { key: MARK + w.id } });
      else await saveMark(w.id, { last: now.key, messages });
    }
  } finally {
    sweeping = false;
  }
}

/** Notun jora chat: ekhono opekkhay thaka request gula abar pathao */
async function forgetWaiting() {
  const rows = await prisma.appSetting.findMany({ where: { key: { startsWith: MARK } } });
  const open = rows.filter((r) => (JSON.parse(r.value) as Mark).last === 'review').map((r) => r.key);
  if (open.length) await prisma.appSetting.deleteMany({ where: { key: { in: open } } });
}

/* --------------------------------- confirm -------------------------------- */

const NOT_CONNECTED = 'This chat is not connected. Open the Wallet page on the admin dashboard and press Connect Telegram.';

async function askCode(chatId: number, id: string, now: number) {
  const w = await prisma.cryptoWithdrawal.findUnique({ where: { id } });
  if (!w || w.state !== 'awaiting_review') {
    waiting.delete(chatId);
    await say(chatId, 'This withdrawal is not waiting any more.');
    return;
  }
  // Code chaowar agei: payout wallet-e taka ar gas ache to
  const problem = await payProblemOf(id);
  if (problem) {
    waiting.delete(chatId);
    await say(chatId, `Can't send ${head(w)} yet. It is still waiting.\n${problem}`);
    return;
  }
  waiting.set(chatId, { id, until: now + CODE_WAIT_MS });
  await say(chatId, `Send ${amountLine(w)} to\n${w.address}\n\nThis can't be undone. To confirm ${head(w)}, type the 6-digit code from your authenticator app.`);
}

async function takeCode(chatId: number, messageId: number, code: string, now: number) {
  // Code chat-e pore thakuk na
  await tg('deleteMessage', { chat_id: chatId, message_id: messageId }).catch(softFail('telegram code delete failed'));
  const staff = await staffOfChat(chatId);
  if (!staff) return void (await say(chatId, NOT_CONNECTED));
  const ask = waiting.get(chatId);
  if (!ask || ask.until <= now) {
    waiting.delete(chatId);
    return void (await say(chatId, 'Press Confirm on a withdrawal first, then type the code.'));
  }
  if (lastCode.get(staff.id) === code) return void (await say(chatId, 'That code was already used. Wait for the next one in your app, then type it.'));
  if (!checkCode(staff, code)) {
    const n = (wrong.get(staff.id) ?? 0) + 1;
    wrong.set(staff.id, n);
    if (n < MAX_WRONG) return void (await say(chatId, `That code is wrong. Nothing was sent. ${MAX_WRONG - n} ${MAX_WRONG - n === 1 ? 'try' : 'tries'} left.`));
    wrong.delete(staff.id);
    waiting.delete(chatId);
    await unlink(staff.id);
    await say(chatId, 'Too many wrong codes. This chat is disconnected; connect it again from the dashboard.');
    await mailAdmins('Telegram was disconnected', `Five wrong codes were typed in the Telegram chat of ${staff.name}, so it was disconnected. Nothing was sent. If it wasn't you, check who has your phone.`);
    return;
  }
  wrong.delete(staff.id);
  waiting.delete(chatId);
  lastCode.set(staff.id, code);
  try {
    await approveAndSend(ask.id, { id: staff.id, name: staff.name, device: 'Telegram' });
    const w = await prisma.cryptoWithdrawal.findUnique({ where: { id: ask.id }, select: { userId: true } });
    publish([audience.staff, ...(w ? [audience.investor(w.userId)] : [])], 'withdrawals');
    await say(chatId, 'Confirmed. The result comes here in a moment.');
  } catch (err) {
    if (!(err instanceof ApiError)) {
      logger.error({ err, withdrawalId: ask.id }, 'telegram confirm failed');
      await say(chatId, 'Something went wrong. Open the Wallet page on the dashboard and check this withdrawal before you try again.');
      return;
    }
    await say(chatId, `Not confirmed, nothing was sent: ${err.message}`);
  }
  await sweep();
}

export async function handleUpdate(u: TgUpdate, now = Date.now()) {
  const cb = u.callback_query;
  if (cb) {
    await tg('answerCallbackQuery', { callback_query_id: cb.id }).catch(softFail('telegram callback answer failed'));
    const chat = cb.message?.chat;
    const id = /^c:([0-9a-f-]{36})$/.exec(cb.data ?? '')?.[1];
    if (!chat || chat.type !== 'private' || cb.from.id !== chat.id || !id) return;
    if (!(await staffOfChat(chat.id))) return void (await say(chat.id, NOT_CONNECTED));
    return askCode(chat.id, id, now);
  }
  const m = u.message;
  if (!m?.text || m.chat.type !== 'private' || m.from?.id !== m.chat.id) return;
  const text = m.text.trim();
  const start = /^\/start ([A-Za-z0-9]{16,64})$/.exec(text)?.[1];
  if (start) {
    const staff = await redeemCode(start, m.chat.id, m.from.username ?? null, now);
    if (!staff) return void (await say(m.chat.id, 'This link has expired. Press Connect Telegram on the dashboard again.'));
    await say(m.chat.id, `Connected. ${staff.name}, withdrawal requests will come here.`);
    publish([audience.staff], 'wallet');
    await forgetWaiting();
    return sweep();
  }
  if (/^\d{6}$/.test(text)) return takeCode(m.chat.id, m.message_id, text, now);
  await say(m.chat.id, (await staffOfChat(m.chat.id)) ? 'You are connected. Withdrawal requests come here; press Confirm on one to send it.' : NOT_CONNECTED);
}

/* ---------------------------------- chalu --------------------------------- */

let bot: string | null = null;
let stop: AbortController | null = null;
let timer: NodeJS.Timeout | null = null;

/** Bot chalu hole tar username (link-er jonno) */
export const botUsername = () => bot;
export const setBotForTest = (name: string | null) => void (bot = name);

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
  });

async function listen(signal: AbortSignal) {
  let offset = 0;
  while (!signal.aborted) {
    try {
      bot ??= (await tg<{ username: string }>('getMe', {}, { signal })).username;
      const updates = await tg<TgUpdate[]>('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] }, { timeoutMs: 35_000, signal });
      for (const u of updates) {
        offset = u.update_id + 1;
        await handleUpdate(u).catch((err) => logger.error({ err: err instanceof Error ? err.message : 'failed' }, 'telegram update failed'));
      }
    } catch (err) {
      if (signal.aborted) return;
      const code = err instanceof TelegramError ? err.code : 0;
      logger.warn({ reason: err instanceof Error ? err.message : 'failed' }, code === 409 ? 'another server is using this Telegram bot token' : code === 401 || code === 404 ? 'TELEGRAM_BOT_TOKEN is not right' : 'telegram is not reachable, trying again');
      await pause(code === 0 ? 5_000 : 30_000, signal);
    }
  }
}

export function startTelegram() {
  if (stop || !env.TELEGRAM_BOT_TOKEN) return;
  stop = new AbortController();
  void listen(stop.signal);
  timer = setInterval(() => void sweep().catch((err) => logger.warn({ err: err instanceof Error ? err.message : 'failed' }, 'telegram sweep failed')), SWEEP_MS);
  timer.unref();
}

export function stopTelegram() {
  stop?.abort();
  stop = null;
  if (timer) clearInterval(timer);
  timer = null;
}
