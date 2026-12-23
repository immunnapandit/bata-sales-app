// Repository backed by D365 F&O OData. All data the app shows comes from here.

import { notImplemented } from '../../shared/errors.js';
import { ORDER_STATUS } from '../../shared/statuses.js';
import { odataString } from './client.js';
import {
  mapBuffer,
  mapHeader,
  mapLine,
  mapLineGroup,
  mapDiscountLine,
  summarizeDiscounts,
  mapPlanAssortment,
} from './mappers.js';

// D365 SalesStatus enum: "Open order" is Backorder.
const VIEW_STATUS = { open: 'Backorder', invoiced: 'Invoiced' };
const statusFilter = (view) => (VIEW_STATUS[view] ? `SalesOrderStatus eq Microsoft.Dynamics.DataEntities.SalesStatus'${VIEW_STATUS[view]}'` : '');
// Only the fields the order list shows. SalesOrderHeadersV2 has 200+ fields, some computed,
// so asking for these few makes the list call much lighter.
const LIST_SELECT = [
  'dataAreaId', 'SalesOrderNumber', 'OrderingCustomerAccountNumber', 'SalesOrderName', 'InvoiceCustomerAccountNumber',
  'SalesOrderStatus', 'SalesOrderProcessingStatus', 'OrderCreationDateTime', 'RequestedReceiptDate',
  'DefaultShippingSiteId', 'DefaultShippingWarehouseId', 'OrderTotalAmount',
].join(',');

const FALLBACK_READ_FACTOR = 5;
const CHUNK = 20; // order numbers per "or" filter – keeps URLs well under limits
const INSERT_CONCURRENCY = 4; // one-by-one inserts (BUFFER_INSERT_MODE=single)
const INSERT_BATCH_SIZE = 100; // rows per OData $batch request

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// Plan assortment fields that are plain columns (no computed SizeAvailQty / AvailPhysicalPerPair).
const PLAN_BASE_FIELDS = [
  'ItemId', 'AvailPhysical', 'EYVPlanNumber', 'EYVAssortmentNumber', 'EYVBataBatchNumber', 'EYVAssortmentId', 'NoOfPairsVal',
  'InventDim_InventLocationId', 'InventDim_InventSiteId', 'InventDim_wMSLocationId', 'InventBatch_inventBatchId',
].join(',');

export function createD365Repo(client, { company, entities: E, bufferUserField, bufferFields = {}, bufferOrderBy = 'SalesLineGroupId desc', insertMode = 'batch' }, logger) {
  const BF = { origSalesId: 'OrigSalesId', ...bufferFields };
  // Without a user field (testing) every row is shown and nothing is stamped.
  const userFilter = (user) => (bufferUserField ? ` and ${bufferUserField} eq ${odataString(user)}` : '');
  const co = `dataAreaId eq ${odataString(company)}`;
  const so = (id) => `SalesOrderNumber eq ${odataString(id)}`;

  // Order list query, made as light as D365 allows. If D365 rejects the field list or the
  // status filter (400, e.g. a field missing on this environment), it falls back step by step
  // and remembers what worked, so the list keeps working instead of failing.
  let planCompanyField = 'InventSumDataAreaId';
  let planMode = 0;
  let listMode = 0; // 0: $select + status filter, 1: status filter only, 2: neither (filter here)
  async function listHeaders(base, view) {
    const sf = statusFilter(view);
    for (;;) {
      const q = { ...base };
      const filterHere = listMode === 2 && sf;
      if (listMode < 2 && sf) q.$filter = `${base.$filter} and ${sf}`;
      if (listMode === 0) q.$select = LIST_SELECT;
      // Filtering here means D365 returns every status, so read further back to still fill the list.
      if (filterHere && base.$top) q.$top = base.$top * FALLBACK_READ_FACTOR;
      try {
        const rows = base.$top ? (await client.getPage(E.salesHeader, q)).value : await client.getAll(E.salesHeader, q);
        const mapped = rows.map(mapHeader);
        if (!filterHere) return mapped;
        const wanted = mapped.filter((o) => o.status === (view === 'open' ? ORDER_STATUS.OPEN : ORDER_STATUS.INVOICED));
        return base.$top ? wanted.slice(0, base.$top) : wanted;
      } catch (err) {
        if (err.upstreamStatus !== 400 || listMode >= 2) throw err;
        listMode += 1;
        logger?.warn('order list query rejected by D365, using a simpler query', { mode: listMode, error: err.message });
      }
    }
  }

  return {
    async listBuffer(user) {
      const rows = await client.getAll(E.buffer, {
        $filter: `${co}${userFilter(user)}`,
        $orderby: bufferOrderBy,
      });
      return rows.map((r) => mapBuffer(r, bufferUserField, bufferFields));
    },

    async listBufferOrderIds(user) {
      if (!BF.origSalesId) return [];
      const rows = await client.getAll(E.buffer, {
        $filter: `${co}${userFilter(user)} and ${BF.origSalesId} ne ''`,
        $select: BF.origSalesId,
      });
      return [...new Set(rows.map((r) => r[BF.origSalesId]).filter(Boolean))];
    },

    async insertBufferRows(user, payloads) {
      const toBody = (payload) => ({ dataAreaId: company, ...payload, ...(bufferUserField ? { [bufferUserField]: user } : {}) });
      const toResult = (r) => (r.ok ? { ok: true, record: r.record ? mapBuffer(r.record, bufferUserField, bufferFields) : null } : { ok: false, error: r.error });

      if (insertMode === 'batch' && typeof client.batchPost === 'function') {
        const out = [];
        for (let i = 0; i < payloads.length; i += INSERT_BATCH_SIZE) {
          const chunk = payloads.slice(i, i + INSERT_BATCH_SIZE);
          try {
            const results = await client.batchPost(E.buffer, chunk.map(toBody));
            results.forEach((r) => !r.ok && logger?.warn('buffer insert failed', { error: r.error }));
            out.push(...results.map(toResult));
          } catch (err) {
            // The whole request failed (busy, timeout, sign-in): every row of this chunk is reported.
            logger?.warn('buffer batch insert failed', { rows: chunk.length, error: err.message });
            const error = err.code === 'D365_UNREACHABLE' ? `${err.message} Check the upload list before sending these rows again.` : err.message;
            out.push(...chunk.map(() => ({ ok: false, error })));
          }
        }
        return out;
      }

      return mapLimit(payloads, INSERT_CONCURRENCY, async (payload) => {
        try {
          const created = await client.post(E.buffer, { dataAreaId: company, ...payload, ...(bufferUserField ? { [bufferUserField]: user } : {}) });
          return { ok: true, record: created ? mapBuffer(created, bufferUserField, bufferFields) : null };
        } catch (err) {
          logger?.warn('buffer insert failed', { error: err.message });
          return { ok: false, error: err.message };
        }
      });
    },

    async listOrdersByIds(ids, view = 'all') {
      const out = [];
      for (let i = 0; i < ids.length; i += CHUNK) {
        const filter = ids.slice(i, i + CHUNK).map(so).join(' or ');
        const rows = await listHeaders({ $filter: `${co} and (${filter})` }, view);
        out.push(...rows);
      }
      return out;
    },

    async listRecentOrders(top, view = 'all') {
      return listHeaders({ $filter: co, $orderby: 'SalesOrderNumber desc', $top: top }, view);
    },

    async getOrder(salesId) {
      const { value } = await client.getPage(E.salesHeader, { $filter: `${co} and ${so(salesId)}`, $top: 1 });
      return value.length ? mapHeader(value[0]) : null;
    },

    async getLines(salesId) {
      const rows = await client.getAll(E.salesLine, { $filter: `${co} and ${so(salesId)}`, $orderby: 'LineNumber' });
      return rows.map(mapLine);
    },

    async getLineGroups(salesId) {
      // EYVSalesAssortments joins EYVSalesLineGrpTable (line group) with EYVSalesLineGrpDetail
      // (one row per RowType, sizes as columns). One entity row = line group fields + one detail row.
      // SourceRefId holds the sales order number.
      const rows = await client.getAll(E.lineGroup, { $filter: `${co} and SourceRefId eq ${odataString(salesId)}` });
      const groups = new Map();
      for (const r of rows) {
        const key = `${r.SourceRecId ?? ''}|${r.LineGroup ?? ''}`;
        if (!groups.has(key)) groups.set(key, r);
      }
      return [...groups.values()].map((g) => mapLineGroup(g, rows)).sort((a, b) => a.lineGroup.localeCompare(b.lineGroup));
    },

    async getDiscounts(salesId) {
      const rows = await client.getAll(E.discount, { $filter: `${co} and SalesId eq ${odataString(salesId)}`, $orderby: 'LineNum' });
      const lines = rows.map(mapDiscountLine);
      return { summary: summarizeDiscounts(lines), lines };
    },

    async cancelLineGroup() {
      // Needs the Cancel Line Group logic exposed as a custom service or OData action.
      throw notImplemented('Cancel line group is not connected to D365 yet');
    },

    async listSites() {
      const [sites, warehouses] = await Promise.all([
        client.getAll(E.sites, { $filter: co, $select: 'SiteId,SiteName' }),
        client.getAll(E.warehouses, { $filter: co, $select: 'WarehouseId,WarehouseName,OperationalSiteId' }),
      ]);
      return sites
        .map((s) => ({
          site: s.SiteId,
          name: s.SiteName || s.SiteId,
          warehouses: warehouses
            .filter((w) => w.OperationalSiteId === s.SiteId)
            .map((w) => ({ warehouse: w.WarehouseId, name: w.WarehouseName || w.WarehouseId }))
            .sort((a, b) => a.warehouse.localeCompare(b.warehouse)),
        }))
        .filter((s) => s.warehouses.length)
        .sort((a, b) => a.site.localeCompare(b.site));
    },

    // EYVPlanAssortmentViewEntity (public name PlanAssortmentViews): on-hand stock per batch, a
    // view over InventSum with Group By and two computed fields. Such views can make D365's SQL
    // fail ("Cannot select a record in ... The SQL database has issued an error") on $count,
    // the computed fields, or $orderby/$skip paging. So the query starts complete and, on a D365
    // error, steps down to lighter forms and remembers the one that works:
    //   0: $count + all fields + $orderby/$skip     1: no $count (reads one extra row instead)
    //   2: also no computed fields (cartons worked out here)   3: also no $orderby/$skip (paged here, D365 order)
    // Its company field is InventSumDataAreaId; if D365 rejects it (400), dataAreaId is used.
    async queryPlanAssortment({ site, warehouse, item, skip, top }) {
      for (;;) {
        const filters = [
          `${planCompanyField} eq ${odataString(company)}`,
          `InventDim_InventSiteId eq ${odataString(site)}`,
          `InventDim_InventLocationId eq ${odataString(warehouse)}`,
        ];
        if (item) filters.push(`startswith(ItemId, ${odataString(item)})`);
        const mode = planMode;
        const q = { $filter: filters.join(' and ') };
        if (mode === 0) q.$count = 'true';
        if (mode >= 2) q.$select = PLAN_BASE_FIELDS;
        if (mode < 3) {
          q.$orderby = 'ItemId';
          q.$skip = skip;
          q.$top = mode === 0 ? top : top + 1;
        } else {
          q.$top = skip + top + 1;
        }
        try {
          const { value, count } = await client.getPage(E.planAssortment, q);
          // In mode 3 D365's own row order is kept (sorting only the rows read would scramble pages).
          let rows = mode < 3 ? value : value.slice(skip);
          if (mode === 0) return { rows: rows.map(mapPlanAssortment), total: count ?? skip + rows.length };
          const more = rows.length > top;
          rows = rows.slice(0, top);
          // Without $count the exact total is unknown: report one more than shown while there is a next page.
          return { rows: rows.map(mapPlanAssortment), total: skip + rows.length + (more ? 1 : 0), totalKnown: false };
        } catch (err) {
          if (err.upstreamStatus === 400 && planCompanyField !== 'dataAreaId') {
            logger?.warn('plan assortment company field rejected by D365, using dataAreaId', { error: err.message });
            planCompanyField = 'dataAreaId';
            continue;
          }
          if (err.upstreamStatus !== 500 || planMode >= 3) throw err; // not on 429/503 throttling
          planMode += 1;
          logger?.warn('plan assortment query failed in D365, using a lighter query', { mode: planMode, error: err.message });
        }
      }
    },
  };
}
