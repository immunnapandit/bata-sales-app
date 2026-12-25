import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import { buildInsights, insightsSince, monthStart } from '../shared/insights.js';
import { createApp } from '../server/app.js';
import { readConfig } from '../server/config.js';
import { createFakeRepo, ALICE, BOB } from './support/fakeRepo.js';
import { createD365Repo } from '../server/d365/repo.js';
import { withCache } from '../server/d365/cache.js';

const NOW = new Date('2026-12-20T10:00:00Z');
const o = (salesId, status, created, customerAccount = 'C1', warehouse = 'GUW-GT') => ({ salesId, status, createdDateTime: created, customerAccount, customerName: customerAccount === 'C1' ? 'Bata Store One' : '', warehouse });
const orders = [
  o('SO-1', 'Open order', '2026-12-05T10:00:00Z'),
  o('SO-2', 'Open order', '2026-12-18T10:00:00Z', 'C2'),
  o('SO-3', 'Invoiced', '2026-11-03T10:00:00Z', 'C2', 'KOL-GT'),
  o('SO-4', 'Open order', '2026-10-01T10:00:00Z'), // 80 days open
  o('SO-5', 'Cancelled', '2026-12-10T10:00:00Z'), // not counted
  o('SO-OLD', 'Invoiced', '2026-01-10T10:00:00Z'), // before the window
];
const lines = [
  { salesId: 'SO-1', itemId: '3519182', qty: 30, amount: 3000 },
  { salesId: 'SO-1', itemId: '4315382', qty: 10, amount: 1000 },
  { salesId: 'SO-2', itemId: '3519182', qty: 20, amount: 2000 },
  { salesId: 'SO-3', itemId: '3519182', qty: 60, amount: 6000 },
  { salesId: 'SO-4', itemId: '5614008', qty: 20, amount: 1500 },
  { salesId: 'SO-OLD', itemId: '9', qty: 999, amount: 99999 },
];

describe('dashboard numbers', () => {
  it('window is the last 6 months, from the first of the month', () => {
    expect(insightsSince(NOW).toISOString().slice(0, 10)).toBe('2026-07-01');
    expect(monthStart(NOW, 1).toISOString().slice(0, 10)).toBe('2026-11-01');
  });

  it('works out the KPIs from orders and lines', () => {
    const r = buildInsights({ orders, lines, now: NOW });
    expect(r.hasValues).toBe(true);
    expect(r.kpis).toMatchObject({
      ordersThisMonth: 2,
      valueThisMonth: 6000,
      pairsThisMonth: 60,
      ordersLastMonth: 1,
      openOrders: 3,
      openValue: 7500,
      openOlderThan30: 1,
      invoicedOrders: 1,
      invoicedValue: 6000,
      ordersInPeriod: 4,
      avgOrderValue: 3375,
    });
    expect(r.trend.map((t) => t.month)).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
    expect(r.trend.at(-1)).toMatchObject({ orders: 2, value: 6000, pairs: 60 });
    expect(r.topItems[0]).toEqual({ itemId: '3519182', pairs: 110, value: 11000, orders: 3 });
    expect(r.topCustomers[0]).toMatchObject({ account: 'C2', orders: 2, value: 8000 });
    expect(r.oldestOpen[0]).toMatchObject({ salesId: 'SO-4', daysOpen: 80 });
    expect(r.warehouses.map((w) => w.warehouse)).toEqual(['GUW-GT', 'KOL-GT']);
  });

  it('writes insights from the numbers', () => {
    const buffer = [
      { status: 'Error', createdDateTime: '2026-12-19T10:00:00Z' },
      { status: 'Importing', createdDateTime: '2026-12-17T10:00:00Z' },
      { status: 'Processed', createdDateTime: '2026-12-17T10:00:00Z' },
    ];
    const r = buildInsights({ orders, lines, buffer, now: NOW });
    const text = r.insights.map((i) => i.text).join(' | ');
    expect(text).toContain('1 upload row is in Error');
    expect(text).toContain('waiting in D365 for more than a day');
    expect(text).toContain('older than 30 days. The oldest is SO-4 (80 days');
    expect(text).toContain('Item 3519182 is the best seller');
    expect(r.uploads).toMatchObject({ total: 3, errors: 1, waiting: 1, waitingOverADay: 1, byUser: null });
    expect(r.notes.join(' ')).toContain('BUFFER_USER_FIELD');
  });

  it('counts only when lines could not be read', () => {
    const r = buildInsights({ orders, lines: null, now: NOW });
    expect(r.hasValues).toBe(false);
    expect(r.kpis.ordersThisMonth).toBe(2);
    expect(r.kpis.valueThisMonth).toBeNull();
    expect(r.notes[0]).toContain('only counts');
  });

  it('sales per user from upload rows when the buffer has a user field', () => {
    const buffer = [
      { status: 'Processed', submittedBy: 'a@x.com', qty: 30, salesOrderRef: 'R1' },
      { status: 'Error', submittedBy: 'a@x.com', qty: 10, salesOrderRef: 'R1' },
      { status: 'Processed', submittedBy: 'b@x.com', qty: 50, salesOrderRef: 'R2' },
    ];
    const r = buildInsights({ orders, lines, buffer, userWise: true, now: NOW });
    expect(r.uploads.byUser).toEqual([
      { user: 'b@x.com', rows: 1, pairs: 50, orders: 1, processed: 1, errors: 0 },
      { user: 'a@x.com', rows: 2, pairs: 40, orders: 1, processed: 1, errors: 1 },
    ]);
  });
});

describe('dashboard data from D365', () => {
  it('reads headers since the window start and their lines, light fields only', async () => {
    const getAll = vi.fn(async (entity) =>
      entity === 'SalesOrderHeadersV2'
        ? [{ SalesOrderNumber: 'SO-1', SalesOrderStatus: 'Backorder', OrderCreationDateTime: '2026-12-05T10:00:00Z' }]
        : [{ SalesOrderNumber: 'SO-1', ItemNumber: 'I1', OrderedSalesQuantity: 5, LineAmount: 500 }]
    );
    const repo = createD365Repo({ getAll, getPage: vi.fn() }, { company: '500', entities: { salesHeader: 'SalesOrderHeadersV2', salesLine: 'SalesOrderLines' } });
    const data = await repo.salesKpiData('2026-07-01T00:00:00.000Z');
    expect(getAll.mock.calls[0][1].$filter).toBe("dataAreaId eq '500' and OrderCreationDateTime ge 2026-07-01T00:00:00.000Z");
    expect(getAll.mock.calls[1][1]).toEqual({ $filter: "dataAreaId eq '500' and RequestedShippingDate ge 2026-07-01T00:00:00.000Z", $select: 'SalesOrderNumber,ItemNumber,OrderedSalesQuantity,LineAmount' });
    expect(data.orders[0]).toMatchObject({ salesId: 'SO-1', status: 'Open order' });
    expect(data.lines).toEqual([{ salesId: 'SO-1', itemId: 'I1', qty: 5, amount: 500 }]);
  });

  it('keeps going with counts when lines fail', async () => {
    const getAll = vi.fn(async (entity) => {
      if (entity === 'SalesOrderLines') throw Object.assign(new Error('field not found'), { upstreamStatus: 400 });
      return [];
    });
    const repo = createD365Repo({ getAll, getPage: vi.fn() }, { company: '500', entities: { salesHeader: 'SalesOrderHeadersV2', salesLine: 'SalesOrderLines' } });
    const data = await repo.salesKpiData('2026-07-01T00:00:00.000Z');
    expect(data.lines).toBeNull();
    expect(data.linesError).toBe('field not found');
  });

  it('cache serves the dashboard data until it is older than the refresh time, or Refresh is pressed', async () => {
    let t = 0;
    const base = { salesKpiData: vi.fn(async () => ({ orders: [], lines: [] })) };
    const repo = withCache(base, { listRefreshMs: 1000, detailTtlMs: 1000, now: () => t });
    await repo.salesKpiData('S');
    await repo.salesKpiData('S');
    expect(base.salesKpiData).toHaveBeenCalledTimes(1);
    await repo.salesKpiData('S', { fresh: true });
    expect(base.salesKpiData).toHaveBeenCalledTimes(2);
  });
});

describe('dashboard API', () => {
  const D = { NODE_ENV: 'test', AUTH_MODE: 'easyauth', DIST_DIR: '/nonexistent', FO_URL: 'https://fo.test', TENANT_ID: 't', CLIENT_ID: 'c', CLIENT_SECRET: 's' };
  it('uploads scope counts only the user’s own orders', async () => {
    const { app } = createApp({ config: readConfig(D), repo: createFakeRepo() });
    const a = await request(app).get('/api/insights').set('x-ms-client-principal-name', ALICE);
    const b = await request(app).get('/api/insights').set('x-ms-client-principal-name', BOB);
    expect(a.status).toBe(200);
    expect(a.body.scope).toBe('uploads');
    expect(a.body.kpis.ordersInPeriod).toBeLessThanOrEqual(2);
    expect(b.body.kpis.ordersInPeriod).toBeLessThanOrEqual(1);
    expect(Array.isArray(a.body.insights)).toBe(true);
  });
});
