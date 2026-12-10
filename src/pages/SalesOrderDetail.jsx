import { useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { config } from '../config';
import { useAsync } from '../hooks/useAsync';
import DataGrid from '../components/DataGrid';
import Icon from '../components/ui/Icon';
import { Card, Field, PageHeader, StatusBadge, Tabs } from '../components/ui/basics';
import { ConfirmDialog, EmptyState, ErrorMessage, Spinner, useToast } from '../components/ui/feedback';
import { ORDER_STATUS, LINE_GROUP_STATUS } from '../../shared/statuses.js';
import { date, dateTime, money, qty, yesNo } from '../format';

const TABS = ['lines', 'header', 'groups', 'discount'];
const BACK = [{ label: 'Sales', to: '/sales' }, { label: 'Sales orders', to: '/sales?tab=orders' }];

// Cancelled lines stay visible but do not count in the totals, matching the summary above the grid.
const activeOnly = (key) => (r) => (r.lineStatus === ORDER_STATUS.CANCELLED ? 0 : r[key]);

// SalesOrderLines has no line group field, so the line group is matched from the line groups
// (EYVSalesAssortments): same item, and for a size line the group that has quantity in that size.
// A line that matches no group, or more than one, is left empty rather than guessed.
const pad3 = (v) => String(v ?? '').padStart(3, '0');
function withLineGroups(lines, groups) {
  if (!groups.length) return lines;
  return lines.map((line) => {
    if (line.lineGroup) return line;
    const sameItem = groups.filter((g) => g.itemId === line.itemId);
    const bySize = line.size ? sameItem.filter((g) => g.sizes.some((s) => s.size === pad3(line.size) && s.qty > 0)) : [];
    const match = bySize.length === 1 ? bySize[0] : sameItem.length === 1 ? sameItem[0] : null;
    return match ? { ...line, lineGroup: match.lineGroup } : line;
  });
}

export default function SalesOrderDetail() {
  const { salesId } = useParams();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const tab = TABS.includes(params.get('tab')) ? params.get('tab') : 'lines';
  const setTab = (t) => setParams(t === 'lines' ? {} : { tab: t }, { replace: true });

  const order = useAsync(
    async (signal) => {
      // Header and lines come from standard entities and are required.
      // Line groups and discounts come from Bata entities: if one is not available yet,
      // only that tab shows the problem instead of the whole page failing.
      const optional = (p) => p.then((value) => ({ value }), (error) => (signal.aborted ? Promise.reject(error) : { error }));
      const [header, lines, groups, discount] = await Promise.all([
        api.getOrder(salesId, signal),
        api.getLines(salesId, signal),
        optional(api.getLineGroups(salesId, signal)),
        optional(api.getDiscounts(salesId, signal)),
      ]);
      return {
        header,
        lines: withLineGroups(lines, groups.value ?? []),
        groups: groups.value ?? [],
        groupsError: groups.error ?? null,
        discount: discount.value ?? { summary: {}, lines: [] },
        discountError: discount.error ?? null,
      };
    },
    [salesId]
  );

  const [selectedGroup, setSelectedGroup] = useState(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    const groups = order.data?.groups ?? [];
    if (groups.length && !groups.some((g) => g.lineGroup === selectedGroup)) setSelectedGroup(groups[0].lineGroup);
  }, [order.data, selectedGroup]);

  const d = order.data;
  const activeLines = useMemo(() => (d?.lines ?? []).filter((l) => l.lineStatus !== ORDER_STATUS.CANCELLED), [d]);
  const cancelledCount = (d?.lines.length ?? 0) - activeLines.length;
  const netAmount = activeLines.reduce((a, l) => a + (Number(l.netAmount) || 0), 0);
  const group = d?.groups.find((g) => g.lineGroup === selectedGroup);

  if (order.loading && !d) return <Spinner label={`Loading ${salesId}…`} />;
  if (order.error && !d) {
    return (
      <>
        <PageHeader crumbs={[...BACK, { label: salesId }]} title={salesId} />
        <Card>
          {order.error.status === 404 ? (
            <EmptyState icon="search" title="Sales order not found">
              {order.error.message}
            </EmptyState>
          ) : (
            <ErrorMessage error={order.error} onRetry={order.reload} compact />
          )}
        </Card>
      </>
    );
  }

  const so = d.header;
  const canCancel = config.features.cancelLineGroup && so.status === ORDER_STATUS.OPEN && group && group.status !== LINE_GROUP_STATUS.CANCELLED;

  const doCancel = async () => {
    setCancelling(true);
    try {
      await api.cancelLineGroup(salesId, selectedGroup);
      toast(`Line group ${selectedGroup} cancelled`, { tone: 'success' });
      setConfirmCancel(false);
      await order.reload();
    } catch (e) {
      toast(e.message, { tone: 'error', timeout: 8000 });
      setConfirmCancel(false);
    } finally {
      setCancelling(false);
    }
  };

  const lineColumns = [
    { key: 'lineNum', label: 'Line', align: 'num' },
    { key: 'itemId', label: 'Item number' },
    { key: 'productName', label: 'Product name' },
    { key: 'size', label: 'Size' },
    { key: 'variantNumber', label: 'Variant number', defaultHidden: true },
    { key: 'salesCategory', label: 'Sales category', defaultHidden: true },
    { key: 'lineStatus', label: 'Line status', render: (r) => <StatusBadge value={r.lineStatus} /> },
    { key: 'qty', label: 'Quantity', align: 'num', render: (r) => qty(r.qty), total: true, formatTotal: qty, totalValue: activeOnly('qty') },
    { key: 'unit', label: 'Unit' },
    { key: 'deliveryType', label: 'Delivery type', defaultHidden: true },
    { key: 'unitPrice', label: 'Unit price', align: 'num', render: (r) => money(r.unitPrice) },
    { key: 'discount', label: 'Discount', align: 'num', render: (r) => money(r.discount) },
    { key: 'netAmount', label: 'Net amount', align: 'num', render: (r) => money(r.netAmount), total: true, formatTotal: money, totalValue: activeOnly('netAmount') },
    {
      key: 'lineGroup',
      label: 'Line group',
      render: (r) =>
        r.lineGroup ? (
          <button
            className="link"
            onClick={(e) => {
              e.stopPropagation();
              setSelectedGroup(r.lineGroup);
              setTab('groups');
            }}
          >
            {r.lineGroup}
          </button>
        ) : (
          <span className="muted">—</span>
        ),
    },
    { key: 'lineType', label: 'Line type', defaultHidden: true },
  ];

  const discountColumns = [
    { key: 'lineNum', label: 'Line', align: 'num' },
    { key: 'itemId', label: 'Item number' },
    { key: 'productName', label: 'Product name', defaultHidden: true },
    { key: 'size', label: 'Size' },
    { key: 'qty', label: 'Quantity', align: 'num', render: (r) => qty(r.qty), total: true, formatTotal: qty },
    { key: 'unitPrice', label: 'Unit price', align: 'num', render: (r) => money(r.unitPrice) },
    { key: 'trade', label: 'Trade', align: 'num', render: (r) => money(r.trade), total: true, formatTotal: money },
    { key: 'scheme', label: 'Scheme', align: 'num', render: (r) => money(r.scheme), total: true, formatTotal: money },
    { key: 'ncb', label: 'No claim bonus', align: 'num', render: (r) => money(r.ncb), total: true, formatTotal: money },
    { key: 'cash', label: 'Cash', align: 'num', render: (r) => money(r.cash), total: true, formatTotal: money },
    { key: 'freight', label: 'Freight', align: 'num', render: (r) => money(r.freight), total: true, formatTotal: money },
    { key: 'totalDiscount', label: 'Total discount', align: 'num', render: (r) => money(r.totalDiscount), total: true, formatTotal: money },
    { key: 'netAmount', label: 'Net amount', align: 'num', render: (r) => money(r.netAmount), total: true, formatTotal: money },
    { key: 'style', label: 'Style', defaultHidden: true },
    { key: 'site', label: 'Site', defaultHidden: true },
    { key: 'warehouse', label: 'Warehouse', defaultHidden: true },
    { key: 'location', label: 'Location', defaultHidden: true },
  ];

  const sizes = group?.sizes ?? [];
  const sumOf = (k) => sizes.reduce((a, s) => a + (Number(s[k]) || 0), 0);

  return (
    <>
      <PageHeader
        crumbs={[...BACK, { label: so.salesId }]}
        title={`${so.salesId} · ${so.customerName}`}
        subtitle={`Created ${dateTime(so.createdDateTime)}`}
        meta={
          <>
            <StatusBadge value={so.status} />
            {so.workflowStatus && <StatusBadge value={so.workflowStatus} />}
            {so.creditHoldId && <StatusBadge value="Credit hold" />}
            <span className="muted" style={{ fontSize: 12.5 }}>
              Read-only. Editing and new orders come in the next phase.
            </span>
          </>
        }
        actions={
          <button className="btn" onClick={order.reload} disabled={order.loading}>
            {order.loading ? <span className="spinner spinner-sm" /> : <Icon name="refresh" size={15} />} Refresh
          </button>
        }
      />

      {order.error && <ErrorMessage error={order.error} onRetry={order.reload} compact />}

      {so.creditHoldId && (
        <div className="notice notice-warning" role="status">
          <Icon name="credit" size={18} />
          <span>
            On credit hold (<strong>{so.creditHoldId}</strong>). The order will not move forward until credit management releases it.
          </span>
        </div>
      )}

      <div className="summary">
        <div className="summary-item">
          <div className="summary-label">Customer</div>
          <div className="summary-value" title={so.customerName}>
            {so.customerAccount}
          </div>
        </div>
        <div className="summary-item">
          <div className="summary-label">Site / warehouse</div>
          <div className="summary-value">
            {so.site} / {so.warehouse}
          </div>
        </div>
        <div className="summary-item">
          <div className="summary-label">Requested receipt</div>
          <div className="summary-value">{date(so.requestedReceiptDate) || '—'}</div>
        </div>
        <div className="summary-item">
          <div className="summary-label">Lines</div>
          <div className="summary-value">
            {activeLines.length}
            {cancelledCount > 0 && <span className="muted"> · {cancelledCount} cancelled</span>}
          </div>
        </div>
        <div className="summary-item">
          <div className="summary-label">Quantity</div>
          <div className="summary-value tabular">{qty(activeLines.reduce((a, l) => a + l.qty, 0))} prs</div>
        </div>
        <div className="summary-item">
          <div className="summary-label">Net amount</div>
          <div className="summary-value big tabular">₹ {money(netAmount)}</div>
        </div>
      </div>

      <Tabs
        label="Sales order sections"
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'lines', label: 'Lines', count: d.lines.length },
          { key: 'header', label: 'Header' },
          { key: 'groups', label: 'Line groups', count: d.groups.length },
          { key: 'discount', label: 'Discount details' },
        ]}
      />

      {tab === 'lines' && (
        <section className="card">
          <DataGrid
            id="so-lines"
            columns={lineColumns}
            rows={d.lines}
            rowKey={(r) => r.lineNum}
            rowClassName={(r) => (r.lineStatus === ORDER_STATUS.CANCELLED ? 'row-muted' : '')}
            showTotals
            pageSize={200}
            exportName={`${so.salesId} lines`}
            searchPlaceholder="Search item, size, line group"
            empty={<EmptyState title="No lines on this order" />}
          />
        </section>
      )}

      {tab === 'header' && (
        <Card>
          <div className="dl-groups">
            <div className="dl-group">
              <h3>Sales order</h3>
              <dl>
                <Field label="Sales order">{so.salesId}</Field>
                <Field label="Order type">{so.orderType}</Field>
                <Field label="Customer account">{so.customerAccount}</Field>
                <Field label="Customer name">{so.customerName}</Field>
                <Field label="Invoice account">{so.invoiceAccount}</Field>
              </dl>
            </div>
            <div className="dl-group">
              <h3>Status</h3>
              <dl>
                <Field label="Order status">
                  <StatusBadge value={so.status} />
                </Field>
                <Field label="Document status">{so.documentStatus}</Field>
                {so.releaseStatus && <Field label="Warehouse release status">{so.releaseStatus}</Field>}
                {so.domStatus && <Field label="DOM status">{so.domStatus}</Field>}
              </dl>
            </div>
            <div className="dl-group">
              <h3>Credit &amp; discount</h3>
              <dl>
                <Field label="In credit management">{yesNo(so.inCreditManagement)}</Field>
                <Field label="Exclude from credit management">{yesNo(so.excludeFromCreditMgmt)}</Field>
                <Field label="Total discount %">{money(so.totalDiscountPct)}</Field>
              </dl>
            </div>
            <div className="dl-group">
              <h3>Delivery</h3>
              <dl>
                <Field label="Delivery name">{so.deliveryName}</Field>
                <Field label="Delivery address">{so.deliveryAddress}</Field>
                <Field label="Requested receipt date">{date(so.requestedReceiptDate)}</Field>
                <Field label="Site">{so.site}</Field>
                <Field label="Warehouse">{so.warehouse}</Field>
                <Field label="Location">{so.location}</Field>
              </dl>
            </div>
          </div>
        </Card>
      )}

      {tab === 'groups' && d.groupsError && (
        <Card>
          <ErrorMessage error={{ ...d.groupsError, message: `Line groups could not be loaded: ${d.groupsError.message}` }} onRetry={order.reload} compact />
        </Card>
      )}

      {tab === 'groups' &&
        !d.groupsError &&
        (d.groups.length === 0 ? (
          <Card>
            <EmptyState icon="tag" title="No line groups on this order" />
          </Card>
        ) : (
          <div className="split">
            <section className="card lg-list" aria-label="Line groups">
              {d.groups.map((g) => (
                <button key={g.lineGroup} className={`lg-item ${g.lineGroup === selectedGroup ? 'active' : ''}`} onClick={() => setSelectedGroup(g.lineGroup)}>
                  <span className="lg-top">
                    <span className="lg-id">{g.lineGroup}</span>
                    <StatusBadge value={g.status} />
                  </span>
                  <span className="lg-sub">
                    {[g.warehouse, `${qty(g.totalQty)} prs`, g.noOfCartons ? `${g.noOfCartons} carton${g.noOfCartons === 1 ? '' : 's'}` : '']
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </button>
              ))}
            </section>

            {group && (
              <div style={{ minWidth: 0 }}>
                <Card
                  title={`Line group ${group.lineGroup}`}
                  actions={
                    config.features.cancelLineGroup && (
                      <button className="btn btn-sm btn-danger" disabled={!canCancel} onClick={() => setConfirmCancel(true)} title={canCancel ? '' : 'Only open line groups on open orders can be cancelled'}>
                        <Icon name="ban" size={14} /> Cancel line group
                      </button>
                    )
                  }
                >
                  <dl className="dl-grid">
                    <Field label="Item number">{group.itemId}</Field>
                    <Field label="Line group status">
                      <StatusBadge value={group.status} />
                    </Field>
                    <Field label="Customer">{group.customer || so.customerAccount}</Field>
                    <Field label="Delivery date">{date(group.deliveryDate)}</Field>
                    <Field label="Line group qty">{qty(group.totalQty)}</Field>
                    <Field label="Line quantity">{qty(group.lineQty)}</Field>
                    <Field label="Assortment type">{group.assortmentType}</Field>
                    <Field label="Assortment ID">{group.assortmentId}</Field>
                    <Field label="Packing assortment total">{qty(group.packingAssortmentTotal)}</Field>
                    <Field label="Site">{group.site || so.site}</Field>
                    <Field label="Warehouse">{group.warehouse}</Field>
                    <Field label="Location">{group.location}</Field>
                    <Field label="No. of cartons">{qty(group.noOfCartons)}</Field>
                    <Field label="Pack size">{qty(group.packSize)}</Field>
                    <Field label="MRP code">{group.mrpCode}</Field>
                    <Field label="Division code">{group.divisionCode}</Field>
                  </dl>
                </Card>

                <section className="card">
                  <div className="card-head">
                    <h2 className="card-title">Size matrix</h2>
                    <span className="muted" style={{ fontSize: 12.5 }}>
                      {sizes.filter((s) => s.qty).length} of {sizes.length} sizes used
                    </span>
                  </div>
                  {sizes.length ? (
                    <div className="table-scroll">
                      <table className="grid size-matrix">
                        <thead>
                          <tr>
                            <th className="row-label">Size</th>
                            {sizes.map((s) => (
                              <th key={s.size}>{s.size}</th>
                            ))}
                            <th className="total-col">Total</th>
                          </tr>
                        </thead>
                        <tbody>
                          {[
                            ['Packing assortment', 'packing'],
                            ['Quantity', 'qty'],
                          ]
                            // D365 sends a packing row only for some line groups; hide it when empty.
                            .filter(([, k]) => k === 'qty' || sumOf(k) > 0)
                            .map(([label, k]) => (
                            <tr key={k}>
                              <td className="row-label">{label}</td>
                              {sizes.map((s) => (
                                <td key={s.size} className={`num ${s[k] ? '' : 'zero'}`} style={{ textAlign: 'center' }}>
                                  {s[k]}
                                </td>
                              ))}
                              <td className="total-col">{sumOf(k)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <EmptyState title="No size breakdown for this line group" />
                  )}
                </section>
              </div>
            )}
          </div>
        ))}

      {tab === 'discount' && d.discountError && (
        <Card>
          <ErrorMessage error={{ ...d.discountError, message: `Discount details could not be loaded: ${d.discountError.message}` }} onRetry={order.reload} compact />
        </Card>
      )}

      {tab === 'discount' && !d.discountError && (
        <>
          <section className="card" style={{ marginBottom: 16 }}>
            <div className="money-tiles">
              {[
                ['Trade discount', d.discount.summary.trade],
                ['Scheme discount', d.discount.summary.scheme],
                ['No claim bonus', d.discount.summary.ncb],
                ['Cash discount', d.discount.summary.cash],
                ['Freight discount', d.discount.summary.freight],
              ].map(([label, v]) => (
                <div key={label} className="money-tile">
                  <div className="label">{label}</div>
                  <div className="value">{money(v ?? 0)}</div>
                </div>
              ))}
              <div className="money-tile total">
                <div className="label">Total discount</div>
                <div className="value">{money(d.discount.summary.total ?? 0)}</div>
              </div>
            </div>
          </section>
          <section className="card">
            <DataGrid
              id="so-discounts"
              columns={discountColumns}
              rows={d.discount.lines}
              rowKey={(r) => r.lineNum}
              showTotals
              pageSize={200}
              exportName={`${so.salesId} discounts`}
              searchable={false}
              empty={<EmptyState title="No discounts on this order" />}
            />
          </section>
        </>
      )}

      {confirmCancel && group && (
        <ConfirmDialog
          title={`Cancel line group ${group.lineGroup}?`}
          danger
          busy={cancelling}
          confirmLabel="Cancel line group"
          cancelLabel="Keep it"
          onCancel={() => setConfirmCancel(false)}
          onConfirm={doCancel}
          message={
            <>
              <p>
                All lines in this group ({qty(group.totalQty)} prs, {group.noOfCartons} carton{group.noOfCartons === 1 ? '' : 's'}) on{' '}
                <strong>{so.salesId}</strong> will be cancelled in D365.
              </p>
              <p>This cannot be undone from the app.</p>
            </>
          }
        />
      )}
    </>
  );
}
