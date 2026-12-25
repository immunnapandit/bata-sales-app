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

function minutes(name, value, fallback) {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 24 * 60) throw new Error(`${name} must be a number of minutes between 0 and 1440`);
  return n;
}

export function readConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV || 'development';
  const isProd = nodeEnv === 'production';

  const cfg = {
    nodeEnv,
    isProd,
    port: Number(env.PORT || 3001),
    authMode: oneOf('AUTH_MODE', env.AUTH_MODE || (isProd ? 'easyauth' : 'dev'), ['easyauth', 'dev']),
    devUser: (env.DEV_USER || '').toLowerCase(),
    orderScope: oneOf('ORDER_SCOPE', env.ORDER_SCOPE || 'uploads', ['uploads', 'company']),
    // Stock check on Excel upload: warn = show a warning and still allow sending (default),
    // block = rows of orders without enough stock are not sent, off = no check.
    inventoryCheck: oneOf('UPLOAD_INVENTORY_CHECK', env.UPLOAD_INVENTORY_CHECK || 'warn', ['warn', 'block', 'off']),
    logLevel: env.LOG_LEVEL || (isProd ? 'info' : 'debug'),
    // Server-side cache of D365 data (0 turns it off). The order lists are reloaded in the
    // background every ORDER_CACHE_MINUTES; order details are kept DETAIL_CACHE_MINUTES.
    cache: {
      listRefreshMinutes: minutes('ORDER_CACHE_MINUTES', env.ORDER_CACHE_MINUTES, 30),
      detailTtlMinutes: minutes('DETAIL_CACHE_MINUTES', env.DETAIL_CACHE_MINUTES, 5),
    },
    rateLimitPerMinute: Number(env.RATE_LIMIT_PER_MINUTE || 300),
    d365: {
      url: (env.FO_URL || '').replace(/\/+$/, ''),
      tenantId: env.TENANT_ID || '',
      clientId: env.CLIENT_ID || '',
      clientSecret: env.CLIENT_SECRET || '',
      company: env.FO_COMPANY || env.VITE_COMPANY || '500',
      timeoutMs: Number(env.FO_TIMEOUT_MS || 30000),
      // Empty value (BUFFER_USER_FIELD=) = testing only: the entity has no user field yet, so no per-user filter.
      bufferUserField: (env.BUFFER_USER_FIELD ?? 'SubmittedBy').trim() || null,
      // Buffer fields the app needs that are NOT on EYVSalesLineGroupBufferEntity yet – add them to the entity.
      bufferFields: {
        // Empty value = the entity has no Orig sales id yet: no link from upload row to sales order.
        origSalesId: (env.BUFFER_ORIG_SALES_FIELD ?? 'OrigSalesId').trim() || null,
        createdDateTime: env.BUFFER_CREATED_FIELD || 'CreatedDateTime',
        modifiedDateTime: env.BUFFER_MODIFIED_FIELD || 'ModifiedDateTime',
      },
      // Sort for the upload list. SalesLineGroupId (number sequence) is on the entity today.
      bufferOrderBy: env.BUFFER_ORDER_BY || 'SalesLineGroupId desc',
      // batch = OData $batch, up to 100 rows per request (default); single = one request per row
      insertMode: env.BUFFER_INSERT_MODE === 'single' ? 'single' : 'batch',
      // ImportStatus sent with every inserted row (EYVImportStatus enum name); empty = let D365 decide
      initialStatus: env.BUFFER_INITIAL_STATUS ?? 'NotProcessed',
      entities: {
        buffer: env.ENTITY_BUFFER || 'SalesLineGroupBuffers', // confirmed on dev VM: EYVSalesLineGroupBufferEntity
        salesHeader: env.ENTITY_SALES_HEADER || 'SalesOrderHeadersV2',
        salesLine: env.ENTITY_SALES_LINE || 'SalesOrderLines',
        // EYVSalesAssortmentPackingEntity: copy of EYVSalesAssortmentEntity without the RowType = Quantity
        // range, so each line group gives its Quantity and its Packing assortment row.
        lineGroup: env.ENTITY_LINE_GROUP || 'EYVSalesAssortmentPackings',
        discount: env.ENTITY_DISCOUNT || 'EYVSalesOrderDiscountDetails',
        planAssortment: env.ENTITY_PLAN_ASSORTMENT || 'PlanAssortmentViews',
        sites: env.ENTITY_SITES || 'OperationalSites',
        warehouses: env.ENTITY_WAREHOUSES || 'Warehouses',
      },
    },
    distDir: path.resolve(env.DIST_DIR || 'dist'),
  };

  if (cfg.isProd && cfg.authMode === 'dev') {
    throw new Error('AUTH_MODE=dev is not allowed when NODE_ENV=production');
  }
  if (cfg.isProd && !cfg.d365.bufferUserField) {
    throw new Error('BUFFER_USER_FIELD is required in production so each user sees only their own uploads');
  }
  if (cfg.isProd && cfg.orderScope === 'company') {
    throw new Error('ORDER_SCOPE=company is for testing only and is not allowed when NODE_ENV=production');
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
