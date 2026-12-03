/**
 * Act-as session-er context (admin docs 05, "Acting as an investor"). `authenticate` boshay, tarpor oi request-er
 * shob kaj (frozen check, notification, SMS, audit) ekhan theke jane. Job ar onno request-e eta khali.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

export type Acting = {
  id: string; // ActAsSession.id
  userId: string;
  staffId: string;
  adminName: string;
  endsAt: Date;
  totpSecret: string; // encrypted
};

export const actAsStore = new AsyncLocalStorage<Acting>();
export const acting = () => actAsStore.getStore() ?? null;
/** `userId` investor-er hoye admin kaj korche kina */
export const actingFor = (userId: string | undefined) => !!userId && acting()?.userId === userId;
