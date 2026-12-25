// Express app factory – kept separate from index.js so tests can create it
// with an in-memory repository and no network.

import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { AppError } from '../shared/errors.js';
import { createSalesService } from '../shared/salesService.js';
import { identity } from './middleware/identity.js';
import { apiRouter } from './routes/api.js';
import { silentLogger } from './lib/logger.js';

export function createApp({ config, repo, logger = silentLogger, version = 'dev' }) {
  const app = express();
  const service = createSalesService(repo, {
    orderScope: config.orderScope,
    inventoryCheck: config.inventoryCheck,
    userWise: Boolean(config.d365?.bufferUserField),
    logger,
  });

  app.disable('x-powered-by');
  app.set('trust proxy', 1); // behind App Service front end

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          'default-src': ["'self'"],
          'script-src': ["'self'"],
          'style-src': ["'self'", "'unsafe-inline'"],
          'img-src': ["'self'", 'data:', 'blob:'],
          'connect-src': ["'self'"],
          'frame-ancestors': ["'none'"],
          // plain http on localhost must keep working in development
          'upgrade-insecure-requests': config.isProd ? [] : null,
        },
      },
      crossOriginEmbedderPolicy: false,
    })
  );
  app.use(compression());

  // request id + access log
  app.use((req, res, next) => {
    req.id = req.get('x-request-id') || crypto.randomUUID();
    res.set('x-request-id', req.id);
    const started = Date.now();
    res.on('finish', () => {
      if (!req.path.startsWith('/api/')) return;
      logger.info('request', {
        id: req.id,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        ms: Date.now() - started,
        user: req.user?.email,
      });
    });
    next();
  });

  app.get('/api/health', (_req, res) => res.json({ status: 'ok', version }));

  app.use(
    '/api',
    express.json({ limit: '2mb' }),
    identity(config),
    rateLimit({
      windowMs: 60_000,
      limit: config.rateLimitPerMinute,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      // Per signed-in user; per IP (IPv6-safe) only for requests without a user.
      keyGenerator: (req) => req.user?.email || ipKeyGenerator(req.ip),
      handler: (_req, _res, next) => next(new AppError(429, 'RATE_LIMITED', 'Too many requests. Wait a minute and try again.')),
    }),
    (_req, res, next) => {
      res.set('Cache-Control', 'no-store');
      next();
    },
    apiRouter(service, config)
  );

  app.use('/api', (_req, _res, next) => next(new AppError(404, 'NOT_FOUND', 'Unknown API route')));

  // built React app
  if (fs.existsSync(path.join(config.distDir, 'index.html'))) {
    // Source maps stay on the server for debugging and are never sent to browsers.
    app.use((req, res, next) => (req.path.endsWith('.map') ? res.status(404).end() : next()));
    app.use(
      express.static(config.distDir, {
        index: false,
        setHeaders: (res, file) => {
          res.set('Cache-Control', file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache');
        },
      })
    );
    app.get('*', (_req, res) => {
      res.set('Cache-Control', 'no-cache');
      res.sendFile(path.join(config.distDir, 'index.html'));
    });
  }

  // errors -> JSON { error: { code, message, requestId } }
   
  app.use((err, req, res, _next) => {
    if (err?.type === 'entity.parse.failed') err = new AppError(400, 'BAD_JSON', 'Request body is not valid JSON');
    if (err?.type === 'entity.too.large') err = new AppError(413, 'TOO_LARGE', 'Upload is too large');
    const known = err instanceof AppError;
    const status = known ? err.status : 500;
    if (status >= 500) logger.error('request failed', { id: req.id, path: req.path, error: err?.message, stack: known ? undefined : err?.stack });
    res.status(status).json({
      error: {
        code: known ? err.code : 'INTERNAL',
        message: known ? err.message : 'Something went wrong. Try again, and share the request id if it keeps happening.',
        requestId: req.id,
        ...(known && err.details ? { details: err.details } : {}),
      },
    });
  });

  return { app, service };
}
