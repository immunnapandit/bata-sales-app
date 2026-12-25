import { describe, it, expect } from 'vitest';
import { readConfig } from '../server/config.js';
import { createD365Client } from '../server/d365/client.js';
import { createD365Repo } from '../server/d365/repo.js';
import { createDemoFetch } from '../server/demo/demoD365.js';

describe('demo data source', () => {
  it('runs without D365 settings in development and always uses company scope', () => {
    const cfg = readConfig({ DATA_SOURCE: 'demo', AUTH_MODE: 'dev', DEV_USER: 'me@test.com' });
    expect(cfg.demo).toBe(true);
    expect(cfg.orderScope).toBe('company');
    expect(cfg.d365.bufferUserField).toBeNull();
  });

  it('is refused in production', () => {
    expect(() => readConfig({ DATA_SOURCE: 'demo', NODE_ENV: 'production' })).toThrow(/DATA_SOURCE=demo is not allowed/);
  });

  it('feeds the real repo: lists, detail, line groups, uploads, plan assortment', async () => {
    let t = Date.UTC(2026, 11, 13, 10);
    const cfg = readConfig({ DATA_SOURCE: 'demo', AUTH_MODE: 'dev', DEV_USER: 'me@test.com' });
    const client = createD365Client({ ...cfg.d365, fetchImpl: createDemoFetch({ company: '500', now: () => t }) });
    const repo = createD365Repo(client, cfg.d365);

    const open = await repo.listRecentOrders(200, 'open');
    const invoiced = await repo.listRecentOrders(200, 'invoiced');
    const all = await repo.listRecentOrders(200, 'all');
    expect(open.length).toBe(22);
    expect(invoiced.length).toBe(30);
    expect(all.length).toBe(60);
    expect(open.every((o) => o.status === 'Open order')).toBe(true);

    const id = open[0].salesId;
    expect((await repo.getOrder(id)).salesId).toBe(id);
    const lines = await repo.getLines(id);
    const groups = await repo.getLineGroups(id);
    expect(lines.length).toBeGreaterThan(0);
    expect(groups.length).toBeGreaterThan(0);
    expect(groups[0].sizes.some((s) => s.packing > 0)).toBe(true);
    expect(groups.reduce((a, g) => a + g.totalQty, 0)).toBe(lines.reduce((a, l) => a + l.qty, 0));

    const before = (await repo.listBuffer('me@test.com')).length;
    const [res] = await repo.insertBufferRows('me@test.com', [{ CustAccount: 'C00125776', ItemId: '8779190', SalesQty: 12, Size_060: 12 }]);
    expect(res.ok).toBe(true);
    let rows = await repo.listBuffer('me@test.com');
    expect(rows.length).toBe(before + 1);
    expect(rows.find((r) => r.recId === res.record.recId).status).toBe(res.record.status);
    t += 70_000;
    rows = await repo.listBuffer('me@test.com');
    const done = rows.find((r) => r.recId === res.record.recId);
    expect(done.statusRaw).toBe('Processed');
    expect(done.origSalesId).toMatch(/^SOKOL/);

    const sites = await repo.listSites();
    expect(sites.map((s) => s.site)).toEqual(['KOL', 'PAT']);
    const plan = await repo.queryPlanAssortment({ site: 'KOL', warehouse: 'KOL-GT', item: '877', skip: 0, top: 50 });
    expect(plan.total).toBe(2);
    expect(plan.rows.every((r) => r.itemId === '8779190')).toBe(true);
  });
});
