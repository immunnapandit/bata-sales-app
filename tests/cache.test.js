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
