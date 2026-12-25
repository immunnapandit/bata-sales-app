// Compares upload rows with on-hand stock (plan assortment) before they are sent to D365.
//
// Stock is shared between the rows of a file, so the check adds up what the whole file asks
// for and compares that with what the warehouse has:
//   1. item:       sum of SalesQty per warehouse + item  vs  available pairs of the item (AvailPhysical)
//   2. assortment: when the row has an assortment code and the stock rows carry assortment numbers,
//                  pairs asked per warehouse + assortment vs available pairs of that assortment.
//                  The code comes from AssortmentCode, or from ItemAltCode, whose first part has the
//                  same form as EYVAssortmentNumber: 3519182-110/6_120/8-(110*120)-14 -> 3519182-110/6_120/8
//   3. pack size:  without assortment numbers, when stock has pairs per carton (NoOfPairsVal):
//                  cartons asked per pack size vs whole cartons of that pack in stock.
// Each row gets the result of its warehouse + item (+ assortment).
//
// Pure functions: no D365 calls here, so the rules can be tested on their own.

export const STOCK = {
  OK: 'ok', // enough stock for everything the file asks for
  SHORT: 'short', // some stock, but less than the file asks for
  NONE: 'none', // no stock of the item in that warehouse
  UNKNOWN: 'unknown', // row has no warehouse or item, so it could not be checked
};

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/** Warehouse a row ships from: Warehouse when filled, else Ship from (the D365 import file has only Ship from). */
export function rowWarehouse(row) {
  return String(row.Warehouse || row.ShipFrom || '').trim();
}

const keyOf = (warehouse, itemId) => `${warehouse.toUpperCase()}|${String(itemId).trim().toUpperCase()}`;

/** Distinct warehouses and, per warehouse, the items to read stock for. */
export function stockQueries(rows) {
  const byWarehouse = new Map();
  for (const row of rows) {
    const wh = rowWarehouse(row);
    const item = String(row.ItemId ?? '').trim();
    if (!wh || !item) continue;
    if (!byWarehouse.has(wh)) byWarehouse.set(wh, new Set());
    byWarehouse.get(wh).add(item);
  }
  return [...byWarehouse.entries()].map(([warehouse, items]) => ({ warehouse, items: [...items] }));
}

/** Assortment code of a row: AssortmentCode, else the part of ItemAltCode before "-(range)-total". */
export function rowAssortment(row) {
  if (row.AssortmentCode) return String(row.AssortmentCode).trim();
  const alt = String(row.ItemAltCode ?? '').trim();
  if (!alt) return '';
  const m = alt.match(/^(.+?)-\([^)]*\)-\d+$/);
  return (m ? m[1] : alt).trim();
}

/**
 * @param {object[]} rows upload rows keyed by buffer field (ItemId, SalesQty, NoOfCartons, Warehouse/ShipFrom, ItemAltCode, SalesId)
 * @param {{itemId:string, warehouse:string, available:number, pairsPerCarton?:number, assortmentNumber?:string}[]} stock plan assortment rows
 * @returns {{rows: {status:string, message:string, needPairs?:number, availablePairs?:number}[], summary: Record<string, number>}}
 */
export function checkStock(rows, stock) {
  // Stock per warehouse + item: pairs, pairs per assortment, whole cartons per pack size.
  const have = new Map();
  for (const s of stock) {
    if (!s.itemId || !s.warehouse) continue;
    const k = keyOf(s.warehouse, s.itemId);
    if (!have.has(k)) have.set(k, { pairs: 0, byAssortment: new Map(), cartonsByPack: new Map() });
    const h = have.get(k);
    const pairs = num(s.available);
    h.pairs += pairs;
    const asrt = String(s.assortmentNumber ?? '').trim().toUpperCase();
    if (asrt) h.byAssortment.set(asrt, (h.byAssortment.get(asrt) ?? 0) + pairs);
    const pack = num(s.pairsPerCarton);
    if (pack > 0) h.cartonsByPack.set(pack, (h.cartonsByPack.get(pack) ?? 0) + Math.floor(pairs / pack));
  }
  const empty = { pairs: 0, byAssortment: new Map(), cartonsByPack: new Map() };

  // What the file asks for per warehouse + item, and per assortment / pack size inside it.
  const need = new Map();
  for (const row of rows) {
    const wh = rowWarehouse(row);
    const item = String(row.ItemId ?? '').trim();
    if (!wh || !item) continue;
    const k = keyOf(wh, item);
    if (!need.has(k)) need.set(k, { pairs: 0, byAssortment: new Map(), cartonsByPack: new Map(), warehouse: wh, item });
    const n = need.get(k);
    const pairs = num(row.SalesQty);
    n.pairs += pairs;
    const asrt = rowAssortment(row);
    if (asrt) {
      const a = n.byAssortment.get(asrt.toUpperCase()) ?? { code: asrt, pairs: 0 };
      a.pairs += pairs;
      n.byAssortment.set(asrt.toUpperCase(), a);
    }
    const cartons = num(row.NoOfCartons);
    if (cartons > 0 && pairs > 0 && Number.isInteger(pairs / cartons)) {
      const pack = pairs / cartons;
      n.cartonsByPack.set(pack, (n.cartonsByPack.get(pack) ?? 0) + cartons);
    }
  }

  // Verdict per warehouse + item, and per assortment when that can be checked.
  const itemVerdict = new Map();
  const asrtVerdict = new Map(); // `${itemKey}|${ASSORTMENT}` -> verdict
  for (const [k, n] of need) {
    const h = have.get(k) ?? empty;
    const base = { needPairs: n.pairs, availablePairs: h.pairs };
    if (h.pairs <= 0) {
      itemVerdict.set(k, { ...base, status: STOCK.NONE, message: `No stock of item ${n.item} in ${n.warehouse}` });
      continue;
    }
    if (n.pairs > h.pairs) {
      itemVerdict.set(k, { ...base, status: STOCK.SHORT, message: `The file asks for ${fmt(n.pairs)} pairs of item ${n.item} from ${n.warehouse}; ${fmt(h.pairs)} available` });
      continue;
    }
    itemVerdict.set(k, { ...base, status: STOCK.OK, message: '' });

    if (h.byAssortment.size) {
      // Stock knows assortments: check each assortment the file asks for.
      for (const [A, a] of n.byAssortment) {
        const avail = h.byAssortment.get(A) ?? 0;
        const b = { needPairs: a.pairs, availablePairs: avail };
        if (avail <= 0) {
          asrtVerdict.set(`${k}|${A}`, { ...b, status: STOCK.NONE, message: `No stock of assortment ${a.code} in ${n.warehouse} (item ${n.item} has ${fmt(h.pairs)} pairs in other assortments)` });
        } else if (a.pairs > avail) {
          asrtVerdict.set(`${k}|${A}`, { ...b, status: STOCK.SHORT, message: `The file asks for ${fmt(a.pairs)} pairs of assortment ${a.code} from ${n.warehouse}; ${fmt(avail)} available` });
        } else asrtVerdict.set(`${k}|${A}`, { ...b, status: STOCK.OK, message: '' });
      }
    } else if (h.cartonsByPack.size) {
      // No assortments in stock, but pack sizes: check cartons of the same pack.
      for (const [pack, cartons] of n.cartonsByPack) {
        const inStock = h.cartonsByPack.get(pack) ?? 0;
        if (cartons > inStock) {
          itemVerdict.set(k, { ...base, status: STOCK.SHORT, message: `The file asks for ${cartons} cartons of ${fmt(pack)} pairs of item ${n.item} from ${n.warehouse}; ${inStock} such cartons available` });
          break;
        }
      }
    }
  }

  const out = rows.map((row) => {
    const wh = rowWarehouse(row);
    const item = String(row.ItemId ?? '').trim();
    if (!wh || !item) return { status: STOCK.UNKNOWN, message: 'No warehouse (Ship from) or item on this row' };
    const k = keyOf(wh, item);
    const iv = itemVerdict.get(k);
    if (iv.status !== STOCK.OK) return iv;
    return asrtVerdict.get(`${k}|${rowAssortment(row).toUpperCase()}`) ?? iv;
  });
  const summary = { ok: 0, short: 0, none: 0, unknown: 0 };
  out.forEach((r) => (summary[r.status] += 1));
  return { rows: out, summary };
}

/** Sales orders (SalesId) that have at least one row without enough stock. */
export function ordersWithoutStock(rows, results) {
  const ids = new Set();
  results.forEach((r, i) => {
    if ((r.status === STOCK.SHORT || r.status === STOCK.NONE) && rows[i]?.SalesId) ids.add(rows[i].SalesId);
  });
  return ids;
}
