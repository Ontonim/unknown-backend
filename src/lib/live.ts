import { AsyncLocalStorage } from 'node:async_hooks';
import { EventEmitter } from 'node:events';

/**
 * Live updates (Server-Sent Events). Ekta change commit howar POR shudhu ekta
 * shongket jay, "eta bodleche, abar poro": kono data ba taka jay na, tai kono
 * screen bhul shongkha dekhay na. Screen-gulo nijer API theke abar pore.
 *
 * Audience (ke shunbe):
 *   investor:<userId>  -> shudhu oi investor
 *   company:<id>       -> oi company-r team (ar admin jokhon oi company hoye kaj kore)
 *   staff              -> shob admin
 *   market             -> shobai: product, campaign, raised amount
 *
 * Ek server-e cholle ei memory bus-i jothesto. Ekadhik server-e chalale Redis pub/sub lagbe.
 */
export type LiveEvent = { id: number; type: string; productId?: string; at: number };

export const audience = {
  investor: (id: string) => `investor:${id}`,
  company: (id: string) => `company:${id}`,
  staff: 'staff',
  market: 'market',
} as const;

const bus = new EventEmitter();
bus.setMaxListeners(0); // protiti khola tab ekta listener

let seq = 0;

/** Change commit howar por dako. Ek audience ek event-e ekbar-i pay. */
export function publish(audiences: Iterable<string>, type: string, productId?: string): void {
  const event: LiveEvent = { id: ++seq, type, ...(productId ? { productId } : {}), at: Date.now() };
  for (const a of new Set(audiences)) bus.emit(a, event);
}

/** Shesh event-er id: cache-er key-te dile change-er por purono uttor ashe na */
export const liveVersion = () => seq;

/** Audience-gulo shune; ferot dey shuna bondho korar function */
export function subscribe(audiences: string[], listener: (e: LiveEvent) => void): () => void {
  const unique = [...new Set(audiences)];
  for (const a of unique) bus.on(a, listener);
  return () => {
    for (const a of unique) bus.off(a, listener);
  };
}

/** Ekhon koto tab shunche (health) */
export const liveListeners = () => bus.eventNames().reduce((n, name) => n + bus.listenerCount(name), 0);

/* ------------------------- background jobs (no request) ------------------------- */

const touched = new AsyncLocalStorage<Set<string>>();

/** Kono investor-er balance ba investment bodlale dako (adjustWallet nije dake). Collect-er baire kichu kore na. */
export function markInvestor(userId: string): void {
  touched.getStore()?.add(userId);
}

/**
 * Background kaj (payout tick, provider webhook) chalay; je investor-der
 * chhuyeche tader ar `rooms`-ke kaj shesh (commit) howar POR shongket pathay.
 * `changed` false ferot dile ar kono investor na chhuyle kichu pathay na.
 */
export async function withLive<T>(type: string, rooms: string[], fn: () => Promise<T>, changed: (result: T) => boolean = () => false): Promise<T> {
  const set = new Set<string>();
  const result = await touched.run(set, fn);
  if (set.size || changed(result)) publish([...rooms, ...[...set].map(audience.investor)], type);
  return result;
}
