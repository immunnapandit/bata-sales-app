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
    expect(calls.at(-1).body).toEqual({ dataAreaId: '500', SalesId: 'A', ImportStatus: 'NotProcessed' });
  });
});

describe('D365 messages', () => {
  it('keeps only the part of a validation message a user can act on', async () => {
    const { tidyD365Message } = await import('../server/d365/client.js');
    expect(
      tidyD365Message("Write failed for table row of type 'EYVSalesLineGroupBufferEntity'. Infolog: Warning: Channel must not be blank. Specify a Channel before submission.; Warning: validateWrite failed on data source 'EYVSalesLineGroupBuffer (EYVSalesLineGroupBuffer)'.")
    ).toBe('Channel must not be blank. Specify a Channel before submission.');
    expect(tidyD365Message('D365 returned 500')).toBe('D365 returned 500');
  });
});

describe('OData $batch inserts', () => {
  it('puts each group (sales order) in one changeset and reads the answers back per group', async () => {
    const { buildBatchBody, parseBatchResponse } = await import('../server/d365/client.js');
    const { body, contentType } = buildBatchBody('https://fo.test/data/SalesLineGroupBuffers?cross-company=true', [[{ SalesId: 'A' }, { SalesId: 'A' }], [{ SalesId: 'B' }]]);
    const boundary = contentType.split('boundary=')[1];
    expect(body.startsWith(`--${boundary}\r\n`)).toBe(true);
    expect(body.trimEnd().endsWith(`--${boundary}--`)).toBe(true);
    expect(body.match(/POST https:\/\/fo\.test\/data\/SalesLineGroupBuffers\?cross-company=true HTTP\/1\.1/g)).toHaveLength(3);
    expect(body.match(/Content-Type: multipart\/mixed; boundary=changeset_/g)).toHaveLength(2);
    expect(body.match(/Content-ID: (\d+)/g)).toEqual(['Content-ID: 1', 'Content-ID: 2', 'Content-ID: 3']);

    // Order A failed as a whole (one error for the changeset); order B was created.
    const reply = [
      '--batchresponse_1',
      'Content-Type: application/http',
      'Content-Transfer-Encoding: binary',
      '',
      'HTTP/1.1 400 Bad Request',
      'Content-Type: application/json',
      '',
      '{"error":{"message":"Write failed","innererror":{"message":"Item 999 does not exist"}}}',
      '--batchresponse_1',
      'Content-Type: multipart/mixed; boundary=changesetresponse_3',
      '',
      '--changesetresponse_3',
      'Content-Type: application/http',
      'Content-ID: 3',
      '',
      'HTTP/1.1 201 Created',
      'Content-Type: application/json; odata.metadata=minimal',
      '',
      '{"SalesLineGroupId":"SOLG1","SalesId":"B"}',
      '--changesetresponse_3--',
      '--batchresponse_1--',
    ].join('\r\n');
    const results = parseBatchResponse(reply, [2, 1]);
    expect(results[0].map((r) => r.status)).toEqual([400, 400]);
    expect(results[1]).toEqual([{ status: 201, body: { SalesLineGroupId: 'SOLG1', SalesId: 'B' } }]);
  });

  it('client.batchPost sends one request and reports each row per group', async () => {
    const calls = [];
    const fetchImpl = async (target, init) => {
      if (target.includes('login.microsoftonline.com')) return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), { status: 200 });
      calls.push({ target, init });
      const reply = [
        '--b',
        'Content-Type: multipart/mixed; boundary=c1',
        '',
        '--c1',
        'Content-ID: 1',
        '',
        'HTTP/1.1 201 Created',
        '',
        '{"SalesLineGroupId":"SOLG9"}',
        '--c1--',
        '--b',
        'Content-Type: application/http',
        '',
        'HTTP/1.1 400 Bad Request',
        '',
        '{"error":{"message":"Item does not exist"}}',
        '--b--',
      ].join('\r\n');
      return new Response(reply, { status: 200, headers: { 'Content-Type': 'multipart/mixed; boundary=b' } });
    };
    const client = createD365Client({ url: 'https://fo.test', tenantId: 't', clientId: 'c', clientSecret: 's', fetchImpl });
    const out = await client.batchPost('SalesLineGroupBuffers', [[{ SalesId: 'A' }], [{ SalesId: 'B' }, { SalesId: 'B' }]]);
    expect(calls).toHaveLength(1);
    expect(calls[0].target).toBe('https://fo.test/data/$batch');
    expect(calls[0].init.headers['Content-Type']).toMatch(/^multipart\/mixed; boundary=batch_/);
    expect(out).toEqual([
      [{ ok: true, record: { SalesLineGroupId: 'SOLG9' } }],
      [
        { ok: false, error: 'Item does not exist' },
        { ok: false, error: 'Item does not exist' },
      ],
    ]);
  });

  it('repo groups lines by sales order: one bad line fails its whole order only', async () => {
    const { createD365Repo } = await import('../server/d365/repo.js');
    const sent = [];
    const client = {
      batchPost: async (entity, groups) => {
        sent.push(groups.map((g) => g.map((r) => r.SalesId)));
        // D365 rolls back a changeset when one of its records is bad.
        return groups.map((g) => (g.some((r) => r.ItemId === 'BAD') ? g.map(() => ({ ok: false, error: 'Item BAD does not exist' })) : g.map((r) => ({ ok: true, record: { SalesLineGroupId: 'X', ...r } }))));
      },
      post: async () => {
        throw new Error('single insert should not be used');
      },
    };
    const repo = createD365Repo(client, { company: '500', entities: { buffer: 'SalesLineGroupBuffers' }, bufferUserField: null, bufferFields: {} });
    const rows = [
      { SalesId: 'SO-1', ItemId: '1' },
      { SalesId: 'SO-2', ItemId: '2' },
      { SalesId: 'SO-1', ItemId: 'BAD' },
      { SalesId: 'SO-2', ItemId: '3' },
      { SalesId: 'SO-1', ItemId: '4' },
    ];
    const out = await repo.insertBufferRows('x@y.z', rows);
    expect(sent).toEqual([[['SO-1', 'SO-1', 'SO-1'], ['SO-2', 'SO-2']]]);
    expect([0, 2, 4].every((i) => !out[i].ok && out[i].error.includes('Sales order SO-1') && out[i].error.includes('Item BAD does not exist'))).toBe(true);
    expect(out[1].ok && out[3].ok).toBe(true);
  });

  it('keeps an order in one request and splits requests at about 100 rows', async () => {
    const { createD365Repo } = await import('../server/d365/repo.js');
    const sizes = [];
    const client = { batchPost: async (entity, groups) => (sizes.push(groups.flat().length), groups.map((g) => g.map(() => ({ ok: true, record: null })))) };
    const repo = createD365Repo(client, { company: '500', entities: { buffer: 'SalesLineGroupBuffers' }, bufferUserField: null, bufferFields: {} });
    // 30 orders of 7 lines = 210 rows -> 98 + 98 + 14
    const rows = Array.from({ length: 210 }, (_, i) => ({ SalesId: `SO-${Math.floor(i / 7)}` }));
    const out = await repo.insertBufferRows('x@y.z', rows);
    expect(sizes).toEqual([98, 98, 14]);
    expect(out.every((r) => r.ok)).toBe(true);
  });

  it('a failed batch request marks every row of that request', async () => {
    const { createD365Repo } = await import('../server/d365/repo.js');
    const client = {
      batchPost: async () => {
        throw Object.assign(new Error('D365 is busy right now'), { code: 'D365_BUSY' });
      },
    };
    const repo = createD365Repo(client, { company: '500', entities: { buffer: 'SalesLineGroupBuffers' }, bufferUserField: null, bufferFields: {} });
    const out = await repo.insertBufferRows('x@y.z', [{ SalesId: 'A' }, { SalesId: 'B' }]);
    expect(out).toEqual([
      { ok: false, error: 'D365 is busy right now' },
      { ok: false, error: 'D365 is busy right now' },
    ]);
  });

  it('sends ImportStatus NotProcessed with each row, unless BUFFER_INITIAL_STATUS is empty', async () => {
    const { createD365Repo } = await import('../server/d365/repo.js');
    const sent = [];
    const client = { batchPost: async (entity, groups) => (sent.push(...groups.flat()), groups.map((g) => g.map(() => ({ ok: true, record: null })))) };
    const base = { company: '500', entities: { buffer: 'SalesLineGroupBuffers' }, bufferUserField: null, bufferFields: {} };
    await createD365Repo(client, base).insertBufferRows('x@y.z', [{ SalesId: 'A' }]);
    expect(sent.at(-1)).toEqual({ dataAreaId: '500', SalesId: 'A', ImportStatus: 'NotProcessed' });
    await createD365Repo(client, { ...base, initialStatus: '' }).insertBufferRows('x@y.z', [{ SalesId: 'B' }]);
    expect(sent.at(-1)).toEqual({ dataAreaId: '500', SalesId: 'B' });
    expect(readConfig({ AUTH_MODE: 'easyauth', ...D365 }).d365.initialStatus).toBe('NotProcessed');
    expect(readConfig({ AUTH_MODE: 'easyauth', BUFFER_INITIAL_STATUS: '', ...D365 }).d365.initialStatus).toBe('');
  });

  it('BUFFER_INSERT_MODE=single goes back to one request per row', () => {
    expect(readConfig({ AUTH_MODE: 'easyauth', ...D365 }).d365.insertMode).toBe('batch');
    expect(readConfig({ AUTH_MODE: 'easyauth', BUFFER_INSERT_MODE: 'single', ...D365 }).d365.insertMode).toBe('single');
  });
});
