import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAsync } from '../hooks/useAsync';
import Icon from '../components/ui/Icon';
import { Card, PageHeader } from '../components/ui/basics';
import { EmptyState, ErrorMessage, Skeleton } from '../components/ui/feedback';
import { money, qty, date, dateTime } from '../format';

const compact = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 });
const shortMoney = (v) => (v === null || v === undefined ? '—' : `₹${compact.format(v)}`);

function Delta({ pct, label }) {
  if (pct === null || pct === undefined) return <span className="kpi-sub">{label}</span>;
  const up = pct > 0;
  const flat = pct === 0;
  return (
    <span className={`kpi-sub ${flat ? '' : up ? 'kpi-up' : 'kpi-down'}`}>
      {flat ? '±0%' : `${up ? '▲' : '▼'} ${Math.abs(pct)}%`} <span className="muted">{label}</span>
    </span>
  );
}

function Kpi({ label, value, sub, title }) {
  return (
    <div className="kpi-tile" title={title}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{value}</div>
      {sub}
    </div>
  );
}

// "Nice" top of the scale: 1, 2, 2.5 or 5 times a power of ten.
function niceMax(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= v);
}

const roundedTop = (x, y, w, h) => {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
};

/** One series per month: thin bars on a shared baseline, hover tooltip, latest month labelled. */
function MonthBars({ data, field, format, axisFormat = format, title }) {
  const [hover, setHover] = useState(null);
  const W = 520;
  const H = 190;
  const left = 48;
  const bottom = 26;
  const top = 18;
  const plotH = H - top - bottom;
  const max = niceMax(Math.max(0, ...data.map((d) => d[field] ?? 0)));
  const ticks = [0, max / 2, max];
  const col = (W - left) / data.length;
  const bw = Math.min(34, col * 0.5);
  const y = (v) => top + plotH - (v / max) * plotH;
  const last = data.length - 1;

  return (
    <div className="bar-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title} onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={left} x2={W} y1={y(t)} y2={y(t)} className={t === 0 ? 'axis-base' : 'axis-grid'} />
            <text x={left - 8} y={y(t) + 4} className="axis-label" textAnchor="end">
              {axisFormat(t)}
            </text>
          </g>
        ))}
        {data.map((d, i) => {
          const v = d[field] ?? 0;
          const cx = left + col * i + col / 2;
          const h = Math.max(0, y(0) - y(v));
          return (
            <g key={d.month}>
              {h > 0 && <path d={roundedTop(cx - bw / 2, y(v), bw, h)} className={`bar ${hover === i ? 'bar-hover' : ''}`} />}
              <text x={cx} y={H - 8} className="axis-label" textAnchor="middle">
                {d.label}
              </text>
              {i === last && v > 0 && (
                <text x={cx} y={y(v) - 6} className="bar-value" textAnchor="middle">
                  {axisFormat(v)}
                </text>
              )}
              {/* Hit target: the whole column, bigger than the bar. */}
              <rect x={left + col * i} y={top} width={col} height={plotH} fill="transparent" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} tabIndex={0} aria-label={`${d.label}: ${format(v)}`} />
            </g>
          );
        })}
      </svg>
      {hover !== null && (
        <div className="bar-tooltip" style={{ left: `${((left + col * hover + col / 2) / W) * 100}%`, top: `${((y(data[hover][field] ?? 0) - 20) / H) * 100}%` }}>
          <strong>{data[hover].label}</strong>
          <span>{format(data[hover][field] ?? 0)}</span>
          {field === 'orders' && data[hover].invoiced > 0 && <span className="muted">{data[hover].invoiced} invoiced</span>}
        </div>
      )}
    </div>
  );
}

function SmallTable({ columns, rows, empty = 'No data in this period.' }) {
  if (!rows?.length) return <p className="muted" style={{ margin: 0 }}>{empty}</p>;
  return (
    <div className="table-scroll">
      <table className="grid">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={c.num ? 'num' : ''}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {columns.map((c) => (
                <td key={c.key} className={c.num ? 'num' : ''}>
                  {c.render ? c.render(r) : r[c.key]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const TONE_ICON = { danger: 'alert', warning: 'alert', success: 'check', info: 'info' };

export default function Dashboard() {
  const [refresh, setRefresh] = useState(0);
  const res = useAsync((signal) => api.insights(refresh > 0, signal), [refresh]);
  const d = res.data;
  const k = d?.kpis;
  const v = d?.hasValues;

  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Sales' }]}
        title="Sales dashboard"
        subtitle={
          d
            ? `Last ${d.period.months} months, from ${date(d.period.from)}. ${d.scope === 'company' ? 'All sales orders of the company (test mode).' : 'Sales orders from your uploads.'}`
            : 'Key numbers, trends and insights from your sales orders and uploads.'
        }
        meta={d?.updatedAt ? `Data loaded from D365 ${dateTime(d.updatedAt)} · refreshed every 30 minutes` : null}
        actions={
          <button className="btn" onClick={() => setRefresh((n) => n + 1)} disabled={res.loading}>
            {res.loading ? <span className="spinner spinner-sm" /> : <Icon name="refresh" size={15} />} Refresh
          </button>
        }
      />

      {res.error && <ErrorMessage error={res.error} onRetry={() => setRefresh((n) => n + 1)} />}
      {!d && res.loading && <Skeleton rows={8} cols={4} />}
      {!d && !res.loading && !res.error && <EmptyState icon="chart" title="No data yet" />}

      {d && (
        <>
          {d.notes.map((n) => (
            <div key={n} className="notice notice-info">
              <Icon name="info" size={18} />
              <span>{n}</span>
            </div>
          ))}

          <div className="kpi-grid">
            <Kpi label="Orders this month" value={qty(k.ordersThisMonth)} sub={<Delta pct={k.ordersChangePct} label="vs same day last month" />} />
            <Kpi label="Order value this month" value={v ? shortMoney(k.valueThisMonth) : '—'} title={v ? `₹${money(k.valueThisMonth)}` : undefined} sub={v ? <Delta pct={k.valueChangePct} label="vs same day last month" /> : <span className="kpi-sub muted">No line values</span>} />
            <Kpi label="Open orders" value={qty(k.openOrders)} sub={<span className="kpi-sub muted">{v ? `${shortMoney(k.openValue)} open value` : 'not yet delivered'}</span>} />
            <Kpi label="Average days open" value={k.avgDaysOpen ?? '—'} sub={<span className={`kpi-sub ${k.openOlderThan30 ? 'kpi-down' : 'muted'}`}>{k.openOlderThan30} older than 30 days</span>} />
            <Kpi label={`Invoiced (${d.period.months} months)`} value={qty(k.invoicedOrders)} sub={<span className="kpi-sub muted">{v ? `${shortMoney(k.invoicedValue)} invoiced value` : 'orders'}</span>} />
            <Kpi
              label="Upload rows waiting"
              value={qty(d.uploads.waiting)}
              sub={<span className={`kpi-sub ${d.uploads.errors ? 'kpi-down' : 'muted'}`}>{d.uploads.errors} in Error · {d.uploads.total} in total</span>}
            />
          </div>

          <Card title="Insights">
            <ul className="insight-list">
              {d.insights.map((i, n) => (
                <li key={n} className={`insight insight-${i.tone}`}>
                  <Icon name={TONE_ICON[i.tone] ?? 'info'} size={16} />
                  <span>{i.text}</span>
                </li>
              ))}
            </ul>
          </Card>

          <div className="grid-2">
            <Card title="Orders per month">
              <MonthBars data={d.trend} field="orders" format={(n) => `${qty(n)} orders`} axisFormat={(n) => qty(n)} title="Orders per month" />
            </Card>
            {v ? (
              <Card title="Order value per month">
                <MonthBars data={d.trend} field="value" format={(n) => `₹${money(n)}`} axisFormat={(n) => compact.format(n)} title="Order value per month" />
              </Card>
            ) : (
              <Card title="Orders by status">
                <SmallTable columns={[{ key: 'status', label: 'Status' }, { key: 'orders', label: 'Orders', num: true }]} rows={d.statusSplit} />
              </Card>
            )}
          </div>
          <details className="table-view">
            <summary>Show the monthly numbers as a table</summary>
            <SmallTable
              columns={[
                { key: 'label', label: 'Month', render: (r) => `${r.label} ${r.month.slice(0, 4)}` },
                { key: 'orders', label: 'Orders', num: true },
                { key: 'invoiced', label: 'Invoiced', num: true },
                ...(v ? [{ key: 'pairs', label: 'Pairs', num: true, render: (r) => qty(r.pairs) }, { key: 'value', label: 'Value (₹)', num: true, render: (r) => money(r.value) }] : []),
              ]}
              rows={d.trend}
            />
          </details>

          <div className="grid-2">
            <Card title="Top customers">
              <SmallTable
                columns={[
                  { key: 'account', label: 'Customer', render: (r) => (r.name ? `${r.name} (${r.account})` : r.account) },
                  { key: 'orders', label: 'Orders', num: true },
                  ...(v ? [{ key: 'value', label: 'Value (₹)', num: true, render: (r) => money(r.value) }] : []),
                ]}
                rows={d.topCustomers}
              />
            </Card>
            <Card title="Top items (pairs)">
              <SmallTable
                columns={[
                  { key: 'itemId', label: 'Item' },
                  { key: 'pairs', label: 'Pairs', num: true, render: (r) => qty(r.pairs) },
                  { key: 'orders', label: 'Orders', num: true },
                  { key: 'value', label: 'Value (₹)', num: true, render: (r) => money(r.value) },
                ]}
                rows={d.topItems}
                empty={v ? 'No order lines in this period.' : 'Needs order line values.'}
              />
            </Card>
          </div>

          <div className="grid-2">
            <Card title="Oldest open orders">
              <SmallTable
                columns={[
                  { key: 'salesId', label: 'Sales order', render: (r) => <Link className="link" to={`/sales-orders/${encodeURIComponent(r.salesId)}`}>{r.salesId}</Link> },
                  { key: 'customer', label: 'Customer', render: (r) => r.customerName || r.customerAccount },
                  { key: 'daysOpen', label: 'Days open', num: true },
                  ...(v ? [{ key: 'value', label: 'Value (₹)', num: true, render: (r) => money(r.value) }] : []),
                ]}
                rows={d.oldestOpen}
                empty="No open orders."
              />
            </Card>
            <Card title="Orders by warehouse">
              <SmallTable
                columns={[
                  { key: 'warehouse', label: 'Warehouse' },
                  { key: 'orders', label: 'Orders', num: true },
                  ...(v ? [{ key: 'value', label: 'Value (₹)', num: true, render: (r) => money(r.value) }] : []),
                ]}
                rows={d.warehouses}
              />
            </Card>
          </div>

          <Card title="Sales per user (uploads)">
            {d.uploads.byUser ? (
              <SmallTable
                columns={[
                  { key: 'user', label: 'User' },
                  { key: 'rows', label: 'Rows uploaded', num: true },
                  { key: 'orders', label: 'Orders', num: true },
                  { key: 'pairs', label: 'Pairs', num: true, render: (r) => qty(r.pairs) },
                  { key: 'processed', label: 'Processed', num: true },
                  { key: 'errors', label: 'Errors', num: true },
                ]}
                rows={d.uploads.byUser}
                empty="No uploads yet."
              />
            ) : (
              <p className="muted" style={{ margin: 0 }}>
                Shown once the sales line group buffer entity has a field for the uploading user. Until then uploads are not linked to a user.
              </p>
            )}
          </Card>
        </>
      )}
    </>
  );
}
