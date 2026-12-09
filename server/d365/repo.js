// Repository backed by D365 F&O OData. All data the app shows comes from here.

import { notImplemented } from '../../shared/errors.js';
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

const CHUNK = 20; // order numbers per "or" filter – keeps URLs well under limits
const INSERT_CONCURRENCY = 4;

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

export function createD365Repo(client, { company, entities: E, bufferUserField, bufferFields = {}, bufferOrderBy = 'SalesLineGroupId desc' }, logger) {
  const BF = { origSalesId: 'OrigSalesId', ...bufferFields };
  // Without a user field (testing) every row is shown and nothing is stamped.
  const userFilter = (user) => (bufferUserField ? ` and ${bufferUserField} eq ${odataString(user)}` : '');
  const co = `dataAreaId eq ${odataString(company)}`;
  const so = (id) => `SalesOrderNumber eq ${odataString(id)}`;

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

    async listOrdersByIds(ids) {
      const out = [];
      for (let i = 0; i < ids.length; i += CHUNK) {
        const filter = ids.slice(i, i + CHUNK).map(so).join(' or ');
        const rows = await client.getAll(E.salesHeader, { $filter: `${co} and (${filter})` });
        out.push(...rows.map(mapHeader));
      }
      return out;
    },

    async listRecentOrders(top) {
      const { value } = await client.getPage(E.salesHeader, { $filter: co, $orderby: 'SalesOrderNumber desc', $top: top });
      return value.map(mapHeader);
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

    async queryPlanAssortment({ site, warehouse, item, skip, top }) {
      const filters = [co, `InventSiteId eq ${odataString(site)}`, `InventLocationId eq ${odataString(warehouse)}`];
      if (item) filters.push(`startswith(ItemId, ${odataString(item)})`);
      const { value, count } = await client.getPage(E.planAssortment, {
        $filter: filters.join(' and '),
        $orderby: 'ItemId',
        $top: top,
        $skip: skip,
        $count: 'true',
      });
      return { rows: value.map(mapPlanAssortment), total: count ?? value.length };
    },
  };
}
