// Entry point: node server/index.js  (or npm start)
// Reads .env, checks settings, connects the D365 repository and starts the HTTP server.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDotEnv, readConfig } from './config.js';
import { createLogger } from './lib/logger.js';
import { createApp } from './app.js';
import { createD365Client } from './d365/client.js';
import { createD365Repo } from './d365/repo.js';
import { withCache } from './d365/cache.js';
import { ORDER_VIEWS } from '../shared/statuses.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
loadDotEnv(path.join(root, '.env'));

let config;
try {
  config = readConfig();
} catch (err) {
  console.error(`Configuration error: ${err.message}`);
  process.exit(1);
}

const logger = createLogger(config.logLevel);
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const baseRepo = createD365Repo(createD365Client({ ...config.d365, logger }), config.d365, logger);
const { listRefreshMinutes, detailTtlMinutes } = config.cache;
const cacheOn = listRefreshMinutes > 0 || detailTtlMinutes > 0;
const repo = cacheOn
  ? withCache(baseRepo, {
      listRefreshMs: listRefreshMinutes * 60_000,
      detailTtlMs: detailTtlMinutes * 60_000,
      listTop: 200,
      views: ORDER_VIEWS,
      logger,
    })
  : baseRepo;

const { app } = createApp({ config, repo, logger, version });

const server = app.listen(config.port, () => {
  logger.info('server started', {
    port: config.port,
    env: config.nodeEnv,
    d365: config.d365.url,
    orderScope: config.orderScope,
    bufferUserField: config.d365.bufferUserField ?? '(none – all rows shown)',
    authMode: config.authMode,
    version,
    cache: cacheOn ? `order lists every ${listRefreshMinutes} min, details ${detailTtlMinutes} min` : 'off',
  });
  // The order lists are only shared (and worth preloading) in company scope; in uploads scope each
  // user sees their own orders.
  if (cacheOn && listRefreshMinutes > 0 && config.orderScope === 'company') {
    repo.refreshLists();
    repo.startAutoRefresh();
  }
});

const shutdown = (signal) => {
  logger.info('shutting down', { signal });
  repo.stopAutoRefresh?.();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (err) => logger.error('unhandled rejection', { error: String(err) }));
