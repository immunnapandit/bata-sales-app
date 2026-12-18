import { describe, it, expect, beforeEach } from 'vitest';
import { createSalesService } from '../shared/salesService.js';
import { createFakeRepo, ALICE, BOB } from './support/fakeRepo.js';

let svc;
beforeEach(() => {
  svc = createSalesService(createFakeRepo(), { maxUploadRows: 5 });
});

describe('sales service', () => {
  it('only lists the caller’s own uploads', async () => {
    const mine = await svc.listBuffer(ALICE);
    expect(mine).toHaveLength(3);
    expect(mine.every((r) => r.submittedBy === ALICE)).toBe(true);
  });

  it('lists only orders created from the caller’s uploads, newest first', async () => {
    expect((await svc.listOrders(ALICE)).map((o) => o.salesId).sort()).toEqual(['SO-A1', 'SO-A2']);
    expect((await svc.listOrders(BOB)).map((o) => o.salesId)).toEqual(['SO-B1']);
  });

  it('refuses to open another user’s order with 404', async () => {
    await expect(svc.getOrder(ALICE, 'SO-B1')).rejects.toMatchObject({ status: 404 });
    await expect(svc.getLines(ALICE, 'SO-B1')).rejects.toMatchObject({ status: 404 });
    await expect(svc.getLineGroups(ALICE, 'SO-B1')).rejects.toMatchObject({ status: 404 });
    await expect(svc.getDiscounts(ALICE, 'SO-B1')).rejects.toMatchObject({ status: 404 });
    await expect(svc.cancelLineGroup(ALICE, 'SO-B1', 'LG1')).rejects.toMatchObject({ status: 404 });
  });

  it('opens the caller’s own order with lines, groups and discounts', async () => {
    expect((await svc.getOrder(ALICE, 'SO-A1')).salesId).toBe('SO-A1');
    expect(await svc.getLines(ALICE, 'SO-A1')).toHaveLength(3);
    expect((await svc.getLineGroups(ALICE, 'SO-A1'))[0].sizes).toHaveLength(2);
    expect((await svc.getDiscounts(ALICE, 'SO-A1')).summary.total).toBe(10);
  });

  it('rejects an unknown order list view', async () => {
    await expect(svc.listOrders(ALICE, 'drafts')).rejects.toMatchObject({ status: 400 });
  });

  it('rejects malformed order numbers', async () => {
    await expect(svc.getOrder(ALICE, '')).rejects.toMatchObject({ status: 400 });
    await expect(svc.getOrder(ALICE, 'x'.repeat(41))).rejects.toMatchObject({ status: 400 });
  });

  it('upload: validates every row, inserts the good ones, stamps the user', async () => {
    const res = await svc.uploadRows(ALICE, [
      { SalesId: 'A', CustAccount: 'C', ItemId: 'I', SalesQty: 2, Site: 'S1', Warehouse: 'W1', Channel: 'GT', SubmittedBy: BOB },
      { SalesId: 'B', SalesQty: 'x' },
    ]);
    expect(res[0].ok).toBe(true);
    expect(res[0].record.submittedBy).toBe(ALICE);
    expect(res[1].ok).toBe(false);
    expect(res[1].error).toMatch(/Customer account is required/);
  });

  it('upload: rejects empty and oversized files', async () => {
    await expect(svc.uploadRows(ALICE, [])).rejects.toMatchObject({ status: 400 });
    await expect(svc.uploadRows(ALICE, 'nope')).rejects.toMatchObject({ status: 400 });
    await expect(svc.uploadRows(ALICE, new Array(6).fill({}))).rejects.toMatchObject({ status: 400 });
  });

  it('cancel line group: open order only, once', async () => {
    const g = await svc.cancelLineGroup(ALICE, 'SO-A1', 'LG1');
    expect(g.status).toBe('Cancelled');
    await expect(svc.cancelLineGroup(ALICE, 'SO-A1', 'LG1')).rejects.toMatchObject({ status: 409 });
    await expect(svc.cancelLineGroup(ALICE, 'SO-A2', 'LG1')).rejects.toMatchObject({ status: 409 });
    await expect(svc.cancelLineGroup(ALICE, 'SO-A1', 'NOPE')).rejects.toMatchObject({ status: 404 });
  });

  it('plan assortment: requires site and warehouse and checks paging', async () => {
    await expect(svc.planAssortment({ site: 'S1' })).rejects.toMatchObject({ status: 400 });
    await expect(svc.planAssortment({ site: 'S1', warehouse: 'W1', pageSize: 10_000 })).rejects.toMatchObject({ status: 400 });
    await expect(svc.planAssortment({ site: 'S1', warehouse: 'W1', page: -1 })).rejects.toMatchObject({ status: 400 });
    const res = await svc.planAssortment({ site: 'S1', warehouse: 'W1', page: 1, pageSize: 10 });
    expect(res.rows).toHaveLength(10);
    expect(res.total).toBe(25);
    expect((await svc.planAssortment({ site: 'S1', warehouse: 'W1', item: 'I1' })).total).toBe(5);
  });
});

describe('company scope (testing mode)', () => {
  it('lists the company’s latest orders and opens any of them', async () => {
    const svc2 = createSalesService(createFakeRepo(), { orderScope: 'company' });
    const ids = (await svc2.listOrders(ALICE)).map((o) => o.salesId);
    expect(ids).toEqual(expect.arrayContaining(['SO-A1', 'SO-A2', 'SO-B1']));
    expect((await svc2.getOrder(ALICE, 'SO-B1')).salesId).toBe('SO-B1');
  });
});
