// Demo data source (DATA_SOURCE=demo): a small in-memory stand-in for the D365 OData service,
// so the app can be shown without the dev VM. The real client, repo, mappers and cache run on top
// of it, exactly as they do against D365. Refused when NODE_ENV=production (see config.js).
//
// Everything here is made-up sample data: no real customers, orders or prices.

const SIZE_KEYS = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 105, 110, 120, 130, 140, 150, 160, 170, 800, 850, 900, 950, 999];

const CUSTOMERS = [
  ['C00125776', 'SHREE GANESH FOOTWEAR'],
  ['C00125781', 'NEW BENGAL SHOE HOUSE'],
  ['C00125794', 'MAA DURGA TRADERS'],
  ['C00125802', 'SINGH FOOTWEAR AGENCY'],
  ['C00125815', 'PATNA SHOE CENTRE'],
  ['C00125829', 'RAJ DISTRIBUTORS'],
  ['C00125833', 'LAXMI FOOTWEAR MART'],
  ['C00125847', 'EASTERN SHOE COMPANY'],
];

const ITEMS = [
  ['8779190', 'CHAMPS SPORTS M', 549, [60, 70, 80, 90, 100]],
  ['8616021', 'BATA COMFIT SANDAL M', 799, [60, 70, 80, 90]],
  ['5516132', 'NORTH STAR SNEAKER', 1299, [50, 60, 70, 80, 90]],
  ['4614417', 'POWER RUNNER W', 1499, [30, 40, 50, 60]],
  ['6614520', 'BUBBLEGUMMERS KIDS', 699, [10, 20, 30, 40]],
  ['8214033', 'FORMAL OXFORD M', 1999, [70, 80, 90, 100]],
];

const SITES = [
  ['KOL', 'Kolkata', [['KOL-GT', 'Kolkata General Trade'], ['KOL-MT', 'Kolkata Modern Trade']]],
  ['PAT', 'Patna', [['PAT-GT', 'Patna General Trade']]],
];

const sizeFields = (sizes) => Object.fromEntries(SIZE_KEYS.map((s) => [`Size_${s}`, sizes[s] ?? 0]));
const sum = (sizes) => Object.values(sizes).reduce((a, b) => a + b, 0);
const iso = (ms) => new Date(ms).toISOString();

function makeData(company, now) {
  const DAY = 86_400_000;
  const headers = [];
  const lines = [];
  const assort = [];
  const plan = [];

  // 60 orders over the last ~40 days: newest are open, older ones invoiced, a few delivered/cancelled.
  for (let i = 0; i < 60; i++) {
    const salesId = `SOKOL26${String(160 + 60 - i).padStart(8, '0')}`;
    const [cust, name] = CUSTOMERS[i % CUSTOMERS.length];
    const status = i < 22 ? 'Backorder' : i < 52 ? 'Invoiced' : i < 56 ? 'Delivered' : 'Canceled';
    const created = now - i * 0.7 * DAY - (i % 5) * 3_600_000;
    const site = i % 4 === 3 ? SITES[1] : SITES[0];
    const wh = site[2][i % site[2].length][0];

    // 1–3 items per order, one line group per item, one sales line per size.
    let lineNo = 1;
    let total = 0;
    for (let k = 0; k < 1 + (i % 3); k++) {
      const [itemId, desc, price, sizeList] = ITEMS[(i + k * 2) % ITEMS.length];
      const cartons = 2 + ((i + k) % 4);
      const perCarton = Object.fromEntries(sizeList.map((s, j) => [s, j === 0 || j === sizeList.length - 1 ? 1 : 2]));
      const qty = Object.fromEntries(Object.entries(perCarton).map(([s, q]) => [s, q * cartons * 6]));
      const lineGroup = `${itemId}-${k + 1}`;
      const groupStatus = status === 'Canceled' ? 'Cancelled' : status === 'Backorder' ? 'Approved' : 'Invoiced';
      const base = {
        dataAreaId: company, SourceRefId: salesId, SourceRecId: 5637150000 + i * 10 + k, LineGroup: lineGroup, ItemId: itemId,
        LineQty: 0, WareHouse: wh, Location: '', Concept: site[0], NoOfCartons: cartons, AsortmentId: `A-0000${4000 + k}`,
        AsortmentType: 'WholesaleAsorted', LineGroupStatus: groupStatus, DeliveryDate: iso(created + 10 * DAY), PackSize: sum(perCarton) * 6,
        MrpCode: String(price), DivisionCode: 'FTW', PackingAsortmentSum: sum(perCarton) * 6,
      };
      assort.push({ ...base, RowType: 'Qty', LineGroupQty: sum(qty), ...sizeFields(qty) });
      assort.push({ ...base, RowType: 'Assortment', LineGroupQty: sum(perCarton) * 6, ...sizeFields(Object.fromEntries(Object.entries(perCarton).map(([s, q]) => [s, q * 6]))) });

      for (const [size, q] of Object.entries(qty)) {
        const disc = Math.round(price * 0.12 * 100) / 100;
        const amount = Math.round(q * (price - disc) * 100) / 100;
        total += amount;
        lines.push({
          dataAreaId: company, SalesOrderNumber: salesId, LineNumber: lineNo++, ItemNumber: itemId, LineDescription: desc,
          ProductVariantNumber: `${itemId}-${size}`, ProductSizeId: String(size).padStart(3, '0'),
          SalesOrderLineStatus: status, OrderedSalesQuantity: q, SalesUnitSymbol: 'Prs', SalesPrice: price,
          LineDiscountAmount: Math.round(q * disc * 100) / 100, LineAmount: amount,
        });
      }
    }

    headers.push({
      dataAreaId: company, SalesOrderNumber: salesId, OrderingCustomerAccountNumber: cust, SalesOrderName: name,
      InvoiceCustomerAccountNumber: cust, SalesOrderStatus: status,
      SalesOrderProcessingStatus: status === 'Invoiced' ? 'Invoiced' : status === 'Delivered' ? 'Delivered' : 'Confirmed',
      OrderCreationDateTime: iso(created), RequestedReceiptDate: iso(created + 10 * DAY),
      DefaultShippingSiteId: site[0], DefaultShippingWarehouseId: wh, OrderTotalAmount: Math.round(total * 100) / 100,
      DeliveryAddressName: name, DeliveryAddressStreet: 'MAIN ROAD', DeliveryAddressCity: site[1].toUpperCase(),
      DeliveryAddressZipCode: site[0] === 'KOL' ? '700001' : '800001', CustomerRequisitionNumber: `PO-${2400 + i}`,
      CurrencyCode: 'INR', TotalDiscountPercentage: 0,
    });
  }

  // Stock that can be planned per site / warehouse.
  let n = 0;
  for (const [siteId, , whs] of SITES) {
    for (const [wh] of whs) {
      for (const [itemId] of ITEMS) {
        for (let b = 0; b < 2; b++) {
          n++;
          plan.push({
            dataAreaId: company, ItemId: itemId, AvailPhysical: 120 + ((n * 37) % 400), PlanNumber: `PLN-${1000 + n}`,
            AssortmentNumber: `AS-${200 + (n % 9)}`, BataBatchNumber: `BB${26000 + n}`, AssortmentId: `A-0000${4000 + (n % 3)}`,
            TotalSizeWiseQuantity: String(12 + (n % 3) * 6), InventLocationId: wh, InventSiteId: siteId, WMSLocationId: `${wh}-R${1 + (n % 6)}`,
            InventBatchId: `B${26000 + n}`, AvailableCartons: 5 + (n % 20),
          });
        }
      }
    }
  }

  // A few earlier uploads, in different states.
  const buffer = [];
  const addBuffer = (id, i, status, extra = {}) => {
    const [cust] = CUSTOMERS[i % CUSTOMERS.length];
    const [itemId, , , sizeList] = ITEMS[i % ITEMS.length];
    const qty = Object.fromEntries(sizeList.map((s) => [s, 12]));
    buffer.push({
      dataAreaId: company, SalesLineGroupId: id, CustAccount: cust, ItemId: itemId, SalesQty: sum(qty), AssortmentType: 'WholesaleAsorted',
      Channel: 'GT', Site: 'KOL', Warehouse: 'KOL-GT', Location: '', DeliveryDate: iso(now + 7 * DAY), NoOfCartons: 2,
      TicketNum: `TKT-${5100 + i}`, ImportStatus: status, ErrorMsg: '', SalesId: '', OrigSalesId: '', ...sizeFields(qty), ...extra,
    });
  };
  addBuffer('SOLG000024101', 0, 'Processed', { OrigSalesId: headers[0].SalesOrderNumber });
  addBuffer('SOLG000024102', 1, 'Processed', { OrigSalesId: headers[1].SalesOrderNumber });
  addBuffer('SOLG000024103', 2, 'Processed', { OrigSalesId: headers[2].SalesOrderNumber });
  addBuffer('SOLG000024104', 3, 'Error', { ErrorMsg: 'Customer C00125802 is on hold for sales.' });
  addBuffer('SOLG000024105', 4, 'Error', { ErrorMsg: 'Not enough stock for item 6614520 size 040 in KOL-GT.' });

  return { headers, lines, assort, plan, buffer, seq: 24106 };
}

// Supports the OData shapes the repo sends: eq filters joined with "and"/"or", enum literals,
// startswith(), $select, $orderby (one field), $top, $skip, $count.
function matches(row, filter) {
  if (!filter) return true;
  const starts = [...filter.matchAll(/startswith\((\w+),\s*'((?:[^']|'')*)'\)/g)];
  if (starts.some(([, f, v]) => !String(row[f] ?? '').startsWith(v.replace(/''/g, "'")))) return false;
  const terms = [...filter.matchAll(/(\w+) eq (?:'((?:[^']|'')*)'|Microsoft\.Dynamics\.DataEntities\.\w+'(\w+)'|(\d+))/g)];
  const by = {};
  for (const [, f, s, e, d] of terms) (by[f] ??= new Set()).add(s !== undefined ? s.replace(/''/g, "'") : e ?? d);
  return Object.entries(by).every(([f, set]) => set.has(String(row[f])));
}

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

/** fetch() stand-in for createD365Client({ fetchImpl }). */
export function createDemoFetch({ company = '500', now = Date.now } = {}) {
  const data = makeData(company, now());

  const entities = {
    SalesOrderHeadersV2: () => data.headers,
    SalesOrderLines: () => data.lines,
    EYVSalesAssortments: () => data.assort,
    SalesLineGroupBuffers: () => data.buffer,
    EYVPlanAssortmentViews: () => data.plan,
    OperationalSites: () => SITES.map(([SiteId, SiteName]) => ({ dataAreaId: company, SiteId, SiteName })),
    Warehouses: () =>
      SITES.flatMap(([siteId, , whs]) => whs.map(([WarehouseId, WarehouseName]) => ({ dataAreaId: company, WarehouseId, WarehouseName, OperationalSiteId: siteId }))),
  };

  // New uploads move Importing -> Processing -> Processed over about a minute, like the D365 batch.
  function advanceUploads() {
    const t = now();
    for (const row of data.buffer) {
      if (!row._createdAt) continue;
      const age = t - row._createdAt;
      if (age > 60_000) {
        row.ImportStatus = 'Processed';
        row.OrigSalesId ||= data.headers[0].SalesOrderNumber;
      }
      else if (age > 20_000) row.ImportStatus = 'Processing';
    }
  }

  return async function demoFetch(url, init = {}) {
    url = String(url);
    if (url.startsWith('https://login.microsoftonline.com/')) return json({ access_token: 'demo', expires_in: 3600 });

    const u = new URL(url);
    const name = decodeURIComponent(u.pathname.replace(/^\/data\//, ''));
    const source = entities[name];
    if (!source) return json({ error: { message: `Resource not found for the segment '${name}'.` } }, 404);

    if ((init.method || 'GET') === 'POST') {
      const body = JSON.parse(init.body || '{}');
      const rec = { ...body, SalesLineGroupId: `SOLG0000${data.seq++}`, ImportStatus: 'Importing', ErrorMsg: '', SalesId: '', OrigSalesId: '' };
      Object.defineProperty(rec, '_createdAt', { value: now(), enumerable: false });
      data.buffer.unshift(rec);
      return json(rec, 201);
    }

    if (name === 'SalesLineGroupBuffers') advanceUploads();
    const q = Object.fromEntries(u.searchParams);
    let rows = source().filter((r) => matches(r, q.$filter));
    if (q.$orderby) {
      const [field, dir] = q.$orderby.split(',')[0].trim().split(/\s+/);
      const sign = dir === 'desc' ? -1 : 1;
      rows = [...rows].sort((a, b) => (a[field] > b[field] ? sign : a[field] < b[field] ? -sign : 0));
    }
    const total = rows.length;
    if (q.$skip) rows = rows.slice(Number(q.$skip));
    if (q.$top) rows = rows.slice(0, Number(q.$top));
    if (q.$select) {
      const fields = q.$select.split(',');
      rows = rows.map((r) => Object.fromEntries(fields.map((f) => [f, r[f]])));
    }
    return json({ value: rows, ...(q.$count === 'true' ? { '@odata.count': total } : {}) });
  };
}

export const DEMO_FO_URL = 'https://demo.d365.local';
