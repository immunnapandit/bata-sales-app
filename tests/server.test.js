import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/app.js';
import { readConfig } from '../server/config.js';
import { createFakeRepo, ALICE, BOB } from './support/fakeRepo.js';
import { identity } from '../server/middleware/identity.js';
import { createD365Client, buildQuery, odataString } from '../server/d365/client.js';
import { mapHeader, mapBuffer } from '../server/d365/mappers.js';

const D365 = { FO_URL: 'https://fo.test', TENANT_ID: 't', CLIENT_ID: 'c', CLIENT_SECRET: 's' };
const baseConfig = readConfig({ NODE_ENV: 'test', AUTH_MODE: 'easyauth', DIST_DIR: '/nonexistent', ...D365 });
const makeApp = (cfg = baseConfig) => createApp({ config: cfg, repo: createFakeRepo() }).app;
const asUser = (req, email = ALICE) => req.set('x-ms-client-principal-name', email);

describe('config', () => {
  it('refuses dev auth in production', () => {
    expect(() => readConfig({ NODE_ENV: 'production', AUTH_MODE: 'dev', DEV_USER: 'a@b.c', ...D365 })).toThrow(/not allowed/);
  });
  it('requires the D365 connection settings', () => {
    expect(() => readConfig({ AUTH_MODE: 'easyauth' })).toThrow(/FO_URL, TENANT_ID, CLIENT_ID, CLIENT_SECRET/);
    expect(() => readConfig({ AUTH_MODE: 'easyauth', ...D365, FO_URL: 'http://x' })).toThrow(/https/);
  });
  it('refuses the company order scope in production', () => {
    expect(() => readConfig({ NODE_ENV: 'production', ORDER_SCOPE: 'company', ...D365 })).toThrow(/testing only/);
    expect(readConfig({ ORDER_SCOPE: 'company', AUTH_MODE: 'easyauth', ...D365 }).orderScope).toBe('company');
  });
  it('dev sign-in needs DEV_USER', () => {
    expect(() => readConfig({ AUTH_MODE: 'dev', ...D365 })).toThrow(/DEV_USER/);
  });
  it('defaults to easyauth in production', () => {
    expect(readConfig({ NODE_ENV: 'production', ...D365 }).authMode).toBe('easyauth');
  });
});

describe('HTTP API', () => {
  it('health needs no sign-in', async () => {
    const res = await request(makeApp()).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('every other route needs the platform identity header', async () => {
    const res = await request(makeApp()).get('/api/buffer');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
    expect(res.body.error.requestId).toBeTruthy();
  });

  it('returns only the signed-in user’s rows', async () => {
    const res = await asUser(request(makeApp()).get('/api/buffer'));
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(3);
    expect(res.body.every((r) => r.submittedBy === ALICE)).toBe(true);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('hides another user’s order', async () => {
    const app = makeApp();
    const bobs = await asUser(request(app).get('/api/sales-orders'), BOB);
    expect(bobs.body.map((o) => o.salesId)).toEqual(['SO-B1']);
    const res = await asUser(request(app).get('/api/sales-orders/SO-B1'));
    expect(res.status).toBe(404);
    const mine = await asUser(request(app).get('/api/sales-orders/SO-A1'));
    expect(mine.status).toBe(200);
  });

  it('upload ignores any user name sent by the browser', async () => {
    const res = await asUser(
      request(makeApp())
        .post('/api/buffer')
        .send({ rows: [{ SalesId: 'A', CustAccount: 'C', ItemId: 'I', SalesQty: 1, Site: 'S', Warehouse: 'W', Channel: 'GT', SubmittedBy: 'x@y.z' }] })
    );
    expect(res.status).toBe(200);
    expect(res.body.inserted).toBe(1);
    expect(res.body.results[0].record.submittedBy).toBe(ALICE);
  });

  it('answers bad JSON and unknown routes with clean errors', async () => {
    const app = makeApp();
    const bad = await asUser(request(app).post('/api/buffer').set('content-type', 'application/json').send('{bad'));
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('BAD_JSON');
    const unknown = await asUser(request(app).get('/api/nope'));
    expect(unknown.status).toBe(404);
  });

  it('sets security headers', async () => {
    const res = await request(makeApp()).get('/api/health');
    expect(res.headers['content-security-policy']).toMatch(/default-src 'self'/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});

describe('identity middleware', () => {
  it('reads name and email from the Easy Auth principal', () => {
    const principal = Buffer.from(
      JSON.stringify({ claims: [{ typ: 'name', val: 'Munna K' }, { typ: 'preferred_username', val: 'Munna@EY.com' }] })
    ).toString('base64');
    const req = { get: (h) => ({ 'x-ms-client-principal-name': 'munna@ey.com', 'x-ms-client-principal': principal })[h] };
    const next = vi.fn();
    identity({ authMode: 'easyauth' })(req, {}, next);
    expect(next).toHaveBeenCalledWith();
    expect(req.user).toEqual({ email: 'munna@ey.com', name: 'Munna K' });
  });
});

describe('D365 client', () => {
  const tokenResponse = () => new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), { status: 200 });

  it('escapes OData strings and builds queries', () => {
    expect(odataString("O'Brien")).toBe("'O''Brien'");
    expect(buildQuery({ $filter: "a eq 'b'", $top: 5, empty: '' })).toBe('$filter=a%20eq%20\'b\'&$top=5');
  });

  it('caches the token, adds cross-company and retries on 429', async () => {
    const calls = [];
    const fetchImpl = vi.fn(async (url) => {
      calls.push(String(url));
      if (String(url).includes('login.microsoftonline.com')) return tokenResponse();
      if (calls.filter((c) => c.includes('/data/')).length === 1) {
        return new Response('{}', { status: 429, headers: { 'retry-after': '0' } });
      }
      return new Response(JSON.stringify({ value: [{ a: 1 }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const client = createD365Client({ url: 'https://fo.test', tenantId: 't', clientId: 'c', clientSecret: 's', fetchImpl });
    const rows = await client.getAll('Things', { $filter: 'x' });
    await client.getAll('Things', {});
    expect(rows).toEqual([{ a: 1 }]);
    expect(calls.filter((c) => c.includes('login.microsoftonline.com'))).toHaveLength(1);
    expect(calls.find((c) => c.includes('/data/'))).toMatch(/cross-company=true/);
  });

  it('reports throttling clearly instead of waiting a long Retry-After', async () => {
    const fetchImpl = vi.fn(async (url) =>
      String(url).includes('login.')
        ? tokenResponse()
        : new Response('<Error><Message>high resource utilization</Message></Error>', { status: 429, headers: { 'retry-after': '60' } })
    );
    const client = createD365Client({ url: 'https://fo.test', tenantId: 't', clientId: 'c', clientSecret: 's', fetchImpl });
    await expect(client.getPage('Things', {})).rejects.toMatchObject({ status: 503, code: 'D365_BUSY' });
    expect(fetchImpl.mock.calls.filter(([u]) => String(u).includes('/data/'))).toHaveLength(1);
  });

  it('turns D365 errors into readable messages', async () => {
    const fetchImpl = vi.fn(async (url) =>
      String(url).includes('login.')
        ? tokenResponse()
        : new Response(JSON.stringify({ error: { message: 'outer', innererror: { message: 'Field X does not exist' } } }), { status: 400 })
    );
    const client = createD365Client({ url: 'https://fo.test', tenantId: 't', clientId: 'c', clientSecret: 's', fetchImpl });
    await expect(client.getPage('Things', {})).rejects.toMatchObject({ status: 400, message: 'Field X does not exist' });
  });

  it('follows @odata.nextLink', async () => {
    const fetchImpl = vi.fn(async (url) => {
      const u = String(url);
      if (u.includes('login.')) return tokenResponse();
      if (u.includes('skiptoken')) return new Response(JSON.stringify({ value: [{ n: 2 }] }), { status: 200 });
      return new Response(JSON.stringify({ value: [{ n: 1 }], '@odata.nextLink': 'https://fo.test/data/Things?$skiptoken=2' }), { status: 200 });
    });
    const client = createD365Client({ url: 'https://fo.test', tenantId: 't', clientId: 'c', clientSecret: 's', fetchImpl });
    expect(await client.getAll('Things', {})).toEqual([{ n: 1 }, { n: 2 }]);
  });
});

describe('mappers', () => {
  it('maps D365 sales order status names', () => {
    expect(mapHeader({ SalesOrderNumber: 'SO1', SalesOrderStatus: 'Backorder' }).status).toBe('Open order');
    expect(mapHeader({ SalesOrderNumber: 'SO1', SalesOrderStatus: 'Canceled' }).status).toBe('Cancelled');
  });
  it('treats 1900-01-01 as an empty date', () => {
    expect(mapBuffer({ DeliveryDate: '1900-01-01T12:00:00Z' }, 'SubmittedBy').deliveryDate).toBe('');
  });
});

describe('buffer mapping (real entity fields)', () => {
  it('maps EYVSalesLineGroupBufferEntity fields and normalises ImportStatus', async () => {
    const { mapBuffer, normalizeBufferStatus } = await import('../server/d365/mappers.js');
    const row = mapBuffer(
      { SalesLineGroupId: 'SOLG000000017', SalesId: 'SO26-001', SalesQty: 16, Site: 'JAM', Warehouse: 'JAM-GT', ImportStatus: 'Mutated', ErrorMsg: '', TicketNum: 'T1', Size_60: 2, Size_70: 0, OrigSalesId: 'SOJAM1', SubmittedBy: 'a@b.c' },
      'SubmittedBy'
    );
    expect(row).toMatchObject({ salesGroupRef: 'SOLG000000017', salesOrderRef: 'SO26-001', qty: 16, site: 'JAM', status: 'Mutation Applied', ticketNumber: 'T1', origSalesId: 'SOJAM1', submittedBy: 'a@b.c' });
    expect(row.sizes).toEqual([{ size: '60', qty: 2 }]);
    expect(normalizeBufferStatus('Error')).toBe('Error');
    expect(normalizeBufferStatus('Processed')).toBe('Processed');
    expect(normalizeBufferStatus('NotProcessed')).toBe('Not processed');
    expect(normalizeBufferStatus('Validated')).toBe('Validated');
    expect(normalizeBufferStatus('')).toBe('Not processed');
  });
});

describe('testing without buffer user / orig sales fields', () => {
  it('empty BUFFER_USER_FIELD means no user filter, and is refused in production', () => {
    const D = { FO_URL: 'https://fo.test', TENANT_ID: 't', CLIENT_ID: 'c', CLIENT_SECRET: 's' };
    const cfg = readConfig({ AUTH_MODE: 'easyauth', BUFFER_USER_FIELD: '', BUFFER_ORIG_SALES_FIELD: '', ...D });
    expect(cfg.d365.bufferUserField).toBeNull();
    expect(cfg.d365.bufferFields.origSalesId).toBeNull();
    expect(readConfig({ AUTH_MODE: 'easyauth', ...D }).d365.bufferUserField).toBe('SubmittedBy');
    expect(() => readConfig({ NODE_ENV: 'production', BUFFER_USER_FIELD: '', ...D })).toThrow(/BUFFER_USER_FIELD/);
  });

  it('repo builds queries without the user field and does not stamp inserts', async () => {
    const { createD365Repo } = await import('../server/d365/repo.js');
    const calls = [];
    const client = {
      getAll: async (entity, q) => (calls.push({ entity, q }), [{ SalesLineGroupId: 'SOLG1', ImportStatus: 'NotProcessed' }]),
      post: async (entity, body) => (calls.push({ entity, body }), { SalesLineGroupId: 'SOLG2', ...body }),
    };
    const repo = createD365Repo(client, { company: '500', entities: { buffer: 'SalesLineGroupBuffers' }, bufferUserField: null, bufferFields: { origSalesId: null } });
    const rows = await repo.listBuffer('x@y.z');
    expect(calls[0].q.$filter).toBe("dataAreaId eq '500'");
    expect(rows[0].status).toBe('Not processed');
    expect(await repo.listBufferOrderIds('x@y.z')).toEqual([]);
    await repo.insertBufferRows('x@y.z', [{ SalesId: 'A' }]);
    expect(calls.at(-1).body).toEqual({ dataAreaId: '500', SalesId: 'A' });
  });
});
