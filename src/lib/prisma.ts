import { PrismaClient } from '@prisma/client';
import { env } from '../config/env';

// Ekta process e ekta-i PrismaClient (connection pool share hoy).
export const prisma = new PrismaClient({
  log: env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
});
