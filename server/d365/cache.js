// In-memory cache in front of the D365 repository, so the app does not wait for D365 on every click.
//
// - Order lists (one per view: open / all / invoiced) are kept and refreshed in the background
//   every `listRefreshMs` (30 minutes by default), the "cron job". A list older than that is still
//   shown at once while a fresh copy loads behind it.
// - Order details (header, lines, line groups, discounts) are kept for `detailTtlMs`.
// - `fresh: true` (the Refresh button) always goes to D365 and updates the cache.
// - Two users asking for the same thing at the same time share one D365 call.
//
// The cache lives in the server process: it is empty after a restart and is not shared
// between server instances. That is fine for one App Service instance.

const DETAIL_METHODS = ['getOrder', 'getLines', 'getLineGroups', 'getDiscounts'];
const MAX_DETAIL_ENTRIES = 500;

export function withCache(repo, { listRefreshMs, detailTtlMs, listTop, views = [], logger, now = Date.now } = {}) {
  const lists = new Map(); // view -> { at, data }
  const details = new Map(); // `${method}|${id}` -> { at, data }
  const inflight = new Map(); // key -> promise
  let timer = null;

  function once(key, load) {
    if (inflight.has(key)) return inflight.get(key);
    const p = load().finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }

  function loadList(view) {
    return once(`list|${view}`, async () => {
      const started = now();
      const data = await repo.listRecentOrders(listTop, view);
      lists.set(view, { at: now(), data });
      logger?.debug('order list cached', { view, rows: data.length, ms: now() - started });
      return data;
    });
  }

  function remember(key, data) {
    details.delete(key);
    details.set(key, { at: now(), data });
    if (details.size > MAX_DETAIL_ENTRIES) details.delete(details.keys().next().value); // oldest first
  }

  const cached = {
    ...repo,

    async listRecentOrders(top, view = 'all', { fresh = false } = {}) {
      if (top !== listTop) return repo.listRecentOrders(top, view);
      const hit = lists.get(view);
      if (hit && !fresh) {
        if (now() - hit.at > listRefreshMs) loadList(view).catch((err) => logger?.warn('background order refresh failed', { view, error: err.message }));
        return hit.data;
      }
      return loadList(view);
    },

    /** Dashboard data, kept like the order lists (refreshed after listRefreshMs, or on Refresh). */
    async salesKpiData(sinceIso, { fresh = false } = {}) {
      if (typeof repo.salesKpiData !== 'function') throw new Error('Dashboard data is not available');
      const key = `kpi|${sinceIso}`;
      const hit = details.get(key);
      const load = () =>
        once(key, async () => {
          const data = { ...(await repo.salesKpiData(sinceIso)), at: now() };
          remember(key, data);
          return data;
        });
      if (hit && !fresh) {
        if (now() - hit.at > listRefreshMs) load().catch((err) => logger?.warn('background dashboard refresh failed', { error: err.message }));
        return hit.data;
      }
      return load();
    },

    /** When the list was last loaded from D365, per view (for the UI). */
    listCachedAt(view) {
      return lists.get(view)?.at ?? null;
    },

    /** Loads every list view now; used at start-up and by the timer. */
    async refreshLists() {
      for (const view of views) {
        try {
          await loadList(view);
        } catch (err) {
          logger?.warn('order list refresh failed', { view, error: err.message });
        }
      }
    },

    startAutoRefresh() {
      if (timer || !listRefreshMs) return;
      timer = setInterval(() => cached.refreshLists(), listRefreshMs);
      timer.unref?.();
    },

    stopAutoRefresh() {
      clearInterval(timer);
      timer = null;
    },
  };

  for (const method of DETAIL_METHODS) {
    if (typeof repo[method] !== 'function') continue;
    cached[method] = async (id, { fresh = false } = {}) => {
      const key = `${method}|${id}`;
      const hit = details.get(key);
      if (hit && !fresh && now() - hit.at < detailTtlMs) return hit.data;
      return once(key, async () => {
        const data = await repo[method](id);
        remember(key, data);
        return data;
      });
    };
  }

  return cached;
}
