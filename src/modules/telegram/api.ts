/** Telegram Bot API. Token URL-er bhitore thake, tai kono error ba log-e URL jay na. */
import { env } from '../../config/env';

/** Test-e bodlano jay */
export const telegramHooks: { call?: (method: string, body: unknown) => Promise<unknown> } = {};

export class TelegramError extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
  }
}

export async function tg<T>(method: string, body: Record<string, unknown> = {}, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<T> {
  if (telegramHooks.call) return (await telegramHooks.call(method, body)) as T;
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? 15_000);
  let res: Response;
  try {
    res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout,
    });
  } catch {
    throw new TelegramError(`Telegram did not answer ${method}`, 0);
  }
  const answer = (await res.json().catch(() => null)) as { ok?: boolean; result?: T; description?: string; error_code?: number } | null;
  if (!answer?.ok) throw new TelegramError(`Telegram ${method}: ${answer?.description ?? res.status}`.slice(0, 200), answer?.error_code ?? res.status);
  return answer.result as T;
}

export type TgChat = { id: number; type: string };
export type TgUser = { id: number; username?: string };
export type TgUpdate = {
  update_id: number;
  message?: { message_id: number; date: number; chat: TgChat; from?: TgUser; text?: string };
  callback_query?: { id: string; from: TgUser; data?: string; message?: { message_id: number; chat: TgChat } };
};
