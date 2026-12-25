// Sales KPIs and insights for the dashboard, worked out from sales order headers, sales order
// lines and upload (buffer) rows. Pure functions: the D365 reads happen in the repository.
//
// Values come from line amounts (SalesOrderLines.LineAmount), because the order header entity
// has no order total. When lines could not be read, counts are still shown and values are null.

import { ORDER_STATUS, BUFFER_STATUS, BUFFER_WAITING } from './statuses.js';

const DAY = 86_400_000;
const MONTHS_IN_TREND = 6;
const TOP = 5;

const monthKey = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
const toDate = (v) => {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) || d.getUTCFullYear() < 1901 ? null : d;
};
const pct = (now, before) => (before > 0 ? Math.round(((now - before) / before) * 100) : null);
const round2 = (n) => Math.round(n * 100) / 100;
const fmtInt = (n) => Math.round(n).toLocaleString('en-IN');

/** First day (UTC) of the month `back` months before `now`'s month. */
export function monthStart(now, back = 0) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
}

/** Start of the dashboard window: the first day of the oldest month in the trend. */
export function insightsSince(now = new Date()) {
  return monthStart(now, MONTHS_IN_TREND - 1);
}

/**
 * @param {object} data
 * @param {object[]} data.orders  mapped headers: salesId, status, createdDateTime, customerAccount, customerName, warehouse
 * @param {object[]|null} data.lines  { salesId, itemId, qty, amount } or null when lines could not be read
 * @param {object[]} data.buffer  mapped buffer rows: status, createdDateTime, submittedBy, salesOrderRef, qty
 * @param {boolean} data.userWise  true when buffer rows carry the uploading user
 * @param {Date} [data.now]
 */
export function buildInsights({ orders, lines, buffer = [], userWise = false, now = new Date() }) {
  const since = insightsSince(now);
  const thisMonth = monthStart(now, 0);
  const lastMonth = monthStart(now, 1);
  const hasValues = Array.isArray(lines);

  // Orders in the window (cancelled ones left out).
  const rows = orders
    .map((o) => ({ ...o, created: toDate(o.createdDateTime) }))
    .filter((o) => o.created && o.created >= since && o.status !== ORDER_STATUS.CANCELLED);

  // Value and pairs per order, from its lines; items only from the window's orders.
  const perOrder = new Map();
  const items = new Map();
  if (hasValues) {
    const inWindow = new Set(rows.map((o) => o.salesId));
    for (const l of lines) {
      if (!inWindow.has(l.salesId)) continue;
      const p = perOrder.get(l.salesId) ?? { value: 0, pairs: 0 };
      p.value += Number(l.amount) || 0;
      p.pairs += Number(l.qty) || 0;
      perOrder.set(l.salesId, p);
      const it = items.get(l.itemId) ?? { itemId: l.itemId, pairs: 0, value: 0, orders: new Set() };
      it.pairs += Number(l.qty) || 0;
      it.value += Number(l.amount) || 0;
      it.orders.add(l.salesId);
      items.set(l.itemId, it);
    }
  }
  const valueOf = (o) => (hasValues ? perOrder.get(o.salesId)?.value ?? 0 : 0);
  const pairsOf = (o) => (hasValues ? perOrder.get(o.salesId)?.pairs ?? 0 : 0);

  // Trend: one bucket per month, oldest first.
  const trend = [];
  for (let back = MONTHS_IN_TREND - 1; back >= 0; back--) {
    const d = monthStart(now, back);
    trend.push({ month: monthKey(d), label: d.toLocaleString('en-IN', { month: 'short', timeZone: 'UTC' }), orders: 0, value: 0, invoiced: 0, pairs: 0 });
  }
  const bucket = new Map(trend.map((t) => [t.month, t]));
  for (const o of rows) {
    const t = bucket.get(monthKey(o.created));
    if (!t) continue;
    t.orders += 1;
    t.value += valueOf(o);
    t.pairs += pairsOf(o);
    if (o.status === ORDER_STATUS.INVOICED) t.invoiced += 1;
  }

  const inMonth = (o, start, end) => o.created >= start && (!end || o.created < end);
  const cur = rows.filter((o) => inMonth(o, thisMonth));
  const prev = rows.filter((o) => inMonth(o, lastMonth, thisMonth));
  // Same part of last month, so a month that has just started is not compared with a full one.
  const dayOfMonth = Math.floor((now - thisMonth) / DAY) + 1;
  const prevToDate = prev.filter((o) => o.created < new Date(lastMonth.getTime() + dayOfMonth * DAY));
  const sum = (list, f) => list.reduce((n, o) => n + f(o), 0);

  const open = rows.filter((o) => o.status === ORDER_STATUS.OPEN);
  const ageDays = (o) => Math.max(0, Math.floor((now - o.created) / DAY));
  const invoiced = rows.filter((o) => o.status === ORDER_STATUS.INVOICED);

  const kpis = {
    ordersThisMonth: cur.length,
    ordersLastMonthToDate: prevToDate.length,
    ordersLastMonth: prev.length,
    ordersChangePct: pct(cur.length, prevToDate.length),
    valueThisMonth: hasValues ? round2(sum(cur, valueOf)) : null,
    valueChangePct: hasValues ? pct(sum(cur, valueOf), sum(prevToDate, valueOf)) : null,
    pairsThisMonth: hasValues ? sum(cur, pairsOf) : null,
    openOrders: open.length,
    openValue: hasValues ? round2(sum(open, valueOf)) : null,
    avgDaysOpen: open.length ? Math.round(sum(open, ageDays) / open.length) : null,
    openOlderThan30: open.filter((o) => ageDays(o) > 30).length,
    invoicedOrders: invoiced.length,
    invoicedValue: hasValues ? round2(sum(invoiced, valueOf)) : null,
    ordersInPeriod: rows.length,
    avgOrderValue: hasValues && rows.length ? round2(sum(rows, valueOf) / rows.length) : null,
  };

  const statusSplit = Object.values(ORDER_STATUS)
    .map((status) => {
      const list = rows.filter((o) => o.status === status);
      return { status, orders: list.length, value: hasValues ? round2(sum(list, valueOf)) : null };
    })
    .filter((s) => s.orders);

  const groupBy = (list, keyFn, nameFn) => {
    const m = new Map();
    for (const o of list) {
      const k = keyFn(o) || '—';
      const g = m.get(k) ?? { key: k, name: nameFn?.(o) ?? '', orders: 0, value: 0, pairs: 0 };
      g.orders += 1;
      g.value += valueOf(o);
      g.pairs += pairsOf(o);
      m.set(k, g);
    }
    return [...m.values()];
  };
  const byValueThenOrders = (a, b) => b.value - a.value || b.orders - a.orders;

  const topCustomers = groupBy(rows, (o) => o.customerAccount, (o) => o.customerName)
    .sort(byValueThenOrders)
    .slice(0, TOP)
    .map((c) => ({ account: c.key, name: c.name, orders: c.orders, value: hasValues ? round2(c.value) : null }));
  const warehouses = groupBy(rows, (o) => o.warehouse)
    .sort(byValueThenOrders)
    .map((w) => ({ warehouse: w.key, orders: w.orders, value: hasValues ? round2(w.value) : null }));
  const topItems = [...items.values()]
    .sort((a, b) => b.pairs - a.pairs)
    .slice(0, TOP)
    .map((i) => ({ itemId: i.itemId, pairs: i.pairs, value: round2(i.value), orders: i.orders.size }));
  const oldestOpen = [...open]
    .sort((a, b) => a.created - b.created)
    .slice(0, TOP)
    .map((o) => ({ salesId: o.salesId, customerAccount: o.customerAccount, customerName: o.customerName, createdDateTime: o.createdDateTime, daysOpen: ageDays(o), value: hasValues ? round2(valueOf(o)) : null }));

  // Uploads (buffer rows).
  const byStatus = {};
  for (const r of buffer) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
  const waiting = buffer.filter((r) => BUFFER_WAITING.includes(r.status));
  const stuck = waiting.filter((r) => {
    const d = toDate(r.createdDateTime);
    return d && now - d > DAY;
  });
  let byUser = null;
  if (userWise) {
    const m = new Map();
    for (const r of buffer) {
      const k = r.submittedBy || '—';
      const u = m.get(k) ?? { user: k, rows: 0, pairs: 0, orders: new Set(), processed: 0, errors: 0 };
      u.rows += 1;
      u.pairs += Number(r.qty) || 0;
      if (r.salesOrderRef) u.orders.add(r.salesOrderRef);
      if (r.status === BUFFER_STATUS.PROCESSED) u.processed += 1;
      if (r.status === BUFFER_STATUS.ERROR) u.errors += 1;
      m.set(k, u);
    }
    byUser = [...m.values()].map((u) => ({ ...u, orders: u.orders.size })).sort((a, b) => b.pairs - a.pairs);
  }
  const uploads = {
    total: buffer.length,
    byStatus,
    waiting: waiting.length,
    waitingOverADay: stuck.length,
    errors: byStatus[BUFFER_STATUS.ERROR] ?? 0,
    byUser,
  };

  // Insights: plain rules over the numbers above, most useful first.
  const insights = [];
  if (uploads.errors) insights.push({ tone: 'danger', text: `${fmtInt(uploads.errors)} upload row${uploads.errors === 1 ? ' is' : 's are'} in Error. Open the upload list to see the reason and upload ${uploads.errors === 1 ? 'it' : 'them'} again.` });
  if (stuck.length) insights.push({ tone: 'warning', text: `${fmtInt(stuck.length)} upload row${stuck.length === 1 ? ' has' : 's have'} been waiting in D365 for more than a day. Check that the sales line group batch job is running.` });
  if (kpis.ordersChangePct !== null && Math.abs(kpis.ordersChangePct) >= 10) {
    const up = kpis.ordersChangePct > 0;
    insights.push({ tone: up ? 'success' : 'warning', text: `${fmtInt(cur.length)} orders so far this month, ${Math.abs(kpis.ordersChangePct)}% ${up ? 'more' : 'fewer'} than by the same day last month (${fmtInt(prevToDate.length)}).` });
  }
  if (kpis.openOlderThan30) {
    const o = oldestOpen[0];
    insights.push({ tone: 'warning', text: `${fmtInt(kpis.openOlderThan30)} open order${kpis.openOlderThan30 === 1 ? ' is' : 's are'} older than 30 days. The oldest is ${o.salesId} (${o.daysOpen} days${o.customerName || o.customerAccount ? `, ${o.customerName || o.customerAccount}` : ''}).` });
  }
  if (hasValues && kpis.openValue > 0 && topCustomers.length) {
    const openBy = groupBy(open, (o) => o.customerAccount, (o) => o.customerName).sort((a, b) => b.value - a.value)[0];
    const share = Math.round((openBy.value / kpis.openValue) * 100);
    if (share >= 30 && open.length > 1) insights.push({ tone: 'info', text: `${openBy.name || openBy.key} holds ${share}% of the open order value.` });
  }
  if (topItems.length) {
    const totalPairs = [...items.values()].reduce((n, i) => n + i.pairs, 0);
    const share = totalPairs ? Math.round((topItems[0].pairs / totalPairs) * 100) : 0;
    if (share >= 10) insights.push({ tone: 'info', text: `Item ${topItems[0].itemId} is the best seller: ${fmtInt(topItems[0].pairs)} pairs, ${share}% of all pairs ordered in the last ${MONTHS_IN_TREND} months.` });
  }
  if (!insights.length) insights.push({ tone: 'info', text: 'Nothing stands out right now: no upload errors, no old open orders, and order numbers are steady.' });

  const notes = [];
  if (!hasValues) notes.push('Order values could not be read from the sales order lines, so only counts are shown.');
  if (!userWise) notes.push('Sales per user needs the user field on the sales line group buffer entity (BUFFER_USER_FIELD); it is not set yet.');

  return {
    period: { from: since.toISOString().slice(0, 10), to: now.toISOString().slice(0, 10), months: MONTHS_IN_TREND },
    hasValues,
    kpis,
    trend: trend.map((t) => ({ ...t, value: hasValues ? round2(t.value) : null, pairs: hasValues ? t.pairs : null })),
    statusSplit,
    topCustomers,
    topItems,
    warehouses,
    oldestOpen,
    uploads,
    insights,
    notes,
  };
}
