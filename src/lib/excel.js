// Excel helpers. SheetJS is loaded only when a user actually opens or saves a file,
// so it does not slow down the first page load.

import { UPLOAD_COLUMNS, REQUIRED_HEADERS, MAX_UPLOAD_ROWS, validateUploadRow } from '../../shared/uploadColumns.js';

const loadXlsx = () => import('xlsx');
const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');

const pad = (n) => String(n).padStart(2, '0');

/** Excel cell value -> YYYY-MM-DD where possible. Accepts real dates, dd/mm/yyyy, dd-mm-yyyy and ISO. */
export function toIsoDate(v) {
  if (v === undefined || v === null || v === '') return '';
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    // Excel dates can arrive a few seconds before midnight; nudge forward so the day is right.
    v = new Date(v.getTime() + 60_000);
    return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[ T].*)?$/); // time part ignored
  if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`; // Indian format: day first
  m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  return s; // left as-is; validation reports it
}

/**
 * Maps sheet rows (keyed by the header text) to buffer rows and checks each one.
 * @param {object[]} sheetRows
 */
export function mapSheetRows(sheetRows) {
  const headers = sheetRows.length ? Object.keys(sheetRows[0]) : [];
  const headerMap = {};
  const unknownHeaders = [];
  for (const key of headers) {
    const col = UPLOAD_COLUMNS.find((c) => norm(c.header) === norm(key) || norm(c.field) === norm(key));
    if (col) headerMap[key] = col;
    else if (!/^__EMPTY/.test(key)) unknownHeaders.push(key);
  }
  const present = new Set(Object.values(headerMap).map((c) => c.header));
  const missingColumns = REQUIRED_HEADERS.filter((h) => !present.has(h));

  const rows = sheetRows.map((raw, idx) => {
    const byField = {};
    for (const [key, col] of Object.entries(headerMap)) {
      byField[col.field] = col.type === 'date' ? toIsoDate(raw[key]) : raw[key];
    }
    const { payload, problems } = validateUploadRow(byField);
    return { rowNo: idx + 2, payload, problems };
  });

  return { rows, missingColumns, unknownHeaders, tooMany: rows.length > MAX_UPLOAD_ROWS };
}

/** How well a header row fits the upload: required columns first, then any known column. */
export function scoreHeaders(headers) {
  const known = headers.map((h) => UPLOAD_COLUMNS.find((c) => norm(c.header) === norm(h) || norm(c.field) === norm(h))).filter(Boolean);
  const required = new Set(known.filter((c) => c.required).map((c) => c.field)).size;
  return required * 1000 + known.length;
}

/**
 * Reads an upload file. A workbook can hold several sheets (for example one per site plus a
 * summary sheet): without `sheetName` the sheet whose header row fits best is used.
 */
export async function readUploadFile(file, sheetName) {
  if (file.size > 10 * 1024 * 1024) throw new Error('The file is larger than 10 MB.');
  const XLSX = await loadXlsx();
  const wb = XLSX.read(await file.arrayBuffer(), { cellDates: true });
  if (!wb.SheetNames.length) throw new Error('The file has no sheets.');
  const sheets = wb.SheetNames.map((name) => {
    const header = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '', blankrows: false })[0] ?? [];
    return { name, score: scoreHeaders(header.map(String)) };
  });
  let chosen = sheetName && wb.SheetNames.includes(sheetName) ? sheetName : null;
  if (!chosen) chosen = sheets.reduce((best, sh) => (sh.score > best.score ? sh : best), sheets[0]).name;
  const sheetRows = XLSX.utils
    .sheet_to_json(wb.Sheets[chosen], { defval: '', raw: true })
    .filter((r) => Object.values(r).some((v) => String(v).trim() !== ''));
  if (!sheetRows.length) throw new Error(`Sheet "${chosen}" has no data rows under the header row.`);
  return { ...mapSheetRows(sheetRows), sheetName: chosen, sheets: sheets.map((sh) => sh.name) };
}

export async function downloadTemplate() {
  const XLSX = await loadXlsx();
  // One example row; values are only a guide for the format.
  const example = {
    SalesId: 'SO26-001',
    CustAccount: 'C00125794',
    ItemId: '8306410',
    SalesQty: 16,
    AssortmentType: 'Wholesale Assortment',
    Channel: 'W',
    Site: 'JAM',
    Warehouse: 'JAM-GT',
    Location: '06069-GT-1',
    DeliveryDate: '2026-12-15',
    NoOfCartons: 1,
    TransporterId: 'Trans001',
  };
  const ws = XLSX.utils.aoa_to_sheet([UPLOAD_COLUMNS.map((c) => c.header), UPLOAD_COLUMNS.map((c) => example[c.field] ?? '')]);
  ws['!cols'] = UPLOAD_COLUMNS.map((c) => ({ wch: Math.max(14, c.header.length + 2) }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Sales lines');
  XLSX.writeFile(wb, 'Sales_upload_template.xlsx');
}

/** Exports what the grid shows (visible columns, current filter) to .xlsx. */
export async function exportRows(fileName, columns, rows) {
  const XLSX = await loadXlsx();
  const data = [
    columns.map((c) => c.label),
    ...rows.map((r) => columns.map((c) => {
      const v = c.exportValue ? c.exportValue(r) : c.value ? c.value(r) : r[c.key];
      return typeof v === 'boolean' ? (v ? 'Yes' : 'No') : v ?? '';
    })),
  ];
  const ws = XLSX.utils.aoa_to_sheet(data);
  ws['!cols'] = columns.map((c) => ({ wch: Math.max(10, String(c.label).length + 2) }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Data');
  XLSX.writeFile(wb, `${fileName}.xlsx`);
}
