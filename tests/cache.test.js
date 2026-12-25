import { describe, it, expect, vi } from 'vitest';
import { withCache } from '../server/d365/cache.js';
import { createD365Repo } from '../server/d365/repo.js';

function fakeRepo() {
  return {
    listRecentOrders: vi.fn(async (top, view) => [{ salesId: `${view}-1` }]),
    getOrder: vi.fn(async (id) => ({ salesId: id })),
    getLines: vi.fn(async () => []),
  };
}

describe('server cache', () => {
  it('serves order lists from memory and reloads them in the background when old', async () => {
    let t = 0;
    const repo = fakeRepo();
    const c = withCache(repo, { listRefreshMs: 1000, detailTtlMs: 500, listTop: 200, views: ['open'], now: () => t });
    expect(await c.listRecentOrders(200, 'open')).toEqual([{ salesId: 'open-1' }]);
    await c.listRecentOrders(200, 'open');
    expect(repo.listRecentOrders).toHaveBeenCalledTimes(1);
    t = 2000; // older than the refresh interval: old data at once, new data loaded behind it
    expect(await c.listRecentOrders(200, 'open')).toEqual([{ salesId: 'open-1' }]);
    expect(repo.listRecentOrders).toHaveBeenCalledTimes(2);
    expect(c.listCachedAt('open')).toBe(2000);
  });

  it('goes to D365 when asked for fresh data', async () => {
    const repo = fakeRepo();
    const c = withCache(repo, { listRefreshMs: 60_000, detailTtlMs: 60_000, listTop: 200 });
    await c.listRecentOrders(200, 'all');
    await c.listRecentOrders(200, 'all', { fresh: true });
    expect(repo.listRecentOrders).toHaveBeenCalledTimes(2);
    await c.getOrder('SO1');
    await c.getOrder('SO1');
    expect(repo.getOrder).toHaveBeenCalledTimes(1);
    await c.getOrder('SO1', { fresh: true });
    expect(repo.getOrder).toHaveBeenCalledTimes(2);
  });

  it('expires order details and shares one call between concurrent requests', async () => {
    let t = 0;
    const repo = fakeRepo();
    const c = withCache(repo, { listRefreshMs: 0, detailTtlMs: 100, listTop: 200, now: () => t });
    await Promise.all([c.getLines('SO1'), c.getLines('SO1'), c.getLines('SO1')]);
    expect(repo.getLines).toHaveBeenCalledTimes(1);
    t = 200;
    await c.getLines('SO1');
    expect(repo.getLines).toHaveBeenCalledTimes(2);
  });
});

describe('order list query', () => {
  const header = { SalesOrderNumber: 'SO1', SalesOrderStatus: 'Backorder' };

  it('filters the view in D365 and asks only for the list fields', async () => {
    const client = { getPage: vi.fn(async () => ({ value: [header] })), getAll: vi.fn() };
    const repo = createD365Repo(client, { company: '500', entities: { salesHeader: 'SalesOrderHeadersV2' } });
    await repo.listRecentOrders(200, 'open');
    const q = client.getPage.mock.calls[0][1];
    expect(q.$filter).toContain("SalesOrderStatus eq Microsoft.Dynamics.DataEntities.SalesStatus'Backorder'");
    expect(q.$select).toContain('SalesOrderNumber');
    await repo.listRecentOrders(200, 'all');
    expect(client.getPage.mock.calls[1][1].$filter).not.toContain('SalesOrderStatus');
  });

  it('falls back to simpler queries when D365 rejects them', async () => {
    const bad = Object.assign(new Error('Could not find a property named X'), { upstreamStatus: 400 });
    const rows = [header, { SalesOrderNumber: 'SO2', SalesOrderStatus: 'Invoiced' }];
    const client = {
      getPage: vi.fn(async (_e, q) => {
        if (q.$select || q.$filter.includes('SalesOrderStatus')) throw bad;
        return { value: rows };
      }),
    };
    const repo = createD365Repo(client, { company: '500', entities: { salesHeader: 'H' } });
    const open = await repo.listRecentOrders(200, 'open');
    expect(open.map((o) => o.salesId)).toEqual(['SO1']);
    expect(client.getPage).toHaveBeenCalledTimes(3);
    expect(client.getPage.mock.calls[2][1].$top).toBe(1000); // reads further back when filtering here
    await repo.listRecentOrders(200, 'invoiced'); // remembers the query that worked
    expect(client.getPage).toHaveBeenCalledTimes(4);
  });
});

describe('D365 sign-in errors', () => {
  it('reports a rejected client secret as a sign-in problem, not as D365 unreachable', async () => {
    const { createD365Client } = await import('../server/d365/client.js');
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: 'invalid_client' }), { status: 401 }));
    const client = createD365Client({ url: 'https://fo.test', tenantId: 't', clientId: 'c', clientSecret: 's', fetchImpl, maxRetries: 1 });
    await expect(client.getPage('X', {})).rejects.toMatchObject({ code: 'AUTH_UPSTREAM', status: 502 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('reports an unreachable sign-in service clearly', async () => {
    const { createD365Client } = await import('../server/d365/client.js');
    const fetchImpl = vi.fn(async () => { throw new TypeError('fetch failed'); });
    const client = createD365Client({ url: 'https://fo.test', tenantId: 't', clientId: 'c', clientSecret: 's', fetchImpl, maxRetries: 1 });
    await expect(client.getPage('X', {})).rejects.toMatchObject({ code: 'AUTH_UNREACHABLE' });
  });
});

describe('plan assortment (EYVPlanAssortmentViewEntity)', () => {
  const row = {
    ItemId: '8546139', AvailPhysical: 288, EYVPlanNumber: 'JAN20', EYVAssortmentNumber: '8546139-060/12', EYVBataBatchNumber: 'JUN2026',
    EYVAssortmentId: 'A-000001523', SizeAvailQty: '8546139-060/48_070/96', InventDim_InventLocationId: 'JAM-FB', InventDim_InventSiteId: 'JAM',
    InventDim_wMSLocationId: '08018-FB-1', InventBatch_inventBatchId: 'A-000001523-JUN2026', AvailPhysicalPerPair: 8, NoOfPairsVal: 36,
  };
  const cfg = { company: '500', entities: { planAssortment: 'PlanAssortmentViews' } };

  it('filters on the entity fields and maps every form column', async () => {
    const client = { getPage: vi.fn(async () => ({ value: [row], count: 1 })), getAll: vi.fn() };
    const repo = createD365Repo(client, cfg);
    const res = await repo.queryPlanAssortment({ site: 'JAM', warehouse: 'JAM-FB', item: '854', skip: 0, top: 100 });
    const [entity, q] = client.getPage.mock.calls[0];
    expect(entity).toBe('PlanAssortmentViews');
    expect(q.$filter).toBe(
      "InventSumDataAreaId eq '500' and InventDim_InventSiteId eq 'JAM' and InventDim_InventLocationId eq 'JAM-FB' and startswith(ItemId, '854')",
    );
    expect(res).toEqual({
      total: 1,
      rows: [{
        itemId: '8546139', available: 288, planNumber: 'JAN20', assortmentNumber: '8546139-060/12', bataBatchNumber: 'JUN2026',
        assortmentId: 'A-000001523', totalSizeWiseQty: '8546139-060/48_070/96', warehouse: 'JAM-FB', site: 'JAM',
        location: '08018-FB-1', batchNumber: 'A-000001523-JUN2026', availableCartons: 8, pairsPerCarton: 36,
      }],
    });
  });

  it('falls back to dataAreaId once when D365 rejects the company field, and remembers it', async () => {
    const client = {
      getPage: vi.fn(async (_e, q) => {
        if (q.$filter.startsWith('InventSumDataAreaId')) throw Object.assign(new Error('bad field'), { upstreamStatus: 400 });
        return { value: [row], count: 1 };
      }),
      getAll: vi.fn(),
    };
    const repo = createD365Repo(client, cfg);
    await repo.queryPlanAssortment({ site: 'JAM', warehouse: 'JAM-FB', skip: 0, top: 100 });
    await repo.queryPlanAssortment({ site: 'JAM', warehouse: 'JAM-FB', skip: 0, top: 100 });
    expect(client.getPage).toHaveBeenCalledTimes(3);
    expect(client.getPage.mock.calls[2][1].$filter.startsWith("dataAreaId eq '500'")).toBe(true);
  });
});

describe('plan assortment SQL error fallback', () => {
  const rows = Array.from({ length: 5 }, (_, i) => ({ ItemId: `I${5 - i}`, AvailPhysical: 72, NoOfPairsVal: 36 }));
  const sqlError = () => Object.assign(new Error('Cannot select a record in Sub Query (Subquery). The SQL database has issued an error.'), { upstreamStatus: 500 });

  it('steps down to a query D365 can run, remembers it, and pages and works out cartons itself', async () => {
    const client = {
      getPage: vi.fn(async (_e, q) => {
        if (q.$count || !q.$select || q.$orderby) throw sqlError(); // only the lightest form works
        return { value: rows.slice(0, q.$top) };
      }),
      getAll: vi.fn(),
    };
    const repo = createD365Repo(client, { company: '500', entities: { planAssortment: 'PlanAssortmentViews' } });
    const page1 = await repo.queryPlanAssortment({ site: 'S', warehouse: 'W', skip: 0, top: 2 });
    expect(client.getPage).toHaveBeenCalledTimes(4);
    expect(page1.rows.map((r) => r.itemId)).toEqual(['I5', 'I4']);
    expect(page1.rows[0].availableCartons).toBe(2);
    expect(page1.total).toBe(3); // more pages exist
    const page3 = await repo.queryPlanAssortment({ site: 'S', warehouse: 'W', skip: 4, top: 2 });
    expect(client.getPage).toHaveBeenCalledTimes(5); // remembered the working form
    expect(page3).toMatchObject({ total: 5, rows: [{ itemId: 'I1' }] });
  });

  it('does not step down on throttling', async () => {
    const client = { getPage: vi.fn(async () => { throw Object.assign(new Error('busy'), { upstreamStatus: 503 }); }), getAll: vi.fn() };
    const repo = createD365Repo(client, { company: '500', entities: { planAssortment: 'PlanAssortmentViews' } });
    await expect(repo.queryPlanAssortment({ site: 'S', warehouse: 'W', skip: 0, top: 2 })).rejects.toThrow('busy');
    expect(client.getPage).toHaveBeenCalledTimes(1);
  });
});
