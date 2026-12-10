// The one data API the pages use. Every call goes to the app's own server, which signs in
// to D365 F&O and only returns the signed-in user's data.

import { request } from './http';

const enc = encodeURIComponent;

export const api = {
  me: (signal) => request('/me', { signal }),
  listBuffer: (signal) => request('/buffer', { signal }),
  uploadRows: (rows) => request('/buffer', { method: 'POST', body: { rows } }),
  // view: 'open' | 'all' | 'invoiced'. refresh: skip the server cache (Refresh button).
  // Resolves to { orders, updatedAt } – updatedAt is when the server last loaded the list from D365.
  listOrders: async (view, { refresh } = {}, signal) => {
    let updatedAt = null;
    const orders = await request('/sales-orders', {
      query: { view, refresh: refresh ? 1 : undefined },
      signal,
      onHeaders: (h) => (updatedAt = h.get('X-Data-Updated-At')),
    });
    return { orders, updatedAt };
  },
  getOrder: (id, signal, refresh) => request(`/sales-orders/${enc(id)}`, { signal, query: { refresh: refresh ? 1 : undefined } }),
  getLines: (id, signal, refresh) => request(`/sales-orders/${enc(id)}/lines`, { signal, query: { refresh: refresh ? 1 : undefined } }),
  getLineGroups: (id, signal, refresh) => request(`/sales-orders/${enc(id)}/line-groups`, { signal, query: { refresh: refresh ? 1 : undefined } }),
  getDiscounts: (id, signal, refresh) => request(`/sales-orders/${enc(id)}/discounts`, { signal, query: { refresh: refresh ? 1 : undefined } }),
  cancelLineGroup: (id, lineGroup) => request(`/sales-orders/${enc(id)}/line-groups/${enc(lineGroup)}/cancel`, { method: 'POST' }),
  listSites: (signal) => request('/inventory/sites', { signal }),
  planAssortment: (params, signal) => request('/inventory/plan-assortment', { query: params, signal }),
};
