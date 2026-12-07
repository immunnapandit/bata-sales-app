// The one data API the pages use. Every call goes to the app's own server, which signs in
// to D365 F&O and only returns the signed-in user's data.

import { request } from './http';

const enc = encodeURIComponent;

export const api = {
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
