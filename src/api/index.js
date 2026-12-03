// The one data API the pages use. In normal use every call goes to the app's server,
// which signs in to D365 and only returns the signed-in user's data.
// In demo mode (preview build) the same business rules run in the browser on sample data.

import { config } from '../config';
import { request } from './http';
import { getDemoUser } from '../auth/demoSession';

const enc = encodeURIComponent;

const liveApi = {
  me: (signal) => request('/me', { signal }),
  listBuffer: (signal) => request('/buffer', { signal }),
  uploadRows: (rows) => request('/buffer', { method: 'POST', body: { rows } }),
  listOrders: (signal) => request('/sales-orders', { signal }),
  getOrder: (id, signal) => request(`/sales-orders/${enc(id)}`, { signal }),
  getLines: (id, signal) => request(`/sales-orders/${enc(id)}/lines`, { signal }),
  getLineGroups: (id, signal) => request(`/sales-orders/${enc(id)}/line-groups`, { signal }),
  getDiscounts: (id, signal) => request(`/sales-orders/${enc(id)}/discounts`, { signal }),
  cancelLineGroup: (id, lineGroup) => request(`/sales-orders/${enc(id)}/line-groups/${enc(lineGroup)}/cancel`, { method: 'POST' }),
  listSites: (signal) => request('/inventory/sites', { signal }),
  planAssortment: (params, signal) => request('/inventory/plan-assortment', { query: params, signal }),
};

let demoApi = null;
async function getDemoApi() {
  if (demoApi) return demoApi;
  const [{ createMockRepo }, { createSalesService }] = await Promise.all([
    import('../../shared/mockRepo.js'),
    import('../../shared/salesService.js'),
  ]);
  const svc = createSalesService(createMockRepo({ latencyMs: 250, processingDelayMs: 8000 }));
  const u = () => getDemoUser()?.email;
  demoApi = {
    me: async () => getDemoUser(),
    listBuffer: () => svc.listBuffer(u()),
    uploadRows: async (rows) => {
      const results = await svc.uploadRows(u(), rows);
      const inserted = results.filter((r) => r.ok).length;
      return { inserted, failed: results.length - inserted, results };
    },
    listOrders: () => svc.listOrders(u()),
    getOrder: (id) => svc.getOrder(u(), id),
    getLines: (id) => svc.getLines(u(), id),
    getLineGroups: (id) => svc.getLineGroups(u(), id),
    getDiscounts: (id) => svc.getDiscounts(u(), id),
    cancelLineGroup: (id, lg) => svc.cancelLineGroup(u(), id, lg),
    listSites: () => svc.listSites(),
    planAssortment: (params) => svc.planAssortment(params),
  };
  return demoApi;
}

// Same shape either way; demo calls are routed lazily so sample data is not in the live bundle.
export const api = new Proxy(
  {},
  {
    get(_t, name) {
      if (!config.demoMode) return liveApi[name];
      return async (...args) => (await getDemoApi())[name](...args);
    },
  }
);
