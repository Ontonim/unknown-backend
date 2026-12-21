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
import { actAsExchangeRouter } from './modules/auth/actAs';
import { meRouter } from './modules/profile/routes';
import { adminRouter } from './modules/admin/routes';
import { walletRouter } from './modules/wallet/routes';
import { depositsRouter } from './modules/deposits/routes';
import { withdrawalsRouter } from './modules/withdrawals/routes';
import { companyRouter } from './modules/company/routes';
import { productsRouter } from './modules/products/routes';
import { investmentsRouter, portfolioRouter } from './modules/investments/routes';
import { investRouter } from './modules/invest/routes';
import { publicSiteRouter } from './modules/public/routes';
import { kycRouter } from './modules/kyc/routes';
import { notificationsRouter } from './modules/notifications/routes';
import { teamLogosRouter, teamsRouter } from './modules/teams/routes';
import { accountRouter } from './modules/account/routes';
import { statementFilesRouter, statementsRouter } from './modules/statements/routes';
import { browseRouter } from './modules/browse/routes';
import { cryptoWebhookRouter, investorWalletRouter, withdrawalAddressRouter } from './modules/investor-wallet/routes';
import { v1ErrorHandler, v1Router } from './modules/vestora/router';
import { v1Cors } from './modules/vestora/core/http';
import { staffRouter } from './modules/staff/auth';
import { publicFilesRouter } from './modules/staff/files';
import { staffAdminRouter, staffCompanyRouter } from './modules/staff/routes';
import { investorLiveRouter, liveAfterWrite, staffLiveRouter } from './modules/live/routes';

/** Log-e secret URL jabe na: invite token, signed download link */
const safeUrl = (url = '') =>
  url
    .replace(/(\/company-invitations\/)[^/?]+/, '$1[redacted]')
    .replace(/(\/statement-files\/)[^/?]+/, '$1[redacted]')
    .replace(/(\/v1\/files\/[^?]*)\?.*/, '$1?[redacted]')
    .replace(/(\/staff\/invites\/)[^/?]+/, '$1[redacted]');
const logUrl = (req: object) => safeUrl((req as { originalUrl?: string; url?: string }).originalUrl ?? (req as { url?: string }).url);

export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY_HOPS); // Load balancer / website server-er pichone real client IP pete

  app.use(helmet());
  // /v1 er nijer CORS (cookie shoho, shudhu WEB_ORIGINS); baki route-e ager niyom
  app.use('/v1', v1Cors);
  const apiCors = cors({ origin: env.CORS_ORIGIN === '*' ? true : env.CORS_ORIGIN.split(',') });
  app.use((req, res, next) => (req.path === '/v1' || req.path.startsWith('/v1/') ? next() : apiCors(req, res, next)));
  app.use(compression());
  // Payment provider webhook: signature kacha body-r upor, tai JSON parser-er age
  app.use('/api/webhooks/crypto', cryptoWebhookRouter);
  app.use(express.json({ limit: '100kb' }));
  // Shofol write-er por live shongket (modules/live): screen-gulo shathe shathe abar pore
  app.use(liveAfterWrite);
  app.use(
    pinoHttp({
      logger,
      serializers: {
        req: (req) => ({ ...req, url: safeUrl(req.url), query: undefined, params: undefined }),
      },
      // Docs, health ar monitoring request log hobe na
      autoLogging: {
        ignore: (req) => {
          const url = req.url ?? '';
          return url.startsWith('/docs') || ['/live', '/api/live', '/v1/live', '/health', '/openapi.json', '/openapi.v1.json', '/favicon.ico'].includes(url);
        },
      },
      // Development e ek line: "GET /api/x 200 12ms" (production e puro JSON thake)
      customSuccessMessage: (req, res, ms) => `${req.method} ${logUrl(req)} ${res.statusCode} ${Math.round(ms)}ms`,
      customErrorMessage: (req, res) => `${req.method} ${logUrl(req)} ${res.statusCode} failed`,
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
  // Admin + company app (docs/admin/backend-docs): nijer session, investor route-er age
  // Live stream (SSE): investor ar admin/company, nijer login diye
  app.use('/api/stream', investorLiveRouter);
  app.use('/api/staff/live', staffLiveRouter);
  app.use('/api/staff', staffRouter);
  app.use('/api/public-files', publicFilesRouter); // logo, product image
  app.use('/api/admin', staffAdminRouter);
  app.use('/api/company', staffCompanyRouter);
  // Investor website-er public page (doc 10, endpoint 9-15)
  app.use('/api', publicSiteRouter);
  app.use('/api/auth/act-as', actAsExchangeRouter); // A81
  app.use('/api/auth', authRouter);
  app.use('/api/me', meRouter);
  app.use('/api/me', accountRouter); // email switch, device, two-step, password (doc 08)
  app.use('/api/statements', statementsRouter);
  app.use('/api/statement-files', statementFilesRouter); // signed link, login chhara
  app.use('/api/kyc', kycRouter);
  app.use('/api/notifications', notificationsRouter);
  app.use('/api/teams', teamsRouter); // investor team
  app.use('/api/team-logos', teamLogosRouter);
  // Investor wallet (doc 05) AGE: `walletRouter`-er router-level `authenticate` na hole protita request-e dubar cholto
  app.use('/api/wallet', investorWalletRouter);
  app.use('/api/wallet', walletRouter);
  app.use('/api/deposits', depositsRouter);
  app.use('/api/withdrawals', withdrawalsRouter);
  app.use('/api/legacy/company', companyRouter); // purono BDT (age /api/company chilo)
  app.use('/api/legacy/products', productsRouter); // purono BDT marketplace (age /api/products chilo)
  app.use('/api/legacy/investments', investmentsRouter); // purono BDT (age /api/investments chilo)
  app.use('/api/legacy/portfolio', portfolioRouter);
  app.use('/api/legacy/admin', adminRouter); // purono BDT (age /api/admin chilo)
  // Withdrawal address (doc 05), browse (doc 04), invest ar portfolio (doc 06, 07)
  app.use('/api/withdrawal-addresses', withdrawalAddressRouter);
  app.use('/api', investRouter);
  app.use('/api', browseRouter);

  // Vestora API (spec base URL: .../v1)
  app.use('/v1', v1Router);
  app.use('/v1', v1ErrorHandler);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
