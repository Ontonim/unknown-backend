import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import pinoHttp from 'pino-http';
import { env } from './config/env';
import { logger } from './lib/logger';
import { rateLimit } from './middleware/rateLimit';
import { errorHandler, notFound } from './middleware/errors';
import { healthRouter } from './routes/health';
import { docsRouter } from './docs/router';
import { authRouter } from './modules/auth/routes';
import { meRouter } from './modules/profile/routes';
import { adminRouter } from './modules/admin/routes';
import { walletRouter } from './modules/wallet/routes';
import { depositsRouter } from './modules/deposits/routes';
import { withdrawalsRouter } from './modules/withdrawals/routes';
import { companyRouter } from './modules/company/routes';
import { productsRouter } from './modules/products/routes';
import { investmentsRouter, portfolioRouter } from './modules/investments/routes';

export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Load balancer/Cloudflare er pichone real client IP pete

  app.use(helmet());
  app.use(cors({ origin: env.CORS_ORIGIN === '*' ? true : env.CORS_ORIGIN.split(',') }));
  app.use(compression());
  app.use(express.json({ limit: '100kb' }));
  app.use(
    pinoHttp({
      logger,
      // Docs, health ar monitoring request log hobe na
      autoLogging: {
        ignore: (req) => {
          const url = req.url ?? '';
          return url.startsWith('/docs') || ['/live', '/health', '/openapi.json', '/favicon.ico'].includes(url);
        },
      },
      // Development e ek line: "GET /api/x 200 12ms" (production e puro JSON thake)
      customSuccessMessage: (req, res, ms) => `${req.method} ${req.url} ${res.statusCode} ${Math.round(ms)}ms`,
      customErrorMessage: (req, res) => `${req.method} ${req.url} ${res.statusCode} failed`,
      customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
    }),
  );

  // API docs (Scalar) + OpenAPI spec
  app.use(docsRouter);

  // Health: rate limit er baire (load balancer/monitor bar bar call kore)
  app.use(healthRouter);

  app.get('/', (_req, res) => res.redirect('/docs'));

  // Shob /api endpoint: general rate limit + route
  app.use('/api', rateLimit);
  app.use('/api/auth', authRouter);
  app.use('/api/me', meRouter);
  app.use('/api/wallet', walletRouter);
  app.use('/api/deposits', depositsRouter);
  app.use('/api/withdrawals', withdrawalsRouter);
  app.use('/api/company', companyRouter);
  app.use('/api/products', productsRouter);
  app.use('/api/investments', investmentsRouter);
  app.use('/api/portfolio', portfolioRouter);
  app.use('/api/admin', adminRouter);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
