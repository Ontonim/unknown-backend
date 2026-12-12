/** Ek user koto ghon ghon notun withdraw address jog korte pare (rule `newAddressEveryHours`). Pure: test-e DB lage na. */

/** Kokhon porer address jog kora jabe; null = ekhon-i para jay (hours 0 = niyom bondho) */
export function addressBlockedUntil(lastConfirmedAt: Date | null, hours: number, now = Date.now()): Date | null {
  if (!lastConfirmedAt || hours <= 0) return null;
  const next = lastConfirmedAt.getTime() + hours * 3_600_000;
  return next > now ? new Date(next) : null;
}

/** "3 h 12 min", "45 min", "1 min" */
export function waitText(until: Date, now = Date.now()): string {
  const minutes = Math.max(1, Math.ceil((until.getTime() - now) / 60_000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}
