// D365 OData record -> app model. The only place that knows D365 field names.
// TODO(verify on dev VM): every field on the custom EYV entities, and the
// extension fields (line group, channel, credit hold) on the standard entities.

const SO_STATUS = { Backorder: 'Open order', Delivered: 'Delivered', Invoiced: 'Invoiced', Canceled: 'Cancelled', None: 'Open order' };
const yes = (v) => v === true || v === 'Yes';
const day = (v) => (v && !String(v).startsWith('1900-01-01') ? String(v).slice(0, 10) : '');
const num = (v) => (v === null || v === undefined || v === '' ? 0 : Number(v));

export function mapBuffer(r, userField) {
  return {
    recId: String(r.RecId ?? r.SalesGroupReference ?? ''),
    salesGroupRef: r.SalesGroupReference ?? '',
    salesOrderRef: r.SalesOrder ?? '',
    custAccount: r.CustAccount ?? '',
    itemId: r.ItemId ?? '',
    qty: num(r.Qty),
    assortmentType: r.AssortmentType ?? '',
    channel: r.Channel ?? '',
    site: r.InventSiteId ?? '',
    warehouse: r.InventLocationId ?? '',
    location: r.WMSLocationId ?? '',
    deliveryDate: day(r.DeliveryDate),
    noOfCartons: num(r.NoOfCartons),
    ticketNumber: r.TicketNumber ?? '',
    status: r.Status ?? '',
    errorMessage: r.ErrorMessage ?? '',
    origSalesId: r.OrigSalesId ?? '',
    freightBilling: yes(r.FreightBilling),
    isMutatedLine: yes(r.IsMutatedLine),
    assortmentCode: r.AssortmentCode ?? '',
    style: r.Style ?? '',
    createdDateTime: r.CreatedDateTime ?? '',
    modifiedDateTime: r.ModifiedDateTime ?? '',
    submittedBy: r[userField] ?? '',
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
    totalAmount: r.TotalAmount ?? null,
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

export function mapLineGroup(r, sizes = []) {
  return {
    lineGroup: r.LineGroup ?? '',
    itemId: r.ItemId ?? '',
    productName: r.ProductName ?? '',
    status: r.LineGroupStatus ?? '',
    totalQty: num(r.TotalQty),
    lineQty: num(r.LineQuantity),
    remainingQty: num(r.RemainingQty),
    cancelQty: num(r.CancelQty),
    assortmentType: r.AssortmentType ?? '',
    assortmentId: r.AssortmentId ?? '',
    assortmentCode: r.AssortmentCode ?? '',
    site: r.InventSiteId ?? '',
    warehouse: r.InventLocationId ?? '',
    location: r.WMSLocationId ?? '',
    deliveryDate: day(r.DeliveryDate),
    noOfCartons: num(r.NoOfCartons),
    cartonsPicked: num(r.CartonsPicked),
    packSize: num(r.PackSize),
    packingAssortmentTotal: num(r.PackingAssortmentTotal),
    mrpCode: r.MRPCode ?? '',
    divisionCode: r.DivisionCode ?? '',
    customer: r.CustAccount ?? '',
    sizes: sizes
      .filter((s) => s.LineGroup === r.LineGroup)
      .map((s) => ({ size: s.SizeId, packing: num(s.PackingAssortment), qty: num(s.Quantity) }))
      .sort((a, b) => String(a.size).localeCompare(String(b.size))),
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

export function mapPlanAssortment(r) {
  return {
    itemId: r.ItemId ?? '',
    available: num(r.AvailPhysical),
    planNumber: r.PlanNumber ?? '',
    assortmentNumber: r.AssortmentNumber ?? '',
    bataBatchNumber: r.BataBatchNumber ?? '',
    assortmentId: r.AssortmentId ?? '',
    totalSizeWiseQty: r.TotalSizeWiseQuantity ?? '',
    warehouse: r.InventLocationId ?? '',
    site: r.InventSiteId ?? '',
    location: r.WMSLocationId ?? '',
    batchNumber: r.InventBatchId ?? '',
    availableCartons: num(r.AvailableCartons),
  };
}
