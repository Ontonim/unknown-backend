import { PrismaClient } from '@prisma/client';
import { env } from '../config/env';

// Ekta process e ekta-i PrismaClient (connection pool share hoy).
export const prisma = new PrismaClient({
  log: env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  // Default 5 second-e transaction bondho hoy; dur-er database-e (protita query ~150 ms) save-er moto boro transaction-e ta kom
  transactionOptions: { maxWait: 10_000, timeout: 20_000 },
});
