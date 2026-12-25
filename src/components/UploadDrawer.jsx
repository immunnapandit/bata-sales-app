import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { UPLOAD_COLUMNS, MAX_UPLOAD_ROWS } from '../../shared/uploadColumns.js';
import { readUploadFile, downloadTemplate } from '../lib/excel';
import Icon from './ui/Icon';
import { ErrorMessage, useToast } from './ui/feedback';
import { useAuth } from '../auth/AuthContext';

const STOCK_BADGE = {
  ok: { tone: 'success', label: 'In stock' },
  short: { tone: 'warning', label: 'Short' },
  none: { tone: 'danger', label: 'No stock' },
  unknown: { tone: 'neutral', label: 'Not checked' },
};

const STEPS = ['Choose file', 'Review rows', 'Sent to D365'];

export default function UploadDrawer({ onClose, onUploaded }) {
  const toast = useToast();
  const inputRef = useRef(null);
  const [step, setStep] = useState(0);
  const [fileName, setFileName] = useState('');
  const fileRef = useRef(null);
  const [parsed, setParsed] = useState(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState(null);
  const [drag, setDrag] = useState(false);
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState(null);
  const { user } = useAuth() ?? {};
  const stockMode = user?.inventoryCheck ?? 'warn';
  const [stock, setStock] = useState(null); // { loading } | { available, reason, mode, rows, summary }

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && !sending && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, sending]);

  const pickFile = async (file, sheetName) => {
    if (!file) return;
    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) {
      setError({ message: 'Choose an Excel (.xlsx, .xls) or .csv file.' });
      return;
    }
    setError(null);
    setReading(true);
    setFileName(file.name);
    fileRef.current = file;
    try {
      const p = await readUploadFile(file, sheetName);
      setParsed(p);
      setOnlyProblems(false);
      setStep(1);
    } catch (e) {
      setError({ message: e.message || 'The file could not be read.' });
    } finally {
      setReading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const ok = parsed?.rows.filter((r) => !r.problems.length) ?? [];
  const bad = parsed?.rows.filter((r) => r.problems.length) ?? [];

  // Stock check of the ready rows, against on-hand stock in D365 (plan assortment).
  const checkable = Boolean(parsed) && !parsed.missingColumns.length && !parsed.tooMany && ok.length > 0 && stockMode !== 'off';
  useEffect(() => {
    if (!checkable) {
      setStock(null);
      return undefined;
    }
    const ctrl = new AbortController();
    setStock({ loading: true });
    api
      .checkInventory(ok.map((r) => r.payload), ctrl.signal)
      .then((res) => setStock(res))
      .catch((e) => !ctrl.signal.aborted && setStock({ available: false, reason: e.message }));
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-check when a new file or sheet is read
  }, [parsed, checkable]);

  const stockByRow = new Map();
  if (stock?.available) ok.forEach((r, i) => stockByRow.set(r.rowNo, stock.rows[i]));
  // Block mode: every row of a sales order with a line short of stock stays out.
  const blockedOrders = new Set();
  if (stock?.available && stock.mode === 'block') {
    ok.forEach((r) => {
      const st = stockByRow.get(r.rowNo)?.status;
      if (st === 'short' || st === 'none') blockedOrders.add(r.payload.SalesId);
    });
  }
  const sendable = ok.filter((r) => !blockedOrders.has(r.payload.SalesId));
  const shortRows = ok.filter((r) => ['short', 'none'].includes(stockByRow.get(r.rowNo)?.status));
  const blocked = !parsed || parsed.missingColumns.length > 0 || parsed.tooMany || sendable.length === 0 || Boolean(stock?.loading);
  const previewCols = UPLOAD_COLUMNS.filter((c) => parsed?.rows.some((r) => r.payload[c.field] !== undefined));
  const shown = (onlyProblems ? bad : parsed?.rows ?? []).slice(0, 500);

  const send = async () => {
    setSending(true);
    setError(null);
    try {
      const res = await api.uploadRows(sendable.map((r) => r.payload));
      setResult(res);
      setStep(2);
      onUploaded?.();
      toast(`${res.inserted} row${res.inserted === 1 ? '' : 's'} sent to D365`, { tone: res.failed ? 'info' : 'success' });
    } catch (e) {
      setError(e);
    } finally {
      setSending(false);
    }
  };

  const reset = () => {
    setStep(0);
    setParsed(null);
    setResult(null);
    setError(null);
  };

  return (
    <div className="drawer-backdrop" onMouseDown={() => !sending && onClose()}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="Upload sales lines" onMouseDown={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <div>
            <h2>Upload sales lines</h2>
            <p>Rows go into the sales line group buffer; D365 then creates the sales orders.</p>
          </div>
          <button className="icon-btn" onClick={onClose} disabled={sending} aria-label="Close">
            <Icon name="close" size={18} />
          </button>
        </div>

        <div className="drawer-body">
          <ol className="stepper" aria-label="Progress">
            {STEPS.map((s, i) => (
              <li key={s} className={`step ${i < step ? 'done' : i === step ? 'current' : ''}`} style={{ listStyle: 'none' }}>
                <span className="step-num">{i < step ? <Icon name="check" size={12} strokeWidth={3} /> : i + 1}</span>
                {s}
              </li>
            ))}
          </ol>

          {error && <ErrorMessage error={error} compact />}

          {step === 0 && (
            <>
              <div
                className={`dropzone ${drag ? 'drag' : ''}`}
                role="button"
                tabIndex={0}
                onClick={() => inputRef.current?.click()}
                onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && inputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDrag(true);
                }}
                onDragLeave={() => setDrag(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDrag(false);
                  pickFile(e.dataTransfer.files?.[0]);
                }}
              >
                {reading ? <span className="spinner" /> : <Icon name="upload" size={28} />}
                <strong>{reading ? `Reading ${fileName}…` : 'Drop the Excel file here, or click to browse'}</strong>
                <span className="muted">.xlsx, .xls or .csv · the sheet with the right columns is picked · header row first · up to {MAX_UPLOAD_ROWS.toLocaleString('en-IN')} rows</span>
                <input ref={inputRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={(e) => pickFile(e.target.files?.[0])} />
              </div>

              <div style={{ marginTop: 20 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                  <strong>Columns</strong>
                  <button className="btn btn-sm" onClick={() => downloadTemplate().catch(() => toast('Template could not be created', { tone: 'error' }))}>
                    <Icon name="download" size={14} /> Download template
                  </button>
                </div>
                <div className="col-list">
                  {UPLOAD_COLUMNS.map((c) => (
                    <span key={c.field} className={`col-tag ${c.required ? 'req' : ''}`}>
                      {c.header}
                      {c.required && ' *'}
                    </span>
                  ))}
                </div>
                <p className="form-hint">* required. Dates as DD/MM/YYYY or YYYY-MM-DD. Column names are matched without regard to case or spaces.</p>
              </div>
            </>
          )}

          {step === 1 && parsed && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
                <Icon name="file" size={18} />
                <strong>{fileName}</strong>
                {parsed.sheets?.length > 1 && (
                  <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}>
                    Sheet
                    <select className="select" style={{ height: 30, padding: '0 8px' }} value={parsed.sheetName} disabled={reading} onChange={(e) => pickFile(fileRef.current, e.target.value)}>
                      {parsed.sheets.map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <span className="muted">{parsed.rows.length.toLocaleString('en-IN')} rows</span>
                <span className="badge badge-success">{ok.length} ready</span>
                {bad.length > 0 && <span className="badge badge-danger">{bad.length} with problems</span>}
                {bad.length > 0 && (
                  <label style={{ marginLeft: 'auto', display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}>
                    <input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} />
                    Show only rows with problems
                  </label>
                )}
              </div>

              {parsed.missingColumns.length > 0 && (
                <div className="notice notice-warning">
                  <Icon name="alert" size={18} />
                  <span>Required columns missing: {parsed.missingColumns.join(', ')}. Fix the header row and choose the file again.</span>
                </div>
              )}
              {parsed.tooMany && (
                <div className="notice notice-warning">
                  <Icon name="alert" size={18} />
                  <span>The file has more than {MAX_UPLOAD_ROWS.toLocaleString('en-IN')} rows. Split it into smaller files.</span>
                </div>
              )}
              {stock?.loading && (
                <div className="notice notice-info">
                  <span className="spinner spinner-sm" />
                  <span>Checking stock in D365…</span>
                </div>
              )}
              {stock && !stock.loading && !stock.available && (
                <div className="notice notice-info">
                  <Icon name="info" size={18} />
                  <span>Stock was not checked. {stock.reason} The rows can still be sent.</span>
                </div>
              )}
              {stock?.available && shortRows.length > 0 && (
                <div className="notice notice-warning">
                  <Icon name="alert" size={18} />
                  <span>
                    {shortRows.length} row{shortRows.length === 1 ? '' : 's'} ask{shortRows.length === 1 ? 's' : ''} for more than the warehouse has in stock.{' '}
                    {stock.mode === 'block'
                      ? `${blockedOrders.size} sales order${blockedOrders.size === 1 ? '' : 's'} with such lines will not be sent (all their lines).`
                      : 'You can still send them; check the Stock column.'}
                  </span>
                </div>
              )}
              {stock?.available && shortRows.length === 0 && (
                <div className="notice notice-success">
                  <Icon name="check" size={18} />
                  <span>Stock checked: the warehouses have enough stock for all ready rows.</span>
                </div>
              )}
              {parsed.unknownHeaders.length > 0 && (
                <div className="notice notice-info">
                  <Icon name="info" size={18} />
                  <span>These columns are not used and will be ignored: {parsed.unknownHeaders.join(', ')}</span>
                </div>
              )}

              <div className="card">
                <div className="table-scroll" style={{ maxHeight: 'calc(100vh - 380px)' }}>
                  <table className="grid">
                    <thead>
                      <tr>
                        <th className="num">Row</th>
                        <th>Check</th>
                        {stockMode !== 'off' && <th>Stock</th>}
                        {previewCols.map((c) => (
                          <th key={c.field} className={c.type === 'number' || c.type === 'integer' ? 'num' : ''}>
                            {c.header}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {shown.map((r) => (
                        <tr key={r.rowNo}>
                          <td className="num muted">{r.rowNo}</td>
                          <td>
                            {r.problems.length ? (
                              <span className="cell-error" title={r.problems.join('; ')}>
                                {r.problems.join('; ')}
                              </span>
                            ) : (
                              <span className="badge badge-success">OK</span>
                            )}
                          </td>
                          {stockMode !== 'off' && (
                            <td>
                              {(() => {
                                if (r.problems.length) return <span className="muted">—</span>;
                                if (stock?.loading) return <span className="muted">Checking…</span>;
                                const st = stockByRow.get(r.rowNo);
                                if (!st) return <span className="muted">—</span>;
                                const b = STOCK_BADGE[st.status] ?? STOCK_BADGE.unknown;
                                const off = blockedOrders.has(r.payload.SalesId);
                                const title = [st.message, off ? 'Not sent: this sales order has a line without enough stock.' : ''].filter(Boolean).join(' ');
                                return (
                                  <span title={title || undefined}>
                                    <span className={`badge badge-${b.tone}`}>{off && st.status === 'ok' ? 'Order held' : b.label}</span>
                                    {st.message && <span className="cell-error" style={{ marginLeft: 6, color: 'var(--n-700)' }}>{st.message}</span>}
                                  </span>
                                );
                              })()}
                            </td>
                          )}
                          {previewCols.map((c) => (
                            <td key={c.field} className={c.type === 'number' || c.type === 'integer' ? 'num' : ''}>
                              {String(r.payload[c.field] ?? '')}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              {(onlyProblems ? bad : parsed.rows).length > shown.length && (
                <p className="form-hint">Showing the first {shown.length} rows.</p>
              )}
              <p className="form-hint">
                Rows with problems are not sent. After the insert, D365 runs its own checks; rows it rejects show in the upload list with status
                Error and the reason.
              </p>
            </>
          )}

          {step === 2 && result && (
            <>
              <div className={`notice ${result.failed ? 'notice-warning' : 'notice-success'}`}>
                <Icon name={result.failed ? 'alert' : 'checkCircle'} size={18} />
                <span>
                  {result.inserted.toLocaleString('en-IN')} row{result.inserted === 1 ? '' : 's'} inserted into the buffer
                  {result.failed ? `, ${result.failed} failed` : ''}.
                </span>
              </div>
              <p>
                D365 picks the rows up and creates the sales orders. In the upload list the status changes from <strong>Not processed</strong> to{' '}
                <strong>Processed</strong> (with the sales order number) or <strong>Error</strong> (with the reason). The list refreshes on its own
                while rows are waiting.
              </p>
              {result.failed > 0 && (
                <div className="card" style={{ marginTop: 16 }}>
                  <div className="card-head">
                    <h3 className="card-title">Rows not inserted</h3>
                  </div>
                  <div className="table-scroll" style={{ maxHeight: 300 }}>
                    <table className="grid">
                      <thead>
                        <tr>
                          <th className="num">Row</th>
                          <th>Reason</th>
                        </tr>
                      </thead>
                      <tbody>
                        {result.results
                          .filter((r) => !r.ok)
                          .map((r) => (
                            <tr key={r.index}>
                              <td className="num">{sendable[r.index]?.rowNo ?? r.index + 1}</td>
                              <td className="cell-error" style={{ maxWidth: 'none', display: 'table-cell', whiteSpace: 'normal' }}>
                                {r.error}
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div className="drawer-foot">
          {step === 1 && (
            <>
              <button className="btn" onClick={reset} disabled={sending}>
                Choose another file
              </button>
              <span className="spacer" />
              <button className="btn btn-primary" onClick={send} disabled={blocked || sending}>
                {sending ? <span className="spinner spinner-sm" /> : <Icon name="upload" size={15} />}
                {sending ? 'Sending…' : `Send ${sendable.length.toLocaleString('en-IN')} row${sendable.length === 1 ? '' : 's'} to D365`}
              </button>
            </>
          )}
          {step === 0 && (
            <>
              <span className="spacer" />
              <button className="btn" onClick={onClose}>
                Cancel
              </button>
            </>
          )}
          {step === 2 && (
            <>
              <button className="btn" onClick={reset}>
                Upload another file
              </button>
              <span className="spacer" />
              <button className="btn btn-dark" onClick={onClose}>
                Done
              </button>
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
