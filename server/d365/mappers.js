import { SIZE_CODES } from '../../shared/uploadColumns.js';
import { IMPORT_STATUS_LABELS } from '../../shared/statuses.js';

// D365 OData record -> app model. The only place that knows D365 field names.
// TODO(verify on dev VM): every field on the custom EYV entities, and the
// extension fields (line group, channel, credit hold) on the standard entities.

const SO_STATUS = { Backorder: 'Open order', Delivered: 'Delivered', Invoiced: 'Invoiced', Canceled: 'Cancelled', None: 'Open order' };
const yes = (v) => v === true || v === 'Yes';
const day = (v) => (v && !String(v).startsWith('1900-01-01') ? String(v).slice(0, 10) : '');
const num = (v) => (v === null || v === undefined || v === '' ? 0 : Number(v));

// ImportStatus (EYVImportStatus enum) -> label. Unknown values are shown as they come.
export function normalizeBufferStatus(v) {
  if (v === undefined || v === null || v === '') return IMPORT_STATUS_LABELS.NotProcessed;
  return IMPORT_STATUS_LABELS[v] ?? String(v);
}

// Field names: EYVSalesLineGroupBufferEntity (OData: SalesLineGroupBuffers), confirmed on the dev VM.
// `fields` holds the names of fields that still have to be added to the entity (see config.d365.bufferFields).
export function mapBuffer(r, userField, fields = {}) {
  const f = { origSalesId: 'OrigSalesId', createdDateTime: 'CreatedDateTime', modifiedDateTime: 'ModifiedDateTime', ...fields };
  const sizes = Object.keys(r)
    .filter((k) => /^Size_\d+$/.test(k) && Number(r[k]))
    .map((k) => ({ size: k.slice(5), qty: num(r[k]) }))
    .sort((a, b) => Number(a.size) - Number(b.size)); // D365 sends the size fields in no useful order
  return {
    recId: String(r.SalesLineGroupId ?? ''),
    salesGroupRef: r.SalesLineGroupId ?? '',
    salesOrderRef: r.SalesId ?? '',
    custAccount: r.CustAccount ?? '',
    itemId: r.ItemId ?? '',
    qty: num(r.SalesQty),
    assortmentType: r.AssortmentType ?? '',
    channel: r.Channel ?? '',
    site: r.Site ?? '',
    warehouse: r.Warehouse ?? '',
    location: r.Location ?? '',
    deliveryDate: day(r.DeliveryDate),
    noOfCartons: num(r.NoOfCartons),
    ticketNumber: r.TicketNum ?? '',
    status: normalizeBufferStatus(r.ImportStatus),
    statusRaw: r.ImportStatus ?? '',
    errorMessage: r.ErrorMsg ?? '',
    origSalesId: f.origSalesId ? r[f.origSalesId] ?? '' : '',
    freightBilling: yes(r.FreightBilling),
    isMutatedLine: yes(r.IsMutatedLine),
    excludeForMutation: yes(r.ExcludeForMutation),
    assortmentCode: r.AssortmentCode ?? '',
    style: r.Style ?? '',
    pool: r.SalesPoolId ?? '',
    customerRef: r.CustomerRef ?? '',
    transporterId: r.TransporterId ?? '',
    sizes,
    createdDateTime: r[f.createdDateTime] ?? '',
    modifiedDateTime: r[f.modifiedDateTime] ?? '',
    submittedBy: userField ? r[userField] ?? '' : '',
  };
}

export function mapHeader(r) {
  return {
    salesId: r.SalesOrderNumber,
    customerAccount: r.OrderingCustomerAccountNumber ?? '',
    customerName: r.SalesOrderName ?? '',
    channel: r.EYVChannel ?? '',
    orderType: 'Sales order',
    invoiceAccount: r.InvoiceCustomerAccountNumber ?? '',
    createdDateTime: r.OrderCreationDateTime ?? r.CreatedDateTime ?? '',
    status: SO_STATUS[r.SalesOrderStatus] ?? r.SalesOrderStatus ?? '',
    workflowStatus: r.WorkflowStatus ?? r.EYVWorkflowStatus ?? '',
    documentStatus: r.SalesOrderProcessingStatus ?? '',
    releaseStatus: r.ReleaseStatus ?? '',
    domStatus: r.DOMStatus ?? '',
    requestedReceiptDate: day(r.RequestedReceiptDate),
    site: r.DefaultShippingSiteId ?? '',
    warehouse: r.DefaultShippingWarehouseId ?? '',
    location: r.DefaultShippingLocationId ?? '',
    deliveryName: r.DeliveryAddressName ?? '',
    deliveryAddress: [r.DeliveryAddressStreet, r.DeliveryAddressCity, r.DeliveryAddressZipCode].filter(Boolean).join(', '),
    creditHoldId: r.CreditHoldId ?? '',
    inCreditManagement: yes(r.InCreditManagement),
    excludeFromCreditMgmt: yes(r.ExcludeFromCreditManagement),
    freightBilling: yes(r.FreightBilling),
    shippingFrom: r.DefaultShippingWarehouseId ?? '',
    totalDiscountPct: num(r.TotalDiscountPercentage),
    totalAmount: r.OrderTotalAmount ?? r.TotalAmount ?? null,
  };
}

export function mapLine(r) {
  return {
    lineNum: num(r.LineNumber),
    variantNumber: r.ProductVariantNumber ?? '',
    itemId: r.ItemNumber ?? '',
    productName: r.LineDescription ?? '',
    assortmentType: r.AssortmentType ?? '',
    salesCategory: r.SalesProductCategoryName ?? '',
    lineStatus: SO_STATUS[r.SalesOrderLineStatus] ?? r.SalesOrderLineStatus ?? '',
    qty: num(r.OrderedSalesQuantity),
    unit: r.SalesUnitSymbol ?? '',
    deliveryType: r.DeliveryType ?? 'Stock',
    unitPrice: num(r.SalesPrice),
    discount: num(r.LineDiscountAmount),
    netAmount: num(r.LineAmount),
    lineGroup: r.LineGroup ?? '',
    lineType: r.LineType ?? 'Regular',
    size: r.ProductSizeId ?? '',
  };
}

// Line group header: EYVSalesLineGrpTable (one row per line group on a sales line).
// Size matrix: EYVSalesLineGrpDetail, wide rows with one column per size (Size_10 ... Size_999)
// and a RowType that says what the row holds. Each line group has two rows (seen on Dev 20):
//   "Quantity" (enum Qty)            = ordered pairs per size, e.g. 060/30 070/50 ... = 180
//   "Packing assortment" (enum Pack…) = pairs per size in one carton, e.g. 060/6 070/10 ... = 36
// so Quantity = Packing assortment x NoOfCartons. OData may send the enum name or its label.
// Both link to the order by SourceRefId (= SalesId) and to the sales line by SourceRecId.
const rowType = (d) => String(d.RowType ?? '').toLowerCase().replace(/[^a-z]/g, '');
const isQtyRow = (d) => ['qty', 'quantity'].includes(rowType(d));
const isPackingRow = (d) => rowType(d).startsWith('pack');
const sameGroup = (r) => (d) =>
  d.LineGroup === r.LineGroup && (d.SourceRecId == null || r.SourceRecId == null || String(d.SourceRecId) === String(r.SourceRecId));
const sizeLabel = (code) => code.padStart(3, '0');
// D365 sends the first enum value as "None" when nothing is set; show it as empty.
const enumText = (v) => (v && v !== 'None' ? v : '');

export function mapLineGroup(r, details = []) {
  const rows = details.filter(sameGroup(r));
  const qtyRow = rows.find(isQtyRow);
  const packingRow = rows.find(isPackingRow) ?? rows.find((d) => !isQtyRow(d));
  const sizes = SIZE_CODES.map((code) => ({
    size: sizeLabel(code),
    packing: num(packingRow?.[`Size_${code}`]),
    qty: num(qtyRow?.[`Size_${code}`]),
  }))
    .filter((s) => s.qty || s.packing)
    .sort((a, b) => Number(a.size) - Number(b.size));
  return {
    lineGroup: r.LineGroup ?? '',
    oldLineGroup: r.OldLineGroup ?? '',
    itemId: r.ItemId ?? '',
    itemAltCode: r.ItemAltCode ?? '',
    productName: r.ProductName ?? r.ItemAltCode ?? '',
    status: enumText(r.LineGroupStatus),
    totalQty: num(r.LineGroupQty),
    lineQty: num(r.LineQty),
    remainingQty: num(r.RemainingQty),
    cancelQty: num(r.CancelQty),
    assortmentType: enumText(r.AsortmentType),
    assortmentId: r.AsortmentId ?? '',
    assortmentCode: r.AsortmentId ?? '',
    site: r.Concept ?? '',
    warehouse: r.WareHouse ?? '',
    location: r.Location ?? '',
    deliveryDate: day(r.DeliveryDate),
    noOfCartons: num(r.NoOfCartons),
    cartonsPicked: num(r.CartonsPicked),
    packSize: num(r.PackSize),
    packingAssortmentTotal: num(r.PackingAsortmentSum),
    mrpCode: r.MrpCode ?? '',
    divisionCode: r.DivisionCode ?? '',
    customer: r.CustAccount ?? '',
    salesPrice: num(r.SalesPrice),
    sourceRecId: r.SourceRecId ?? null,
    sizes,
  };
}

export function mapDiscountLine(r) {
  return {
    lineNum: num(r.LineNum),
    itemId: r.ItemId ?? '',
    productName: r.ProductName ?? '',
    qty: num(r.Qty),
    unitPrice: num(r.UnitPrice),
    discount: num(r.Discount),
    trade: num(r.TradeDiscount),
    scheme: num(r.SchemeDiscount),
    ncb: num(r.NoClaimBonusDiscount),
    cash: num(r.CashDiscount),
    freight: num(r.FreightDiscount),
    totalDiscount: num(r.TotalDiscount),
    netAmount: num(r.NetAmount),
    style: r.Style ?? '',
    size: r.SizeId ?? '',
    site: r.InventSiteId ?? '',
    warehouse: r.InventLocationId ?? '',
    location: r.WMSLocationId ?? '',
  };
}

export function summarizeDiscounts(lines) {
  const sum = (k) => +lines.reduce((a, r) => a + (Number(r[k]) || 0), 0).toFixed(2);
  return { trade: sum('trade'), scheme: sum('scheme'), ncb: sum('ncb'), cash: sum('cash'), freight: sum('freight'), total: sum('totalDiscount') };
}

// EYVPlanAssortmentViewEntity fields, in the order of the D365 form (InventOnhandItem).
export function mapPlanAssortment(r) {
  return {
    itemId: r.ItemId ?? '',
    available: num(r.AvailPhysical),
    planNumber: r.EYVPlanNumber ?? '',
    assortmentNumber: r.EYVAssortmentNumber ?? '',
    bataBatchNumber: r.EYVBataBatchNumber ?? '',
    assortmentId: r.EYVAssortmentId ?? '',
    totalSizeWiseQty: r.SizeAvailQty ?? '',
    warehouse: r.InventDim_InventLocationId ?? '',
    site: r.InventDim_InventSiteId ?? '',
    location: r.InventDim_wMSLocationId ?? '',
    batchNumber: r.InventBatch_inventBatchId || r.inventBatchId || '',
    pairsPerCarton: num(r.NoOfPairsVal),
    // Cartons = available pairs / pairs per carton; worked out here when the computed field is not read.
    availableCartons: r.AvailPhysicalPerPair != null ? num(r.AvailPhysicalPerPair) : num(r.NoOfPairsVal) ? num(r.AvailPhysical) / num(r.NoOfPairsVal) : null,
  };
}
