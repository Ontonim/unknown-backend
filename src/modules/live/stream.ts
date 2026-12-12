import type { Request, Response } from 'express';
import { subscribe, type LiveEvent } from '../../lib/live';

/** Proxy ar load balancer idle connection kete dey; protiti 25 second-e ekta comment line jay */
export const PING_MS = 25_000;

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
  const stop = subscribe(audiences, send);
  const ping = setInterval(() => write(': ping\n\n'), PING_MS);
  ping.unref();

  req.on('close', () => {
    clearInterval(ping);
    stop();
  });
}
