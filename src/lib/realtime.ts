import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { env } from '../config/env';
import { redis } from './cache';
import { logger } from './logger';

let io: Server | null = null;

export function initRealtime(httpServer: HttpServer): Server {
  io = new Server(httpServer, {
    cors: { origin: env.CORS_ORIGIN === '*' ? true : env.CORS_ORIGIN.split(',') },
    transports: ['websocket', 'polling'],
    pingInterval: 25_000,
    pingTimeout: 20_000,
    maxHttpBufferSize: 1e5,
    perMessageDeflate: false, // CPU bachate
  });

  // Redis thakle: ekadhik server instance er moddhe event sync hobe
  if (redis) {
    const sub = redis.duplicate();
    sub.on('error', (e) => logger.warn({ err: e.message }, 'redis sub error'));
    io.adapter(createAdapter(redis, sub));
  }

  io.on('connection', (socket) => {
    socket.join('items'); // sobai items event pabe
    socket.on('subscribe:account', (id: unknown) => {
      if (typeof id === 'string' && id.length < 64) socket.join(`account:${id}`);
    });
    socket.on('unsubscribe:account', (id: unknown) => {
      if (typeof id === 'string') socket.leave(`account:${id}`);
    });
  });

  return io;
}

/** Room-e event pathay. Socket init na hole (test) kichu kore na. */
export function emit(room: string, event: string, payload: unknown): void {
  io?.to(room).emit(event, payload);
}

export async function closeRealtime(): Promise<void> {
  await io?.close();
}

export function connectedClients(): number {
  return io?.engine.clientsCount ?? 0;
}
