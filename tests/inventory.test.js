import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { checkStock, stockQueries, ordersWithoutStock, rowWarehouse, rowAssortment, STOCK } from '../shared/inventoryCheck.js';
import { createSalesService } from '../shared/salesService.js';
import { createApp } from '../server/app.js';
import { readConfig } from '../server/config.js';
import { createFakeRepo, ALICE } from './support/fakeRepo.js';

const row = (o) => ({ SalesId: 'SO-1', CustAccount: 'C1', ItemId: '3519182', SalesQty: 30, NoOfCartons: 1, ShipFrom: 'GUW-GT', Channel: 'W', ...o });
const stock = [
  { itemId: '3519182', warehouse: 'GUW-GT', available: 60, pairsPerCarton: 30 },
  { itemId: '4315382', warehouse: 'GUW-GT', available: 10, pairsPerCarton: 24 },
];

describe('stock check rules', () => {
  it('uses Warehouse, or Ship from when Warehouse is empty', () => {
    expect(rowWarehouse({ ShipFrom: 'GUW-GT' })).toBe('GUW-GT');
    expect(rowWarehouse({ Warehouse: 'KOL-GT', ShipFrom: 'GUW-GT' })).toBe('KOL-GT');
  });

  it('asks D365 once per warehouse for the distinct items', () => {
    expect(stockQueries([row(), row(), row({ ItemId: '4315382' }), row({ ShipFrom: 'KOL-GT' })])).toEqual([
      { warehouse: 'GUW-GT', items: ['3519182', '4315382'] },
      { warehouse: 'KOL-GT', items: ['3519182'] },
    ]);
  });

  it('adds up the whole file per warehouse + item before comparing', () => {
    // 2 rows x 30 = 60 pairs, 60 in stock: fine. A third row makes it 90 > 60: every row of the item is short.
    expect(checkStock([row(), row()], stock).rows.map((r) => r.status)).toEqual([STOCK.OK, STOCK.OK]);
    const res = checkStock([row(), row(), row({ SalesId: 'SO-2' })], stock);
    expect(res.rows.map((r) => r.status)).toEqual([STOCK.SHORT, STOCK.SHORT, STOCK.SHORT]);
    expect(res.rows[0].message).toBe('The file asks for 90 pairs of item 3519182 from GUW-GT; 60 available');
    expect(res.summary).toEqual({ ok: 0, short: 3, none: 0, unknown: 0 });
  });

  it('reports no stock, and rows it cannot check', () => {
    const res = checkStock([row({ ItemId: '9999999' }), row({ ShipFrom: '' })], stock);
    expect(res.rows[0]).toMatchObject({ status: STOCK.NONE, message: 'No stock of item 9999999 in GUW-GT' });
    expect(res.rows[1].status).toBe(STOCK.UNKNOWN);
  });

  it('checks cartons of the same pack size when stock has pairs per carton', () => {
    // 24 pairs in 1 carton asked; stock: 10 pairs in 24-pair cartons -> pairs short first.
    expect(checkStock([row({ ItemId: '4315382', SalesQty: 24 })], stock).rows[0].status).toBe(STOCK.SHORT);
    // 60 pairs in stock as 30-pair cartons (2 cartons); asking 2 cartons of 20 pairs = 40 pairs: pairs fine, pack missing.
    const res = checkStock([row({ SalesQty: 40, NoOfCartons: 2 })], stock);
    expect(res.rows[0].status).toBe(STOCK.SHORT);
    expect(res.rows[0].message).toContain('2 cartons of 20 pairs');
  });

  it('reads the assortment code from ItemAltCode (same form as EYVAssortmentNumber)', () => {
    expect(rowAssortment({ ItemAltCode: '3519182-110/6_120/8_130/8_010/8-(110*010)-30' })).toBe('3519182-110/6_120/8_130/8_010/8');
    expect(rowAssortment({ ItemAltCode: '5614008-070/20-(070*070)-20' })).toBe('5614008-070/20');
    expect(rowAssortment({ AssortmentCode: 'A1', ItemAltCode: 'x' })).toBe('A1');
    expect(rowAssortment({})).toBe('');
  });

  it('checks the assortment when stock carries assortment numbers', () => {
    const st = [
      { itemId: '3519182', warehouse: 'GUW-GT', available: 30, pairsPerCarton: 30, assortmentNumber: '3519182-110/6_120/8_130/8_010/8' },
      { itemId: '3519182', warehouse: 'GUW-GT', available: 100, pairsPerCarton: 20, assortmentNumber: '3519182-110/5_120/5_130/5_010/5' },
    ];
    const alt = '3519182-110/6_120/8_130/8_010/8-(110*010)-30';
    // 30 pairs of that assortment in stock: one row fine, two rows short (although the item has 130 pairs).
    expect(checkStock([row({ ItemAltCode: alt })], st).rows[0].status).toBe(STOCK.OK);
    const two = checkStock([row({ ItemAltCode: alt }), row({ ItemAltCode: alt, SalesId: 'SO-2' })], st).rows[0];
    expect(two).toMatchObject({ status: STOCK.SHORT, message: 'The file asks for 60 pairs of assortment 3519182-110/6_120/8_130/8_010/8 from GUW-GT; 30 available' });
    // An assortment the warehouse does not hold at all.
    const none = checkStock([row({ ItemAltCode: '3519182-110/4_120/4-(110*120)-8', SalesQty: 8 })], st).rows[0];
    expect(none.status).toBe(STOCK.NONE);
    expect(none.message).toContain('item 3519182 has 130 pairs in other assortments');
  });

  it('lists the sales orders that have a line without stock', () => {
    const rows = [row(), row({ SalesId: 'SO-2', ItemId: '9999999' }), row({ SalesId: 'SO-2' })];
    expect([...ordersWithoutStock(rows, checkStock(rows, stock).rows)]).toEqual(['SO-2']);
  });
});

describe('stock check in the service', () => {
  it('warn mode: checkInventory reports, upload still sends everything', async () => {
    const repo = createFakeRepo();
    repo.db.stock = stock;
    const service = createSalesService(repo, { inventoryCheck: 'warn' });
    const check = await service.checkInventory([row(), row({ ItemId: '9999999' })]);
    expect(check).toMatchObject({ available: true, mode: 'warn', summary: { ok: 1, none: 1 } });
    const res = await service.uploadRows(ALICE, [row(), row({ ItemId: '9999999' })]);
    expect(res.every((r) => r.ok)).toBe(true);
  });

  it('block mode: the whole order with a short line stays out, other orders go in', async () => {
    const repo = createFakeRepo();
    repo.db.stock = stock;
    const service = createSalesService(repo, { inventoryCheck: 'block' });
    const res = await service.uploadRows(ALICE, [row(), row({ SalesId: 'SO-2', ItemId: '9999999' }), row({ SalesId: 'SO-2' })]);
    expect(res.map((r) => r.ok)).toEqual([true, false, false]);
    expect(res[1].error).toBe('Not enough stock: No stock of item 9999999 in GUW-GT');
    expect(res[2].error).toContain('another line of sales order SO-2');
  });

  it('when D365 stock cannot be read: the check says so and block mode lets rows through', async () => {
    const repo = createFakeRepo();
    repo.db.stockError = 'Cannot select a record in Sub Query (Subquery)';
    const service = createSalesService(repo, { inventoryCheck: 'block' });
    const check = await service.checkInventory([row()]);
    expect(check.available).toBe(false);
    expect(check.reason).toContain('Cannot select a record');
    expect((await service.uploadRows(ALICE, [row()]))[0].ok).toBe(true);
  });

  it('off mode does not read stock', async () => {
    const service = createSalesService(createFakeRepo(), { inventoryCheck: 'off' });
    expect(await service.checkInventory([row()])).toMatchObject({ available: false, mode: 'off' });
  });
});

describe('stock check API', () => {
  it('POST /api/inventory/check and /me tell the mode', async () => {
    const cfg = readConfig({ NODE_ENV: 'test', AUTH_MODE: 'easyauth', DIST_DIR: '/nonexistent', FO_URL: 'https://fo.test', TENANT_ID: 't', CLIENT_ID: 'c', CLIENT_SECRET: 's', UPLOAD_INVENTORY_CHECK: 'block' });
    const repo = createFakeRepo();
    repo.db.stock = stock;
    const { app } = createApp({ config: cfg, repo });
    const me = await request(app).get('/api/me').set('x-ms-client-principal-name', ALICE);
    expect(me.body.inventoryCheck).toBe('block');
    const res = await request(app).post('/api/inventory/check').set('x-ms-client-principal-name', ALICE).send({ rows: [row()] });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ available: true, mode: 'block', rows: [{ status: 'ok' }] });
    const bad = await request(app).post('/api/inventory/check').set('x-ms-client-principal-name', ALICE).send({ rows: [] });
    expect(bad.status).toBe(400);
  });
});
