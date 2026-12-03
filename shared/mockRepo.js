// In-memory repository with the same interface as the D365 repository
// (server/d365/repo.js). Used for local development, tests and the demo preview.

import { createMockDb } from './mockData.js';
import { BUFFER_STATUS, ORDER_STATUS, LINE_GROUP_STATUS } from './statuses.js';

const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

/**
 * @param {object} [opts]
 * @param {number} [opts.latencyMs]        artificial delay per call (demo feel)
 * @param {number} [opts.processingDelayMs] how long "D365 batch" takes to process inserted rows
 * @param {number} [opts.errorRate]        share of uploaded sales orders the fake batch rejects
 */
export function createMockRepo({ latencyMs = 0, processingDelayMs = 8000, errorRate = 0.2, db = createMockDb() } = {}) {
  const wait = () => sleep(latencyMs);

  function scheduleProcessing(records) {
    setTimeout(() => {
      const groups = new Map();
      for (const rec of records) {
        const key = `${rec.salesOrderRef}|${rec.custAccount}|${rec.site}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(rec);
      }
      for (const recs of groups.values()) {
        const now = new Date().toISOString();
        if (Math.random() < errorRate) {
          recs.forEach((r) =>
            Object.assign(r, {
              status: BUFFER_STATUS.ERROR,
              errorMessage: 'Duplicate Assortment code for the line group',
              modifiedDateTime: now,
            })
          );
          continue;
        }
        const so = db.buildOrder(recs[0].custAccount, recs[0].site);
        so.createdDateTime = now;
        recs.forEach((r) => Object.assign(r, { status: BUFFER_STATUS.PROCESSED, origSalesId: so.salesId, modifiedDateTime: now }));
      }
    }, processingDelayMs);
  }

  return {
    async listBuffer(user) {
      await wait();
      return clone(
        db.bufferRows
          .filter((r) => r.submittedBy === user)
          .sort((a, b) => b.createdDateTime.localeCompare(a.createdDateTime))
      );
    },

    async listBufferOrderIds(user) {
      return [...new Set(db.bufferRows.filter((r) => r.submittedBy === user && r.origSalesId).map((r) => r.origSalesId))];
    },

    async insertBufferRows(user, payloads) {
      await wait();
      const now = new Date().toISOString();
      const created = payloads.map((p) => {
        const seq = db.nextBufferSeq();
        const rec = {
          recId: String(5637144576 + seq),
          salesGroupRef: `SOLG${String(seq).padStart(9, '0')}`,
          salesOrderRef: p.SalesOrder,
          custAccount: p.CustAccount,
          itemId: p.ItemId,
          qty: p.Qty,
          assortmentType: p.AssortmentType ?? '',
          channel: p.Channel ?? '',
          site: p.InventSiteId,
          warehouse: p.InventLocationId,
          location: p.WMSLocationId ?? '',
          deliveryDate: p.DeliveryDate ?? '',
          noOfCartons: p.NoOfCartons ?? 0,
          ticketNumber: p.TicketNumber ?? '',
          status: BUFFER_STATUS.INSERTED,
          errorMessage: '',
          origSalesId: '',
          freightBilling: false,
          isMutatedLine: false,
          assortmentCode: p.ItemId,
          style: '',
          createdDateTime: now,
          modifiedDateTime: now,
          submittedBy: user,
        };
        db.bufferRows.push(rec);
        return rec;
      });
      scheduleProcessing(created);
      return created.map((rec) => ({ ok: true, record: clone(rec) }));
    },

    async listOrdersByIds(ids) {
      await wait();
      const set = new Set(ids);
      return clone(db.salesOrders.filter((o) => set.has(o.salesId)));
    },

    async getOrder(salesId) {
      await wait();
      return clone(db.salesOrders.find((o) => o.salesId === salesId) ?? null);
    },

    async getLines(salesId) {
      await wait();
      return clone(db.linesBySo[salesId] ?? []);
    },

    async getLineGroups(salesId) {
      await wait();
      return clone(db.lineGroupsBySo[salesId] ?? []);
    },

    async getDiscounts(salesId) {
      await wait();
      return clone(db.discountBySo[salesId] ?? { summary: {}, lines: [] });
    },

    async cancelLineGroup(salesId, lineGroup) {
      await wait();
      const g = (db.lineGroupsBySo[salesId] ?? []).find((x) => x.lineGroup === lineGroup);
      g.cancelQty = g.totalQty;
      g.remainingQty = 0;
      g.status = LINE_GROUP_STATUS.CANCELLED;
      for (const l of db.linesBySo[salesId] ?? []) {
        if (l.lineGroup === lineGroup) {
          l.lineStatus = ORDER_STATUS.CANCELLED;
          l.netAmount = 0;
        }
      }
      const d = db.discountBySo[salesId];
      if (d) {
        const cancelled = new Set((db.linesBySo[salesId] ?? []).filter((l) => l.lineGroup === lineGroup).map((l) => l.lineNum));
        d.lines = d.lines.filter((l) => !cancelled.has(l.lineNum));
        const sum = (k) => +d.lines.reduce((a, r) => a + r[k], 0).toFixed(2);
        d.summary = { trade: sum('trade'), scheme: sum('scheme'), ncb: sum('ncb'), cash: sum('cash'), freight: sum('freight'), total: sum('totalDiscount') };
      }
      return clone(g);
    },

    async listSites() {
      await wait();
      return db.SITES.map((s) => ({ site: s.site, name: s.site, warehouses: [{ warehouse: s.warehouse, name: s.warehouse }] }));
    },

    async queryPlanAssortment({ site, warehouse, item, skip, top }) {
      await sleep(latencyMs * 2);
      const all = db.planAssortment.filter(
        (r) => r.site === site && r.warehouse === warehouse && (!item || r.itemId.startsWith(item))
      );
      return { rows: clone(all.slice(skip, skip + top)), total: all.length };
    },
  };
}
