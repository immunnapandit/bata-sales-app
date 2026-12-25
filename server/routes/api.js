import { Router } from 'express';

// Wraps async handlers so rejected promises reach the error handler.
const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function apiRouter(service, config = {}) {
  const r = Router();
  const user = (req) => req.user.email;
  const fresh = (req) => ({ fresh: req.query.refresh === '1' });

  r.get('/me', (req, res) =>
    res.json({
      email: req.user.email,
      name: req.user.name,
      orderScope: config.orderScope ?? 'uploads',
      bufferScope: config.d365 && !config.d365.bufferUserField ? 'all' : 'user',
      inventoryCheck: config.inventoryCheck ?? 'warn',
    })
  );

  // ----- uploads (Sales line group buffer) -----
  r.get('/buffer', h(async (req, res) => res.json(await service.listBuffer(user(req)))));
  r.post(
    '/buffer',
    h(async (req, res) => {
      const results = await service.uploadRows(user(req), req.body?.rows);
      const inserted = results.filter((x) => x.ok).length;
      res.json({ inserted, failed: results.length - inserted, results });
    })
  );

  // ----- sales orders -----
  r.get(
    '/sales-orders',
    h(async (req, res) => {
      const view = req.query.view || 'open';
      const orders = await service.listOrders(user(req), view, fresh(req));
      const at = service.listCachedAt?.(view);
      if (at) res.set('X-Data-Updated-At', new Date(at).toISOString());
      const limit = service.listLimit?.();
      if (limit && orders.length >= limit) res.set('X-List-Limit', String(limit)); // more orders exist in D365
      res.json(orders);
    })
  );
  r.get('/sales-orders/:id', h(async (req, res) => res.json(await service.getOrder(user(req), req.params.id, fresh(req)))));
  r.get('/sales-orders/:id/lines', h(async (req, res) => res.json(await service.getLines(user(req), req.params.id, fresh(req)))));
  r.get('/sales-orders/:id/line-groups', h(async (req, res) => res.json(await service.getLineGroups(user(req), req.params.id, fresh(req)))));
  r.get('/sales-orders/:id/discounts', h(async (req, res) => res.json(await service.getDiscounts(user(req), req.params.id, fresh(req)))));
  r.post(
    '/sales-orders/:id/line-groups/:lineGroup/cancel',
    h(async (req, res) => res.json(await service.cancelLineGroup(user(req), req.params.id, req.params.lineGroup)))
  );

  // ----- dashboard -----
  r.get('/insights', h(async (req, res) => res.json(await service.insights(user(req), fresh(req)))));

  // ----- inventory -----
  r.post('/inventory/check', h(async (req, res) => res.json(await service.checkInventory(req.body?.rows))));
  r.get('/inventory/sites', h(async (_req, res) => res.json(await service.listSites())));
  r.get(
    '/inventory/plan-assortment',
    h(async (req, res) => {
      const { site, warehouse, item, page, pageSize } = req.query;
      res.json(await service.planAssortment({ site, warehouse, item, page: page ?? 0, pageSize: pageSize ?? 100 }));
    })
  );

  return r;
}
