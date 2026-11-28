import { Router } from 'express';
import { apiReference } from '@scalar/express-api-reference';
import { buildOpenApi } from './openapi';
import { buildVestoraOpenApi } from './openapi.vestora';

export const docsRouter = Router();

// Spec JSON (Scalar eta theke read kore; Postman/Insomnia e import-o kora jay)
docsRouter.get('/openapi.json', (req, res) => {
  res.json(buildOpenApi(`${req.protocol}://${req.get('host')}`));
});

// Vestora website API (/v1)
docsRouter.get('/openapi.v1.json', (req, res) => {
  res.json(buildVestoraOpenApi(`${req.protocol}://${req.get('host')}`));
});

// Scalar CDN script/font load korte dey, shudhu /docs e (baki shob jaygay Helmet er strict CSP)
docsRouter.use('/docs', (_req, res, next) => {
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net",
      "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com",
      "font-src 'self' data: https://fonts.scalar.com https://fonts.gstatic.com https://cdn.jsdelivr.net",
      "img-src 'self' data: https:",
      "connect-src 'self' https://cdn.jsdelivr.net https://proxy.scalar.com",
      "worker-src 'self' blob:",
    ].join('; '),
  );
  next();
});

docsRouter.use(
  '/docs',
  apiReference({
    // Upor-er document selector diye duto API
    sources: [
      { url: '/openapi.v1.json', title: 'Vestora API v1', slug: 'vestora-v1', default: true },
      { url: '/openapi.json', title: 'Backend API (wallet & products)', slug: 'backend' },
    ],
    pageTitle: 'Backend API Reference',
    theme: 'deepSpace',
    layout: 'modern',
    showDeveloperTools: 'never',
    darkMode: true,
    hideDownloadButton: false,
    defaultOpenAllTags: true,
    withDefaultFonts: true,
    defaultHttpClient: { targetKey: 'js', clientKey: 'fetch' },
    metaData: {
      title: 'Backend API Reference',
      description: 'Interactive API documentation, test requests directly from the browser',
    },
    customCss: `
      .scalar-app { --scalar-radius: 10px; --scalar-radius-lg: 14px; }
      .dark-mode { --scalar-background-1: #0b0f1a; --scalar-background-2: #111728; --scalar-background-3: #182036; --scalar-color-accent: #7c9cff; }
      .section-header-label { letter-spacing: -0.01em; }
    `,
  }),
);
