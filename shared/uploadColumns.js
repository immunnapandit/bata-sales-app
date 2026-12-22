// Excel upload definition for the Sales line group buffer.
// Used by the browser (to check the file before sending) and by the server
// (which checks every row again – the browser is never trusted).
//
// `field` = field on EYVSalesLineGroupBufferEntity (OData: SalesLineGroupBuffers),
// confirmed from the entity's Fields node on the Bata dev VM.

export const MAX_UPLOAD_ROWS = 2000;

// Size columns of the buffer entity (Size_10 … Size_170, plus the special sizes).
export const SIZE_CODES = ['10', '20', '30', '40', '50', '60', '70', '80', '90', '100', '105', '110', '120', '130', '140', '150', '160', '170', '800', '850', '900', '950', '999'];

const sizeColumns = SIZE_CODES.map((code) => ({ header: `Size ${code}`, field: `Size_${code}`, type: 'number', min: 0 }));

export const UPLOAD_COLUMNS = [
  { header: 'Sales order', field: 'SalesId', required: true, maxLength: 20 },
  { header: 'Customer account', field: 'CustAccount', required: true, maxLength: 20 },
  { header: 'Item number', field: 'ItemId', required: true, maxLength: 20 },
  { header: 'Quantity', field: 'SalesQty', required: true, type: 'number', min: 0.0001 },
  { header: 'Assortment type', field: 'AssortmentType', maxLength: 40 },
  { header: 'Channel', field: 'Channel', required: true, maxLength: 10 }, // D365 validateWrite: "Channel must not be blank"
  // Not required: the D365 import file (one sheet per site) has no Site/Warehouse columns;
  // D365 takes them from Ship from.
  { header: 'Site', field: 'Site', maxLength: 10 },
  { header: 'Warehouse', field: 'Warehouse', maxLength: 10 },
  { header: 'Location', field: 'Location', maxLength: 20 },
  { header: 'Delivery date', field: 'DeliveryDate', type: 'date' },
  { header: 'No of cartons', field: 'NoOfCartons', type: 'integer', min: 0 },
  { header: 'Pool', field: 'SalesPoolId', maxLength: 10 },
  { header: 'Location ID', field: 'LocationId', maxLength: 20 },
  { header: 'Transporter id', field: 'TransporterId', maxLength: 20 },
  { header: 'Ticket number', field: 'TicketNum', maxLength: 40 },
  { header: 'Customer ref', field: 'CustomerRef', maxLength: 60 },
  { header: 'Customer order date', field: 'CustomerOrderDate', type: 'date' },
  { header: 'Price group', field: 'PriceGroupId', maxLength: 20 },
  { header: 'Sales price', field: 'SalesPrice', type: 'number', min: 0 },
  { header: 'Ship from', field: 'ShipFrom', maxLength: 20 },
  { header: 'Style', field: 'Style', maxLength: 20 },
  // Sizes and quantities in one code, e.g. 3519182-110/6_120/8_130/8_010/8-(110*010)-30. D365 splits it.
  { header: 'Item alt code', field: 'ItemAltCode', maxLength: 200 },
  { header: 'Special price', field: 'SpecialPrice', type: 'noyes' },
  { header: 'Exclude for mutation', field: 'ExcludeForMutation', type: 'noyes' },
  { header: 'Freight billing', field: 'FreightBilling', type: 'noyes' },
  ...sizeColumns,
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
    } else if (col.type === 'noyes') {
      const v = String(raw).trim().toLowerCase();
      if (['yes', 'y', 'true', '1'].includes(v) || raw === true) payload[col.field] = 'Yes';
      else if (['no', 'n', 'false', '0'].includes(v) || raw === false) payload[col.field] = 'No';
      else problems.push(`${col.header} must be Yes or No`);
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
