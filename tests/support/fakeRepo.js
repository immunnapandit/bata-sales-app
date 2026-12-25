// Test-only in-memory repository with the same interface as server/d365/repo.js.
// Small fixed fixtures, used only by the automated tests – never by the app.

const clone = (v) => JSON.parse(JSON.stringify(v));

export const ALICE = 'alice@test.local';
export const BOB = 'bob@test.local';

function fixtures() {
  const order = (salesId, status, extra = {}) => ({
    salesId,
    customerAccount: 'C001',
    customerName: 'Test Customer',
    status,
    workflowStatus: 'Approved',
    createdDateTime: '2026-12-01T10:00:00Z',
    site: 'S1',
    warehouse: 'W1',
    ...extra,
  });
  const group = (lineGroup, status = 'Approved') => ({
    lineGroup,
    status,
    totalQty: 4,
    remainingQty: 0,
    cancelQty: 0,
    sizes: [
      { size: '060', packing: 2, qty: 2 },
      { size: '070', packing: 2, qty: 2 },
    ],
  });
  const line = (lineNum, lineGroup) => ({ lineNum, lineGroup, itemId: 'I1', qty: 2, lineStatus: 'Open order', netAmount: 100 });
  const buffer = (recId, user, origSalesId, status = 'Processed') => ({
    recId,
    submittedBy: user,
    origSalesId,
    status,
    salesOrderRef: `REF-${recId}`,
    createdDateTime: `2026-12-0${recId}T10:00:00Z`,
  });

  return {
    buffer: [
      buffer('1', ALICE, 'SO-A1'),
      buffer('2', ALICE, 'SO-A2'),
      buffer('3', ALICE, '', 'Error'),
      buffer('4', BOB, 'SO-B1'),
    ],
    orders: [order('SO-A1', 'Open order'), order('SO-A2', 'Invoiced'), order('SO-B1', 'Open order')],
    lines: {
      'SO-A1': [line(1, 'LG1'), line(2, 'LG1'), line(3, 'LG2')],
      'SO-A2': [line(1, 'LG1')],
      'SO-B1': [line(1, 'LG1')],
    },
    groups: { 'SO-A1': [group('LG1'), group('LG2')], 'SO-A2': [group('LG1')], 'SO-B1': [group('LG1')] },
    discounts: { 'SO-A1': { summary: { total: 10 }, lines: [] }, 'SO-A2': { summary: { total: 0 }, lines: [] }, 'SO-B1': { summary: { total: 0 }, lines: [] } },
    sites: [{ site: 'S1', name: 'Site 1', warehouses: [{ warehouse: 'W1', name: 'Warehouse 1' }] }],
    plan: Array.from({ length: 25 }, (_, i) => ({ itemId: `I${i % 5}`, site: 'S1', warehouse: 'W1', available: i, batchNumber: `B${i}` })),
  };
}

export function createFakeRepo() {
  const db = fixtures();
  let seq = 100;

  return {
    db,
    async listBuffer(user) {
      return clone(db.buffer.filter((r) => r.submittedBy === user));
    },
    async listBufferOrderIds(user) {
      return [...new Set(db.buffer.filter((r) => r.submittedBy === user && r.origSalesId).map((r) => r.origSalesId))];
    },
    async insertBufferRows(user, payloads) {
      return payloads.map((p) => {
        const rec = { recId: String(seq++), submittedBy: user, status: 'Not processed', origSalesId: '', salesOrderRef: p.SalesId, createdDateTime: new Date().toISOString() };
        db.buffer.push(rec);
        return { ok: true, record: clone(rec) };
      });
    },
    async salesKpiData() {
      const lines = Object.entries(db.lines).flatMap(([salesId, ls]) => ls.map((l) => ({ salesId, itemId: l.itemId, qty: l.qty, amount: l.netAmount })));
      return { orders: clone(db.orders), lines, at: Date.now() };
    },
    async stockFor(warehouse, itemIds) {
      if (db.stockError) throw Object.assign(new Error(db.stockError), { upstreamStatus: 500 });
      return clone((db.stock ?? []).filter((s) => s.warehouse === warehouse && itemIds.includes(s.itemId)));
    },
    async listOrdersByIds(ids) {
      return clone(db.orders.filter((o) => ids.includes(o.salesId)));
    },
    async listRecentOrders(top) {
      return clone(db.orders.slice(0, top));
    },
    async getOrder(id) {
      return clone(db.orders.find((o) => o.salesId === id) ?? null);
    },
    async getLines(id) {
      return clone(db.lines[id] ?? []);
    },
    async getLineGroups(id) {
      return clone(db.groups[id] ?? []);
    },
    async getDiscounts(id) {
      return clone(db.discounts[id] ?? { summary: {}, lines: [] });
    },
    async cancelLineGroup(id, lineGroup) {
      const g = db.groups[id].find((x) => x.lineGroup === lineGroup);
      Object.assign(g, { status: 'Cancelled', cancelQty: g.totalQty });
      return clone(g);
    },
    async listSites() {
      return clone(db.sites);
    },
    async queryPlanAssortment({ site, warehouse, item, skip, top }) {
      const all = db.plan.filter((r) => r.site === site && r.warehouse === warehouse && (!item || r.itemId.startsWith(item)));
      return { rows: clone(all.slice(skip, skip + top)), total: all.length };
    },
  };
}
