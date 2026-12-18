import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useAsync } from '../hooks/useAsync';
import { useAuth } from '../auth/AuthContext';
import DataGrid from '../components/DataGrid';
import UploadDrawer from '../components/UploadDrawer';
import Icon from '../components/ui/Icon';
import { PageHeader, StatusBadge, Tabs, FilterChips } from '../components/ui/basics';
import { EmptyState, useToast } from '../components/ui/feedback';
import { downloadTemplate } from '../lib/excel';
import { BUFFER_STATUS, BUFFER_WAITING, ORDER_STATUS } from '../../shared/statuses.js';
import { dateTime, date, money, qty } from '../format';
import { config } from '../config';

const POLL_FIRST_MS = 15_000;
const POLL_MAX_MS = 120_000;
const POLL_STOP_AFTER_MS = 15 * 60_000;
const soLink = (id) => `/sales-orders/${encodeURIComponent(id)}`;

const ORDER_VIEW_OPTIONS = [
  { key: 'open', label: 'Open orders', tone: 'info' },
  { key: 'all', label: 'All' },
  { key: 'invoiced', label: 'Invoiced', tone: 'success' },
];

function timeAgo(iso) {
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (!Number.isFinite(min) || min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  return `${Math.round(min / 60)} h ago`;
}

export default function SalesWorkspace() {
  const { user } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const companyScope = user?.orderScope === 'company';
  const tab = (params.get('tab') ?? (companyScope ? 'orders' : 'uploads')) === 'orders' ? 'orders' : 'uploads';
  const [bufferFilter, setBufferFilter] = useState('all');
  const [orderView, setOrderView] = useState('open');
  const [uploadOpen, setUploadOpen] = useState(false);

  const buffer = useAsync((signal) => api.listBuffer(signal), [user?.email]);
  // One view (open / all / invoiced) is loaded at a time, filtered in D365, when its chip is clicked.
  // The server keeps each view cached; Refresh asks it for fresh data.
  const freshOrders = useRef(false);
  const orders = useAsync(
    (signal) => {
      const refresh = freshOrders.current;
      freshOrders.current = false;
      return api.listOrders(orderView, { refresh }, signal).then((r) => ({ ...r, view: orderView }));
    },
    [user?.email, orderView]
  );
  const reloadAll = () => {
    freshOrders.current = true;
    return Promise.all([buffer.reload(), orders.reload()]);
  };

  // While rows wait for D365, refresh only the upload list, quietly and less and less often
  // (15 s, 30 s, 60 s, then every 2 min), and stop after 15 minutes or on an error, so a row that
  // D365 never processes does not keep loading the server. Paused while the tab is hidden.
  const isWaiting = (r) => BUFFER_WAITING.includes(r.status);
  const waiting = Boolean(buffer.data?.some(isWaiting));
  const pollFailed = Boolean(buffer.error);
  useEffect(() => {
    if (!waiting || pollFailed) return undefined;
    const started = Date.now();
    let delay = POLL_FIRST_MS;
    let timer;
    const tick = async () => {
      if (Date.now() - started > POLL_STOP_AFTER_MS) return;
      if (document.visibilityState === 'visible') await buffer.reload();
      delay = Math.min(delay * 2, POLL_MAX_MS);
      timer = setTimeout(tick, delay);
    };
    timer = setTimeout(tick, delay);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, pollFailed]);

  const bufferCounts = useMemo(() => {
    const rows = buffer.data ?? [];
    const c = { all: rows.length };
    Object.values(BUFFER_STATUS).forEach((s) => (c[s] = rows.filter((r) => r.status === s).length));
    c.waiting = rows.filter((r) => BUFFER_WAITING.includes(r.status)).length;
    return c;
  }, [buffer.data]);

  const bufferRows =
    bufferFilter === 'all'
      ? buffer.data
      : buffer.data?.filter((r) => (bufferFilter === 'waiting' ? BUFFER_WAITING.includes(r.status) : r.status === bufferFilter));
  // Rows of another view are not shown while the chosen view loads; a failed refresh of the same
  // view keeps its rows on screen.
  const sameView = orders.data?.view === orderView;
  const orderRows = sameView ? orders.data.orders : undefined;
  const orderCountLabel = sameView && orders.data.limit ? `${orders.data.limit}+` : orderRows?.length;

  const bufferColumns = [
    { key: 'status', label: 'Status', render: (r) => <StatusBadge value={r.status} /> },
    {
      key: 'origSalesId',
      label: 'Sales order (D365)',
      render: (r) =>
        r.origSalesId ? (
          <Link className="cell-link" to={soLink(r.origSalesId)} onClick={(e) => e.stopPropagation()}>
            {r.origSalesId}
          </Link>
        ) : (
          <span className="muted">—</span>
        ),
    },
    {
      key: 'errorMessage',
      label: 'Error message',
      render: (r) => (r.errorMessage ? <span className="cell-error" title={r.errorMessage}>{r.errorMessage}</span> : ''),
    },
    { key: 'salesOrderRef', label: 'Sales order ref.' },
    { key: 'salesGroupRef', label: 'Sales group ref.' },
    { key: 'ticketNumber', label: 'Ticket number' },
    { key: 'custAccount', label: 'Customer' },
    { key: 'itemId', label: 'Item' },
    { key: 'qty', label: 'Quantity', align: 'num', render: (r) => qty(r.qty) },
    {
      key: 'sizes',
      label: 'Sizes',
      value: (r) => (r.sizes ?? []).map((s) => `${s.size.padStart(3, '0')}/${s.qty}`).join(' '),
      render: (r) => <span className="nowrap">{(r.sizes ?? []).map((s) => `${s.size.padStart(3, '0')}/${s.qty}`).join(' · ')}</span>,
    },
    { key: 'noOfCartons', label: 'Cartons', align: 'num' },
    { key: 'assortmentType', label: 'Assortment type', defaultHidden: true },
    { key: 'channel', label: 'Channel' },
    { key: 'site', label: 'Site' },
    { key: 'warehouse', label: 'Warehouse' },
    { key: 'location', label: 'Location', defaultHidden: true },
    { key: 'transporterId', label: 'Transporter' },
    { key: 'customerRef', label: 'Customer ref', defaultHidden: true },
    { key: 'pool', label: 'Pool', defaultHidden: true },
    { key: 'assortmentCode', label: 'Assortment code', defaultHidden: true },
    {
      key: 'isMutatedLine',
      label: 'Mutated line',
      value: (r) => (r.isMutatedLine ? 'Yes' : ''),
      render: (r) => (r.isMutatedLine ? <Icon name="check" className="check" /> : ''),
      defaultHidden: true,
    },
    {
      key: 'freightBilling',
      label: 'Freight billing',
      value: (r) => (r.freightBilling ? 'Yes' : ''),
      render: (r) => (r.freightBilling ? <Icon name="check" className="check" /> : ''),
      defaultHidden: true,
    },
    { key: 'deliveryDate', label: 'Delivery date', render: (r) => date(r.deliveryDate) },
    { key: 'createdDateTime', label: 'Uploaded', render: (r) => dateTime(r.createdDateTime) },
    { key: 'modifiedDateTime', label: 'Last update', render: (r) => dateTime(r.modifiedDateTime), defaultHidden: true },
  ].filter(
    // The buffer entity does not expose its created/modified date yet: hide those columns
    // rather than show them empty (they come back on their own once the entity has them).
    (c) => !['createdDateTime', 'modifiedDateTime'].includes(c.key) || (buffer.data ?? []).some((r) => r[c.key]),
  );

  const orderColumns = [
    { key: 'salesId', label: 'Sales order', render: (r) => <Link className="cell-link" to={soLink(r.salesId)}>{r.salesId}</Link> },
    { key: 'customerAccount', label: 'Customer account' },
    { key: 'customerName', label: 'Customer name' },
    { key: 'status', label: 'Status', render: (r) => <StatusBadge value={r.status} /> },
    { key: 'documentStatus', label: 'Document status' },
    { key: 'site', label: 'Site' },
    { key: 'warehouse', label: 'Warehouse' },
    { key: 'orderType', label: 'Order type', defaultHidden: true },
    { key: 'invoiceAccount', label: 'Invoice account', defaultHidden: true },
    { key: 'requestedReceiptDate', label: 'Requested receipt', render: (r) => date(r.requestedReceiptDate), defaultHidden: true },
    { key: 'totalAmount', label: 'Net amount', align: 'num', render: (r) => money(r.totalAmount) },
    { key: 'createdDateTime', label: 'Created', render: (r) => dateTime(r.createdDateTime) },
  ];

  const tabs = [
    { key: 'uploads', label: 'Upload list', count: buffer.data?.length },
    { key: 'orders', label: 'Sales orders', count: orderCountLabel },
  ];

  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Sales' }]}
        title="Uploads & sales orders"
        subtitle={
          companyScope || user?.bufferScope === 'all'
            ? [
                user?.bufferScope === 'all' && 'Test mode: the upload list shows all rows (no user field on the buffer entity yet).',
                companyScope && `Sales orders are the latest ones of company ${config.company}, from the standard sales order entity.`,
              ]
                .filter(Boolean)
                .join(' ')
            : 'Your uploads and the sales orders D365 created from them.'
        }
        actions={
          <>
            <button className="btn" onClick={() => downloadTemplate().catch(() => toast('Template could not be created', { tone: 'error' }))}>
              <Icon name="download" size={15} /> Template
            </button>
            <button className="btn" onClick={reloadAll} disabled={buffer.loading || orders.loading}>
              <Icon name="refresh" size={15} /> Refresh
            </button>
            <button className="btn btn-primary" onClick={() => setUploadOpen(true)}>
              <Icon name="upload" size={15} /> Upload Excel
            </button>
          </>
        }
      />

      <Tabs tabs={tabs} value={tab} onChange={(k) => setParams({ tab: k })} label="Upload list or sales orders" />

      {tab === 'uploads' ? (
        <section className="card">
          <DataGrid
            id="buffer-v2"
            columns={bufferColumns}
            rows={bufferRows}
            loading={buffer.loading}
            error={buffer.error}
            onRetry={buffer.reload}
            rowKey={(r) => r.recId}
            onRowClick={(r) => navigate(soLink(r.origSalesId))}
            isRowClickable={(r) => Boolean(r.origSalesId)}
            rowLabel={(r) => `Open sales order ${r.origSalesId}`}
            searchPlaceholder="Search order ref., ticket, item, error"
            exportName="Uploads"
            toolbar={
              <>
                <FilterChips
                  label="Filter by status"
                  value={bufferFilter}
                  onChange={setBufferFilter}
                  options={[
                    { key: 'all', label: 'All', count: bufferCounts.all },
                    { key: 'waiting', label: 'Waiting', count: bufferCounts.waiting, tone: 'warning' },
                    { key: BUFFER_STATUS.PROCESSED, label: 'Processed', count: bufferCounts[BUFFER_STATUS.PROCESSED], tone: 'success' },
                    { key: BUFFER_STATUS.MUTATION_APPLIED, label: 'Mutation applied', count: bufferCounts[BUFFER_STATUS.MUTATION_APPLIED], tone: 'info' },
                    { key: BUFFER_STATUS.ERROR, label: 'Error', count: bufferCounts[BUFFER_STATUS.ERROR], tone: 'danger' },
                  ]}
                />
                {waiting && (
                  <span className="live-pill" title="Refreshes every 10 seconds while rows are waiting">
                    <span className="live-dot" /> Waiting for D365
                  </span>
                )}
              </>
            }
            empty={
              <EmptyState
                icon="upload"
                title={bufferFilter === 'all' ? 'No uploads yet' : 'No rows with this status'}
                action={
                  bufferFilter === 'all' && (
                    <button className="btn btn-primary" onClick={() => setUploadOpen(true)}>
                      <Icon name="upload" size={15} /> Upload Excel
                    </button>
                  )
                }
              >
                {bufferFilter === 'all' ? 'Upload your sales lines from Excel to create sales orders in D365.' : 'Choose another status filter.'}
              </EmptyState>
            }
          />
        </section>
      ) : (
        <section className="card">
          <DataGrid
            id="orders"
            columns={orderColumns}
            rows={orderRows}
            loading={orders.loading}
            error={orders.error}
            onRetry={orders.reload}
            rowKey={(r) => r.salesId}
            onRowClick={(r) => navigate(soLink(r.salesId))}
            rowLabel={(r) => `Open sales order ${r.salesId}`}
            searchPlaceholder="Search order, customer"
            exportName="Sales orders"
            toolbar={
              <div className="orders-toolbar">
                <FilterChips
                  label="Which sales orders"
                  value={orderView}
                  onChange={setOrderView}
                  options={ORDER_VIEW_OPTIONS.map((o) => ({ ...o, count: o.key === orderView && !orders.loading ? orderCountLabel : undefined }))}
                />
                {sameView && orders.data.limit && !orders.loading && (
                  <span className="muted updated-at" title="D365 has more orders in this view; the list shows the newest ones.">
                    Showing the latest {orders.data.limit}
                  </span>
                )}
                {sameView && orders.data.updatedAt && !orders.loading && <span className="muted updated-at">Updated {timeAgo(orders.data.updatedAt)}</span>}
              </div>
            }
            empty={
              <EmptyState icon="orders" title={orderView === 'all' ? 'No sales orders yet' : `No ${orderView === 'open' ? 'open' : 'invoiced'} orders`}>
                {orderView === 'all' ? 'Sales orders appear here once D365 has processed your uploads.' : 'Choose another view.'}
              </EmptyState>
            }
          />
        </section>
      )}

      {uploadOpen && <UploadDrawer onClose={() => setUploadOpen(false)} onUploaded={reloadAll} />}
    </>
  );
}
