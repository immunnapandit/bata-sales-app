// Business rules for the app. Runs on the server on top of the D365 repository.
// Every call takes the signed-in user and only returns that user's data.

import { badRequest, notFound, conflict } from './errors.js';
import { MAX_UPLOAD_ROWS, validateUploadRow } from './uploadColumns.js';
import { ORDER_STATUS, LINE_GROUP_STATUS, ORDER_VIEWS } from './statuses.js';
import { checkStock, stockQueries, ordersWithoutStock } from './inventoryCheck.js';
import { buildInsights, insightsSince } from './insights.js';

const OWNERSHIP_TTL_MS = 15_000;
const MAX_PAGE_SIZE = 500;
const COMPANY_SCOPE_LIMIT = 200;

/**
 * orderScope:
 *   'uploads' (default, production) – a user sees only sales orders created from their own uploads.
 *   'company' (testing only)        – lists the latest sales orders of the company straight from the
 *                                     standard sales order entity, so the order screens can be tested
 *                                     before the buffer entity is available.
 */
export function createSalesService(repo, { maxUploadRows = MAX_UPLOAD_ROWS, orderScope = 'uploads', inventoryCheck = 'warn', userWise = false, logger } = {}) {
  // Short cache of "which sales orders came from this user's uploads".
  const ownership = new Map();

  async function ownedOrderIds(user) {
    const hit = ownership.get(user);
    if (hit && Date.now() - hit.at < OWNERSHIP_TTL_MS) return hit.ids;
    const ids = new Set(await repo.listBufferOrderIds(user));
    ownership.set(user, { ids, at: Date.now() });
    return ids;
  }

  async function assertOwnsOrder(user, salesId) {
    if (typeof salesId !== 'string' || !salesId.trim() || salesId.length > 40) throw badRequest('Invalid sales order number');
    if (orderScope === 'company') return;
    let ids = await ownedOrderIds(user);
    if (!ids.has(salesId)) {
      ownership.delete(user); // the order may have been created a moment ago
      ids = await ownedOrderIds(user);
    }
    // 404 rather than 403 so other users' order numbers are not confirmed.
    if (!ids.has(salesId)) throw notFound(`Sales order ${salesId} was not found among your uploads`);
  }

  /**
   * Stock check for upload rows (payloads keyed by buffer field).
   * { available: true, rows, summary } or, when D365 stock could not be read, { available: false, reason }.
   */
  async function runStockCheck(rows) {
    if (typeof repo.stockFor !== 'function') return { available: false, reason: 'Stock check is not connected.' };
    try {
      const stock = [];
      for (const { warehouse, items } of stockQueries(rows)) stock.push(...(await repo.stockFor(warehouse, items)));
      return { available: true, ...checkStock(rows, stock) };
    } catch (err) {
      logger?.warn('stock check failed', { error: err.message });
      return { available: false, reason: `Stock could not be read from D365 (plan assortment): ${err.message}` };
    }
  }

  return {
    async listBuffer(user) {
      return repo.listBuffer(user);
    },

    /**
     * @param {string} user
     * @param {object[]} rows rows keyed by buffer field name
     * @returns {Promise<{index:number, ok:boolean, error?:string, problems?:string[], record?:object}[]>}
     */
    async uploadRows(user, rows) {
      if (!Array.isArray(rows) || rows.length === 0) throw badRequest('No rows to upload');
      if (rows.length > maxUploadRows) throw badRequest(`A file can have at most ${maxUploadRows} rows`);

      const results = new Array(rows.length);
      const valid = [];
      rows.forEach((row, index) => {
        const { payload, problems } = validateUploadRow(row);
        if (problems.length) results[index] = { index, ok: false, error: problems.join('; '), problems };
        else valid.push({ index, payload });
      });

      // Block mode: every row of an order with a line short of stock stays out.
      // If stock cannot be read, the rows go through (the D365 batch still validates them).
      if (inventoryCheck === 'block' && valid.length) {
        const check = await runStockCheck(valid.map((v) => v.payload));
        if (check.available) {
          const blockedOrders = ordersWithoutStock(valid.map((v) => v.payload), check.rows);
          const keep = [];
          valid.forEach((v, i) => {
            const r = check.rows[i];
            const short = r.status === 'short' || r.status === 'none';
            if (short || blockedOrders.has(v.payload.SalesId)) {
              const error = short ? `Not enough stock: ${r.message}` : `Not sent: another line of sales order ${v.payload.SalesId} does not have enough stock`;
              results[v.index] = { index: v.index, ok: false, error, problems: [error] };
            } else keep.push(v);
          });
          valid.splice(0, valid.length, ...keep);
        }
      }

      if (valid.length) {
        const inserted = await repo.insertBufferRows(
          user,
          valid.map((v) => v.payload)
        );
        inserted.forEach((r, i) => {
          results[valid[i].index] = { index: valid[i].index, ...r };
        });
      }
      ownership.delete(user);
      return results;
    },

    /**
     * @param {string} user
     * @param {'open'|'all'|'invoiced'} [view] which orders to list; each view is one D365 query
     * @param {{fresh?: boolean}} [opts] fresh: skip the server cache (Refresh button)
     */
    async listOrders(user, view = 'open', { fresh = false } = {}) {
      if (!ORDER_VIEWS.includes(view)) throw badRequest(`View must be one of: ${ORDER_VIEWS.join(', ')}`);
      if (orderScope === 'company') {
        const orders = await repo.listRecentOrders(COMPANY_SCOPE_LIMIT, view, { fresh });
        return [...orders].sort((a, b) => String(b.salesId).localeCompare(String(a.salesId), undefined, { numeric: true }));
      }
      // Always fresh: new orders appear as soon as D365 has processed an upload.
      ownership.delete(user);
      const ids = [...(await ownedOrderIds(user))];
      if (!ids.length) return [];
      const orders = await repo.listOrdersByIds(ids, view);
      return orders.sort((a, b) => String(b.createdDateTime).localeCompare(String(a.createdDateTime)));
    },

    /** Most orders one list returns in company scope (the latest ones), or null when unlimited. */
    listLimit() {
      return orderScope === 'company' ? COMPANY_SCOPE_LIMIT : null;
    },

    /** When the cached order list for a view was loaded from D365 (null when not cached). */
    listCachedAt(view) {
      return orderScope === 'company' && typeof repo.listCachedAt === 'function' ? repo.listCachedAt(view) : null;
    },

    async getOrder(user, salesId, opts = {}) {
      await assertOwnsOrder(user, salesId);
      const order = await repo.getOrder(salesId, opts);
      if (!order) throw notFound(`Sales order ${salesId} was not found in D365`);
      return order;
    },

    async getLines(user, salesId, opts = {}) {
      await assertOwnsOrder(user, salesId);
      return repo.getLines(salesId, opts);
    },

    async getLineGroups(user, salesId, opts = {}) {
      await assertOwnsOrder(user, salesId);
      return repo.getLineGroups(salesId, opts);
    },

    async getDiscounts(user, salesId, opts = {}) {
      await assertOwnsOrder(user, salesId);
      return repo.getDiscounts(salesId, opts);
    },

    async cancelLineGroup(user, salesId, lineGroup) {
      await assertOwnsOrder(user, salesId);
      if (typeof lineGroup !== 'string' || !lineGroup.trim()) throw badRequest('Line group is required');
      const [order, groups] = await Promise.all([repo.getOrder(salesId), repo.getLineGroups(salesId)]);
      if (!order) throw notFound(`Sales order ${salesId} was not found in D365`);
      if (order.status !== ORDER_STATUS.OPEN) throw conflict('Only open orders can have line groups cancelled');
      const group = groups.find((g) => g.lineGroup === lineGroup);
      if (!group) throw notFound(`Line group ${lineGroup} was not found on ${salesId}`);
      if (group.status === LINE_GROUP_STATUS.CANCELLED) throw conflict(`Line group ${lineGroup} is already cancelled`);
      return repo.cancelLineGroup(salesId, lineGroup);
    },

    async listSites() {
      return repo.listSites();
    },

    /**
     * Sales dashboard: KPIs, trend, top lists and insights. In 'uploads' scope only the user's
     * own orders count; in 'company' scope (testing) all orders of the company.
     */
    async insights(user, { fresh = false } = {}) {
      if (typeof repo.salesKpiData !== 'function') throw badRequest('The dashboard is not connected');
      const now = new Date();
      const since = insightsSince(now).toISOString();
      const [data, buffer] = await Promise.all([
        repo.salesKpiData(since, { fresh }),
        repo.listBuffer(user).catch((err) => {
          logger?.warn('dashboard upload rows could not be read', { error: err.message });
          return [];
        }),
      ]);
      let orders = data.orders;
      if (orderScope !== 'company') {
        const ids = await ownedOrderIds(user);
        orders = orders.filter((o) => ids.has(o.salesId));
      }
      return {
        ...buildInsights({ orders, lines: data.lines, buffer, userWise, now }),
        scope: orderScope,
        updatedAt: data.at ? new Date(data.at).toISOString() : now.toISOString(),
      };
    },

    /** Stock check for the upload review step. rows: upload payloads keyed by buffer field. */
    async checkInventory(rows) {
      if (!Array.isArray(rows) || rows.length === 0) throw badRequest('No rows to check');
      if (rows.length > maxUploadRows) throw badRequest(`A file can have at most ${maxUploadRows} rows`);
      if (inventoryCheck === 'off') return { available: false, reason: 'The stock check is turned off.', mode: 'off' };
      return { ...(await runStockCheck(rows)), mode: inventoryCheck };
    },

    async planAssortment({ site, warehouse, item, page = 0, pageSize = 100 }) {
      if (!site || !warehouse) throw badRequest('Select a site and a warehouse first');
      const p = Number(page);
      const size = Number(pageSize);
      if (!Number.isInteger(p) || p < 0) throw badRequest('Invalid page');
      if (!Number.isInteger(size) || size < 1 || size > MAX_PAGE_SIZE) throw badRequest(`Page size must be 1-${MAX_PAGE_SIZE}`);
      const clean = (v) => String(v).trim().slice(0, 20);
      const res = await repo.queryPlanAssortment({
        site: clean(site),
        warehouse: clean(warehouse),
        item: item ? clean(item) : '',
        skip: p * size,
        top: size,
      });
      return { ...res, page: p, pageSize: size };
    },
  };
}
