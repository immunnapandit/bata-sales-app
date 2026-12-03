// Excel upload definition for the Sales line group buffer.
// Used by the browser (to check the file before sending) and by the server
// (which checks every row again – the browser is never trusted).
//
// `field` is the field on the buffer entity. TODO(verify) the names on the dev VM.

export const MAX_UPLOAD_ROWS = 2000;

export const UPLOAD_COLUMNS = [
  { header: 'Sales order', field: 'SalesOrder', required: true, maxLength: 20 },
  { header: 'Customer account', field: 'CustAccount', required: true, maxLength: 20 },
  { header: 'Item number', field: 'ItemId', required: true, maxLength: 20 },
  { header: 'Quantity', field: 'Qty', required: true, type: 'number', min: 0.0001 },
  { header: 'Assortment type', field: 'AssortmentType', maxLength: 40 },
  { header: 'Channel', field: 'Channel', maxLength: 10 },
  { header: 'Site', field: 'InventSiteId', required: true, maxLength: 10 },
  { header: 'Warehouse', field: 'InventLocationId', required: true, maxLength: 10 },
  { header: 'Location', field: 'WMSLocationId', maxLength: 20 },
  { header: 'Delivery date', field: 'DeliveryDate', type: 'date' },
  { header: 'No of cartons', field: 'NoOfCartons', type: 'integer', min: 0 },
  { header: 'Pool', field: 'Pool', maxLength: 10 },
  { header: 'Location ID', field: 'LocationId', maxLength: 20 },
  { header: 'Transporter id', field: 'TransporterId', maxLength: 20 },
  { header: 'Ticket number', field: 'TicketNumber', maxLength: 40 },
];

export const REQUIRED_HEADERS = UPLOAD_COLUMNS.filter((c) => c.required).map((c) => c.header);

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const isBlank = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

function isValidIsoDate(v) {
  if (!ISO_DATE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/**
 * Checks one row keyed by buffer field name.
 * Returns a clean payload (only known fields, right types) and a list of problems.
 */
export function validateUploadRow(row) {
  const payload = {};
  const problems = [];
  if (!row || typeof row !== 'object' || Array.isArray(row)) {
    return { payload, problems: ['Row is not an object'] };
  }

  for (const col of UPLOAD_COLUMNS) {
    const raw = row[col.field];
    if (isBlank(raw)) {
      if (col.required) problems.push(`${col.header} is required`);
      continue;
    }

    if (col.type === 'number' || col.type === 'integer') {
      const n = typeof raw === 'number' ? raw : Number(String(raw).trim().replace(/,/g, ''));
      if (!Number.isFinite(n)) {
        problems.push(`${col.header} must be a number`);
        continue;
      }
      if (col.type === 'integer' && !Number.isInteger(n)) {
        problems.push(`${col.header} must be a whole number`);
        continue;
      }
      if (col.min !== undefined && n < col.min) {
        problems.push(col.min > 0 ? `${col.header} must be more than 0` : `${col.header} cannot be negative`);
        continue;
      }
      payload[col.field] = n;
    } else if (col.type === 'date') {
      const s = String(raw).trim();
      if (!isValidIsoDate(s)) {
        problems.push(`${col.header} must be a valid date (YYYY-MM-DD)`);
        continue;
      }
      payload[col.field] = s;
    } else {
      const s = String(raw).trim();
      if (col.maxLength && s.length > col.maxLength) {
        problems.push(`${col.header} is longer than ${col.maxLength} characters`);
        continue;
      }
      payload[col.field] = s;
    }
  }
  return { payload, problems };
}
