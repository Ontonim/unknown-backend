import pino from 'pino';
import { env } from '../config/env';

export const logger = pino({
  level: env.NODE_ENV === 'production' ? 'info' : 'debug',
  // Session cookie / token log-e jabe na
  redact: ['req.headers.cookie', 'req.headers.authorization', 'req.headers["wallet-token"]', 'req.headers["step-up-token"]', 'res.headers["set-cookie"]'],
  transport:
    env.NODE_ENV === 'development'
      ? { target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss', ignore: 'pid,hostname,req,res,responseTime' } }
      : undefined,
});
