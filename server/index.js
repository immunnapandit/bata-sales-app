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

const repo = createD365Repo(createD365Client({ ...config.d365, logger }), config.d365, logger);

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
  });
});

const shutdown = (signal) => {
  logger.info('shutting down', { signal });
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (err) => logger.error('unhandled rejection', { error: String(err) }));
