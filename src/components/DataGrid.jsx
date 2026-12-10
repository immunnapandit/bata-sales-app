import { useEffect, useMemo, useRef, useState } from 'react';
import Icon from './ui/Icon';
import { EmptyState, ErrorMessage, Skeleton, useToast } from './ui/feedback';
import { exportRows } from '../lib/excel';

/**
 * Data grid used on every list in the app.
 *
 * columns: [{
 *   key, label,
 *   render?(row)      – cell content
 *   value?(row)       – value used for search / sort / totals / export (default row[key])
 *   align?: 'num'
 *   sortable?: false
 *   total?: true, formatTotal?(n), totalValue?(row) – value counted in the total (default value)
 *   defaultHidden?: true
 * }]
 * isRowClickable?(row) – limit which rows open on click
 */
export default function DataGrid({
  id,
  columns,
  rows,
  loading,
  error,
  onRetry,
  onRowClick,
  rowKey = (r, i) => r.id ?? i,
  rowLabel,
  searchable = true,
  searchPlaceholder = 'Search',
  pageSize = 50,
  empty,
  toolbar,
  showTotals = false,
  exportName,
  serverPaging, // { page, pageSize, total, onPage }
  maxHeight = 'calc(100vh - 300px)',
  rowClassName,
  isRowClickable,
}) {
  const toast = useToast();
  const storageKey = id ? `soh.grid.${id}.hidden` : null;
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState({ key: null, dir: 1 });
  const [page, setPage] = useState(0);
  const [hidden, setHidden] = useState(() => {
    try {
      const saved = storageKey && localStorage.getItem(storageKey);
      if (saved) return new Set(JSON.parse(saved));
    } catch {
      /* storage blocked */
    }
    return new Set(columns.filter((c) => c.defaultHidden).map((c) => c.key));
  });
  const [chooserOpen, setChooserOpen] = useState(false);
  const chooserRef = useRef(null);

  useEffect(() => {
    try {
      if (storageKey) localStorage.setItem(storageKey, JSON.stringify([...hidden]));
    } catch {
      /* ignore */
    }
  }, [hidden, storageKey]);

  useEffect(() => {
    if (!chooserOpen) return undefined;
    const close = (e) => !chooserRef.current?.contains(e.target) && setChooserOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [chooserOpen]);

  const visibleCols = columns.filter((c) => !hidden.has(c.key));
  const valueOf = (col, row) => (col.value ? col.value(row) : row[col.key]);

  const filtered = useMemo(() => {
    if (!rows) return [];
    const q = query.trim().toLowerCase();
    let out = q ? rows.filter((r) => columns.some((c) => String(valueOf(c, r) ?? '').toLowerCase().includes(q))) : rows;
    if (sort.key) {
      const col = columns.find((c) => c.key === sort.key);
      if (col) {
        out = [...out].sort((a, b) => {
          const va = valueOf(col, a);
          const vb = valueOf(col, b);
          if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * sort.dir;
          return String(va ?? '').localeCompare(String(vb ?? ''), undefined, { numeric: true }) * sort.dir;
        });
      }
    }
    return out;
     
  }, [rows, query, sort, columns]);

  useEffect(() => setPage(0), [query, rows]);

  const total = serverPaging ? serverPaging.total : filtered.length;
  const size = serverPaging ? serverPaging.pageSize : pageSize;
  const pages = Math.max(1, Math.ceil(total / size));
  const current = serverPaging ? serverPaging.page : Math.min(page, pages - 1);
  const visible = serverPaging ? filtered : filtered.slice(current * size, current * size + size);
  const goto = (p) => (serverPaging ? serverPaging.onPage(p) : setPage(p));
  const firstRow = total ? current * size + 1 : 0;
  const lastRow = Math.min(total, current * size + (serverPaging ? filtered.length : visible.length));

  const toggleSort = (col) => {
    if (col.sortable === false) return;
    setSort((s) => (s.key === col.key ? (s.dir === 1 ? { key: col.key, dir: -1 } : { key: null, dir: 1 }) : { key: col.key, dir: 1 }));
  };

  const doExport = async () => {
    try {
      await exportRows(exportName, visibleCols, filtered);
    } catch {
      toast('Export could not be created.', { tone: 'error' });
    }
  };

  const showSkeleton = loading && !rows?.length;

  return (
    <div className="grid-wrap">
      <div className="grid-toolbar">
        {searchable && (
          <label className="search-box">
            <Icon name="search" size={15} />
            <input value={query} placeholder={searchPlaceholder} onChange={(e) => setQuery(e.target.value)} aria-label={searchPlaceholder} />
            {query && (
              <button className="icon-btn" onClick={() => setQuery('')} aria-label="Clear search">
                <Icon name="close" size={13} />
              </button>
            )}
          </label>
        )}
        {toolbar}
        <div className="grid-toolbar-right">
          {loading && rows?.length > 0 && <span className="spinner spinner-sm" aria-label="Refreshing" />}
          <span className="grid-count">
            {total.toLocaleString('en-IN')} {total === 1 ? 'record' : 'records'}
          </span>
          {exportName && (
            <button className="btn btn-ghost btn-sm" onClick={doExport} disabled={!filtered.length}>
              <Icon name="excel" size={15} /> Export
            </button>
          )}
          <div className="menu-anchor" ref={chooserRef}>
            <button className="btn btn-ghost btn-sm" onClick={() => setChooserOpen((o) => !o)} aria-expanded={chooserOpen}>
              <Icon name="columns" size={15} /> Columns
            </button>
            {chooserOpen && (
              <div className="menu" role="menu">
                <div className="menu-title">Show columns</div>
                {columns.map((c) => (
                  <label key={c.key} className="menu-check">
                    <input
                      type="checkbox"
                      checked={!hidden.has(c.key)}
                      disabled={!hidden.has(c.key) && visibleCols.length === 1}
                      onChange={() =>
                        setHidden((h) => {
                          const n = new Set(h);
                          if (n.has(c.key)) n.delete(c.key);
                          else n.add(c.key);
                          return n;
                        })
                      }
                    />
                    {c.label}
                  </label>
                ))}
                <button className="menu-reset" onClick={() => setHidden(new Set(columns.filter((c) => c.defaultHidden).map((c) => c.key)))}>
                  Reset to default
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* A failed reload keeps the rows already on screen and shows the error above them. */}
      {error && rows?.length > 0 && (
        <div className="grid-error">
          <ErrorMessage error={error} onRetry={onRetry} compact />
        </div>
      )}
      {error && !rows?.length ? (
        <ErrorMessage error={error} onRetry={onRetry} />
      ) : showSkeleton ? (
        <Skeleton rows={8} cols={Math.min(visibleCols.length, 8)} />
      ) : !filtered.length ? (
        query ? (
          <EmptyState icon="search" title="No matches">
            Nothing matches “{query}”.
          </EmptyState>
        ) : (
          empty ?? <EmptyState title="No records" />
        )
      ) : (
        <div className="table-scroll" style={{ maxHeight }}>
          <table className="grid">
            <thead>
              <tr>
                {visibleCols.map((c) => {
                  const sorted = sort.key === c.key;
                  return (
                    <th
                      key={c.key}
                      className={`${c.align === 'num' ? 'num' : ''} ${c.sortable === false ? '' : 'sortable'}`}
                      aria-sort={sorted ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}
                      onClick={() => toggleSort(c)}
                    >
                      <span className="th-inner">
                        {c.label}
                        {sorted && <Icon name={sort.dir === 1 ? 'sortAsc' : 'sortDesc'} size={11} />}
                      </span>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {visible.map((r, i) => {
                const key = rowKey(r, i);
                const clickable = Boolean(onRowClick) && (!isRowClickable || isRowClickable(r));
                return (
                  <tr
                    key={key}
                    className={`${clickable ? 'clickable' : ''} ${rowClassName ? rowClassName(r) : ''}`}
                    onClick={clickable ? () => onRowClick(r) : undefined}
                    onKeyDown={clickable ? (e) => e.key === 'Enter' && onRowClick(r) : undefined}
                    tabIndex={clickable ? 0 : undefined}
                    aria-label={clickable && rowLabel ? rowLabel(r) : undefined}
                  >
                    {visibleCols.map((c) => (
                      <td key={c.key} className={c.align === 'num' ? 'num' : ''}>
                        {c.render ? c.render(r) : valueOf(c, r)}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
            {showTotals && (
              <tfoot>
                <tr>
                  {visibleCols.map((c, idx) => (
                    <td key={c.key} className={c.align === 'num' ? 'num' : ''}>
                      {c.total
                        ? (c.formatTotal || ((v) => v.toFixed(2)))(filtered.reduce((a, r) => a + (Number(c.totalValue ? c.totalValue(r) : valueOf(c, r)) || 0), 0))
                        : idx === 0
                        ? 'Total'
                        : ''}
                    </td>
                  ))}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}

      {(!error || rows?.length > 0) && total > size && (
        <div className="pager">
          <span>
            {firstRow.toLocaleString('en-IN')}–{lastRow.toLocaleString('en-IN')} of {total.toLocaleString('en-IN')}
          </span>
          <button className="icon-btn bordered" disabled={current === 0 || loading} onClick={() => goto(current - 1)} aria-label="Previous page">
            <Icon name="chevronLeft" size={15} />
          </button>
          <span>
            Page {current + 1} of {pages}
          </span>
          <button className="icon-btn bordered" disabled={current >= pages - 1 || loading} onClick={() => goto(current + 1)} aria-label="Next page">
            <Icon name="chevronRight" size={15} />
          </button>
        </div>
      )}
    </div>
  );
}
