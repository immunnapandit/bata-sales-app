import { describe, it, expect, beforeEach } from 'vitest';
import { createSalesService } from '../shared/salesService.js';
import { createMockRepo } from '../shared/mockRepo.js';

const ME = 'demo.sales@bata.com';
const OTHER = 'other.user@bata.com';

let svc;
beforeEach(() => {
  svc = createSalesService(createMockRepo({ processingDelayMs: 60_000 }), { maxUploadRows: 5 });
});

describe('sales service', () => {
  it('only lists the caller’s own uploads', async () => {
    const mine = await svc.listBuffer(ME);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((r) => r.submittedBy === ME)).toBe(true);
  });

  it('lists only orders created from the caller’s uploads', async () => {
    const mine = await svc.listOrders(ME);
    const theirs = await svc.listOrders(OTHER);
    const mineIds = new Set(mine.map((o) => o.salesId));
    expect(mine.length).toBeGreaterThan(0);
    expect(theirs.some((o) => mineIds.has(o.salesId))).toBe(false);
  });

  it('refuses to open another user’s order with 404', async () => {
    const [theirs] = await svc.listOrders(OTHER);
    await expect(svc.getOrder(ME, theirs.salesId)).rejects.toMatchObject({ status: 404 });
    await expect(svc.getLines(ME, theirs.salesId)).rejects.toMatchObject({ status: 404 });
    await expect(svc.cancelLineGroup(ME, theirs.salesId, 'x')).rejects.toMatchObject({ status: 404 });
  });

  it('opens the caller’s own order with lines, groups and discounts', async () => {
    const [mine] = await svc.listOrders(ME);
    const [order, lines, groups, discounts] = await Promise.all([
      svc.getOrder(ME, mine.salesId),
      svc.getLines(ME, mine.salesId),
      svc.getLineGroups(ME, mine.salesId),
      svc.getDiscounts(ME, mine.salesId),
    ]);
    expect(order.salesId).toBe(mine.salesId);
    expect(lines.length).toBeGreaterThan(0);
    expect(groups[0].sizes.length).toBeGreaterThan(0);
    expect(discounts.summary).toHaveProperty('total');
  });

  it('upload: validates every row, inserts the good ones, stamps the user', async () => {
    const res = await svc.uploadRows(ME, [
      { SalesOrder: 'A', CustAccount: 'C', ItemId: 'I', Qty: 2, InventSiteId: 'JAM', InventLocationId: 'JAM-GT', SubmittedBy: 'someone.else@x.com' },
      { SalesOrder: 'B', Qty: 'x' },
    ]);
    expect(res[0].ok).toBe(true);
    expect(res[0].record.submittedBy).toBe(ME);
    expect(res[1].ok).toBe(false);
    expect(res[1].error).toMatch(/Customer account is required/);
  });

  it('upload: rejects empty and oversized files', async () => {
    await expect(svc.uploadRows(ME, [])).rejects.toMatchObject({ status: 400 });
    await expect(svc.uploadRows(ME, 'nope')).rejects.toMatchObject({ status: 400 });
    await expect(svc.uploadRows(ME, new Array(6).fill({}))).rejects.toMatchObject({ status: 400 });
  });

  it('cancel line group: works once on an open order, then conflicts', async () => {
    const orders = await svc.listOrders(ME);
    const open = orders.find((o) => o.status === 'Open order');
    const groups = await svc.getLineGroups(ME, open.salesId);
    const g = groups.find((x) => x.status !== 'Cancelled');
    const cancelled = await svc.cancelLineGroup(ME, open.salesId, g.lineGroup);
    expect(cancelled.status).toBe('Cancelled');
    await expect(svc.cancelLineGroup(ME, open.salesId, g.lineGroup)).rejects.toMatchObject({ status: 409 });
  });

  it('plan assortment: requires site and warehouse and checks paging', async () => {
    await expect(svc.planAssortment({ site: 'JAM' })).rejects.toMatchObject({ status: 400 });
    await expect(svc.planAssortment({ site: 'JAM', warehouse: 'JAM-GT', pageSize: 10_000 })).rejects.toMatchObject({ status: 400 });
    const res = await svc.planAssortment({ site: 'JAM', warehouse: 'JAM-GT', page: 1, pageSize: 10 });
    expect(res.rows).toHaveLength(10);
    expect(res.rows.every((r) => r.site === 'JAM' && r.warehouse === 'JAM-GT')).toBe(true);
    expect(res.total).toBeGreaterThan(10);
  });
});
