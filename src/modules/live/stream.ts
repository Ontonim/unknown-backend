import type { Request, Response } from 'express';
import { audience, subscribe, type LiveEvent } from '../../lib/live';

/** Proxy ar load balancer idle connection kete dey; protiti 25 second-e ekta comment line jay */
export const PING_MS = 25_000;
/** Market refetch 0–1.5s-e chhoray: C ta tab-er GET ek shathe na eshe ei janala-y (cache single-flight-er shathe) */
const MARKET_JITTER_MS = 1_500;

/**
 * Ekta SSE stream khole `audiences` shune. Protiti event:
 *   id: <n>
 *   event: change
 *   data: {"id":n,"type":"products","productId":"…","at":…}
 * Browser connection harale 3 second por nijei abar jure.
 */
export function openStream(req: Request, res: Response, audiences: string[]): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    // no-transform: compression middleware ei response chepe rakhe na
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  const write = (chunk: string) => {
    res.write(chunk);
    (res as Response & { flush?: () => void }).flush?.();
  };
  write('retry: 3000\n\n');
  write(`event: ready\ndata: {}\n\n`);

  const send = (e: LiveEvent) => write(`id: ${e.id}\nevent: change\ndata: ${JSON.stringify(e)}\n\n`);
  // Market event shob khola tab pay: protita tab-e random deri, tai refetch ek muhurte DB-te pore na. Nijer event shathe shathe.
  const pending = new Set<NodeJS.Timeout>();
  const sendLater = (e: LiveEvent) => {
    const t = setTimeout(() => {
      pending.delete(t);
      send(e);
    }, Math.random() * MARKET_JITTER_MS);
    pending.add(t);
  };
  const stops = [subscribe(audiences.filter((a) => a !== audience.market), send)];
  if (audiences.includes(audience.market)) stops.push(subscribe([audience.market], sendLater));
  const ping = setInterval(() => write(': ping\n\n'), PING_MS);
  ping.unref();

  req.on('close', () => {
    clearInterval(ping);
    pending.forEach(clearTimeout);
    stops.forEach((stop) => stop());
  });
}
