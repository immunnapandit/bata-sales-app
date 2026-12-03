import { useState } from 'react';
import { api } from '../api';
import { config } from '../config';
import { useAsync } from '../hooks/useAsync';
import DataGrid from '../components/DataGrid';
import Icon from '../components/ui/Icon';
import { PageHeader } from '../components/ui/basics';
import { EmptyState, ErrorMessage } from '../components/ui/feedback';
import { qty } from '../format';

const columns = [
  { key: 'itemId', label: 'Item number' },
  { key: 'available', label: 'Available', align: 'num', render: (r) => qty(r.available), total: true, formatTotal: qty },
  { key: 'availableCartons', label: 'Available cartons', align: 'num', render: (r) => qty(r.availableCartons), total: true, formatTotal: qty },
  { key: 'planNumber', label: 'Plan number' },
  { key: 'assortmentNumber', label: 'Assortment number' },
  { key: 'bataBatchNumber', label: 'Bata batch number' },
  { key: 'assortmentId', label: 'Assortment ID' },
  { key: 'totalSizeWiseQty', label: 'Total size-wise qty' },
  { key: 'site', label: 'Site', defaultHidden: true },
  { key: 'warehouse', label: 'Warehouse', defaultHidden: true },
  { key: 'location', label: 'Location' },
  { key: 'batchNumber', label: 'Batch number' },
];

export default function PlanAssortment() {
  const pageSize = config.planAssortmentPageSize;
  const sites = useAsync((signal) => api.listSites(signal), []);
  const [site, setSite] = useState('');
  const [warehouse, setWarehouse] = useState('');
  const [item, setItem] = useState('');
  const [applied, setApplied] = useState(null); // { site, warehouse, item }
  const [page, setPage] = useState(0);

  const result = useAsync(
    (signal) => api.planAssortment({ ...applied, page, pageSize }, signal),
    [applied, page],
    { enabled: Boolean(applied), keepData: false }
  );

  const warehouses = sites.data?.find((s) => s.site === site)?.warehouses ?? [];

  const apply = (e) => {
    e.preventDefault();
    setPage(0);
    setApplied({ site, warehouse, item: item.trim() });
  };

  const dirty = applied && (applied.site !== site || applied.warehouse !== warehouse || applied.item !== item.trim());

  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Inventory' }]}
        title="Plan assortment"
        subtitle="On-hand stock by plan, assortment and batch (EYV Plan Assortment View). Read-only."
      />

      <section className="card" style={{ marginBottom: 16 }}>
        <form className="card-body" onSubmit={apply}>
          {sites.error && <ErrorMessage error={sites.error} onRetry={sites.reload} compact />}
          <div className="form-row">
            <div className="form-field">
              <label htmlFor="pa-site">
                Site <span className="req">*</span>
              </label>
              <select
                id="pa-site"
                className="select"
                value={site}
                disabled={sites.loading}
                onChange={(e) => {
                  const s = e.target.value;
                  setSite(s);
                  const wh = sites.data?.find((x) => x.site === s)?.warehouses ?? [];
                  setWarehouse(wh.length === 1 ? wh[0].warehouse : '');
                }}
              >
                <option value="">{sites.loading ? 'Loading sites…' : 'Select site'}</option>
                {(sites.data ?? []).map((s) => (
                  <option key={s.site} value={s.site}>
                    {s.site}
                    {s.name && s.name !== s.site ? ` – ${s.name}` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-field">
              <label htmlFor="pa-wh">
                Warehouse <span className="req">*</span>
              </label>
              <select id="pa-wh" className="select" value={warehouse} onChange={(e) => setWarehouse(e.target.value)} disabled={!site}>
                <option value="">Select warehouse</option>
                {warehouses.map((w) => (
                  <option key={w.warehouse} value={w.warehouse}>
                    {w.warehouse}
                    {w.name && w.name !== w.warehouse ? ` – ${w.name}` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-field">
              <label htmlFor="pa-item">Item number starts with</label>
              <input id="pa-item" className="input" value={item} maxLength={20} onChange={(e) => setItem(e.target.value)} placeholder="Optional, e.g. 1116" />
            </div>
            <button className="btn btn-primary" disabled={!site || !warehouse || result.loading}>
              {result.loading ? <span className="spinner spinner-sm" /> : <Icon name="filter" size={15} />}
              {applied ? 'Apply' : 'Show stock'}
            </button>
          </div>
          <p className="form-hint">
            {dirty
              ? 'Filters changed. Choose Apply to load the new selection.'
              : 'Stock is only loaded for the chosen site and warehouse, so the view stays fast.'}
          </p>
        </form>
      </section>

      <section className="card">
        {!applied ? (
          <EmptyState icon="inventory" title="Choose a site and a warehouse">
            Then select Show stock. Add an item number to narrow it down further.
          </EmptyState>
        ) : (
          <DataGrid
            id="plan-assortment"
            columns={columns}
            rows={result.data?.rows}
            loading={result.loading}
            error={result.error}
            onRetry={result.reload}
            rowKey={(r, i) => `${r.batchNumber}-${r.location}-${i}`}
            searchPlaceholder="Search within this page"
            showTotals
            exportName={`Plan assortment ${applied.site} ${applied.warehouse}`}
            serverPaging={{ page, pageSize, total: result.data?.total ?? 0, onPage: setPage }}
            toolbar={
              <span className="muted" style={{ fontSize: 12.5 }}>
                {applied.site} / {applied.warehouse}
                {applied.item ? ` · item ${applied.item}…` : ''}
              </span>
            }
            empty={<EmptyState icon="inventory" title="No stock for this selection" />}
          />
        )}
      </section>
    </>
  );
}
