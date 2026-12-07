// Reads and checks server settings once at start-up. A wrong setting stops the
// server with a clear message instead of failing on the first request.

import fs from 'node:fs';
import path from 'node:path';

export function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    let value = m[2];
    if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}

const oneOf = (name, value, allowed) => {
  if (!allowed.includes(value)) throw new Error(`${name} must be one of: ${allowed.join(', ')} (got "${value}")`);
  return value;
};

export function readConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV || 'development';
  const isProd = nodeEnv === 'production';

  const cfg = {
    nodeEnv,
    isProd,
    port: Number(env.PORT || 3001),
    authMode: oneOf('AUTH_MODE', env.AUTH_MODE || (isProd ? 'easyauth' : 'dev'), ['easyauth', 'dev']),
    devUser: (env.DEV_USER || '').toLowerCase(),
    logLevel: env.LOG_LEVEL || (isProd ? 'info' : 'debug'),
    rateLimitPerMinute: Number(env.RATE_LIMIT_PER_MINUTE || 300),
    d365: {
      url: (env.FO_URL || '').replace(/\/+$/, ''),
      tenantId: env.TENANT_ID || '',
      clientId: env.CLIENT_ID || '',
      clientSecret: env.CLIENT_SECRET || '',
      company: env.FO_COMPANY || env.VITE_COMPANY || '500',
      timeoutMs: Number(env.FO_TIMEOUT_MS || 30000),
      bufferUserField: env.BUFFER_USER_FIELD || 'SubmittedBy',
      entities: {
        buffer: env.ENTITY_BUFFER || 'EYVSalesLineGroupBuffers',
        salesHeader: env.ENTITY_SALES_HEADER || 'SalesOrderHeadersV2',
        salesLine: env.ENTITY_SALES_LINE || 'SalesOrderLines',
        lineGroup: env.ENTITY_LINE_GROUP || 'EYVSalesLineGroups',
        lineGroupSize: env.ENTITY_LINE_GROUP_SIZE || 'EYVSalesLineGroupSizes',
        discount: env.ENTITY_DISCOUNT || 'EYVSalesOrderDiscountDetails',
        planAssortment: env.ENTITY_PLAN_ASSORTMENT || 'EYVPlanAssortmentViews',
        sites: env.ENTITY_SITES || 'OperationalSites',
        warehouses: env.ENTITY_WAREHOUSES || 'Warehouses',
      },
    },
    distDir: path.resolve(env.DIST_DIR || 'dist'),
  };

  if (cfg.isProd && cfg.authMode === 'dev') {
    throw new Error('AUTH_MODE=dev is not allowed when NODE_ENV=production');
  }
  if (cfg.authMode === 'dev' && !cfg.devUser) {
    throw new Error('AUTH_MODE=dev needs DEV_USER (your email) for local testing');
  }
  const missing = [
    ['FO_URL', cfg.d365.url],
    ['TENANT_ID', cfg.d365.tenantId],
    ['CLIENT_ID', cfg.d365.clientId],
    ['CLIENT_SECRET', cfg.d365.clientSecret],
  ]
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (missing.length) throw new Error(`D365 connection settings missing in .env: ${missing.join(', ')}`);
  if (!/^https:\/\//.test(cfg.d365.url)) throw new Error('FO_URL must start with https://');
  if (!Number.isInteger(cfg.port) || cfg.port <= 0) throw new Error('PORT must be a positive number');
  return cfg;
}
