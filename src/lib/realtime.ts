import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { env } from '../config/env';
import { prisma } from './prisma';
import { redis } from './cache';
import { logger } from './logger';
import { verifyAccessToken } from './tokens';
import { sessionAlive } from '../modules/auth/sessions';

let io: Server | null = null;

/**
 * Realtime (Socket.IO). Connect korar somoy access token dite hobe: `io(url, { auth: { token } })`.
 * Token thik hole socket nijer room-gulote join kore (client kon room-e jabe seta client thik kore na):
 *   user:<id>  -> shudhu nijer wallet/investment/company/deposit event
 *   staff      -> ADMIN ar MODERATOR: queue, product, finance event
 *   market     -> shobai (login kora): product-er raised amount, status, demo clock
 */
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

  // Auth: token chhara connect kora jay na
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (typeof token !== 'string' || !token) return next(new Error('UNAUTHORIZED'));
      const { sub, sid } = verifyAccessToken(token);
      if (sid && !(await sessionAlive(sid))) return next(new Error('UNAUTHORIZED'));
      socket.data.sessionId = sid;
      const user = await prisma.user.findUnique({ where: { id: sub }, select: { id: true, role: true, status: true } });
      if (!user || user.status !== 'ACTIVE') return next(new Error('UNAUTHORIZED'));
      socket.data.user = user;
      next();
    } catch {
      next(new Error('UNAUTHORIZED'));
    }
  });

  io.on('connection', (socket) => {
    const { id, role } = socket.data.user as { id: string; role: string };
    void socket.join([`user:${id}`, 'market']);
    if (socket.data.sessionId) void socket.join(`session:${socket.data.sessionId}`);
    if (role === 'ADMIN' || role === 'MODERATOR') void socket.join('staff');
  });

  return io;
}

/** Room-e event pathay. Socket init na hole (test) kichu kore na. */
export function emit(room: string, event: string, payload: unknown): void {
  io?.to(room).emit(event, payload);
}

/** User suspend hole tar live connection kete dao */
export function disconnectUser(userId: string): void {
  io?.in(`user:${userId}`).disconnectSockets(true);
}

/** Sign out kora device-er live connection */
export function disconnectSession(sessionId: string): void {
  io?.in(`session:${sessionId}`).disconnectSockets(true);
}

export async function closeRealtime(): Promise<void> {
  await io?.close();
}

export function connectedClients(): number {
  return io?.engine.clientsCount ?? 0;
}
