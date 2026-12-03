// Mock data shaped like the Bata SIT screens (Sales line group buffer, Sales order,
// Line group details, Sales Order Discount Details, EYV Plan Assortment View).
// Customer names and numbers are invented.
//
// createMockDb() returns a fresh, independent data set (server and browser each get their own).

export function createMockDb({ today = startOfTodayUtc() } = {}) {
  let seed = 42;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const pad = (n, w) => String(n).padStart(w, '0');

  const SITES = [
    { site: 'JAM', warehouse: 'JAM-GT', location: '06069-GT-1' },
    { site: 'BHI', warehouse: 'BHI-GT', location: '06037-GT-1' },
    { site: 'HOS', warehouse: 'HOS-GT', location: '06078-GT-1' },
    { site: 'KOL', warehouse: 'KOL-GT', location: '06025-GT-1' },
    { site: 'GUW', warehouse: 'GUW-GT', location: '06026-GT-1' },
  ];
  const CUSTOMERS = [
    { account: 'C00126224', name: 'M/S Seven Stars Footwear LLP', city: 'Lucknow' },
    { account: 'C00125794', name: 'Sharma Shoe House', city: 'Kanpur' },
    { account: 'C00125936', name: 'New Era Traders', city: 'Bhiwandi' },
    { account: 'C00128239', name: 'HP Distributors Jamalpur', city: 'Gurgaon' },
    { account: 'C00125801', name: 'Eastern Retail Co.', city: 'Hosur' },
  ];
  const PRODUCTS = [
    { item: '8306410', name: 'REMO 10-M2 C', category: '0101BASIC - SYNTHETIC', price: 844.35, type: 'Wholesale Assortment' },
    { item: '8546139', name: 'STREET SLIP ON', category: '0550HP TAILORED', price: 3049.39, type: 'Solid' },
    { item: '8313410', name: 'CITY WALKER LACE', category: '0101BASIC - SYNTHETIC', price: 699.0, type: 'Wholesale Assortment' },
    { item: '8724188', name: 'POWER RUNNER X', category: '0820SPORTS', price: 1899.0, type: 'Wholesale Assortment' },
    { item: '5529760', name: 'COMFIT SANDAL', category: '0310SANDAL', price: 549.0, type: 'Solid' },
  ];
  const SIZES = ['050', '060', '070', '080', '090', '100', '110', '120', '130', '140'];
  const USERS = ['demo.sales@bata.com', 'other.user@bata.com'];

  function isoDaysAgo(days, hour = 11) {
    const d = new Date(today);
    d.setUTCDate(d.getUTCDate() - days);
    d.setUTCHours(hour, Math.floor(rand() * 60), Math.floor(rand() * 60));
    return d.toISOString();
  }

  // ---------- Sales orders ----------
  const salesOrders = [];
  const linesBySo = {};
  const lineGroupsBySo = {};
  const discountBySo = {};

  function buildOrder(i, customer, siteInfo, statusOverride) {
    const salesId = `SO${siteInfo.site}26${pad(6770 + i, 8)}`;
    const status = statusOverride || pick(['Open order', 'Open order', 'Open order', 'Delivered', 'Invoiced']);
    const workflowStatus = status === 'Open order' ? pick(['Draft', 'Approved']) : 'Approved';
    const creditHold = rand() < 0.25 && status === 'Open order';
    const order = {
      salesId,
      customerAccount: customer.account,
      customerName: customer.name,
      channel: pick(['W', 'W', 'B', 'WS']),
      orderType: 'Sales order',
      invoiceAccount: customer.account,
      createdDateTime: isoDaysAgo(Math.floor(rand() * 12)),
      status,
      workflowStatus,
      documentStatus: status === 'Invoiced' ? 'Invoice' : status === 'Delivered' ? 'Packing slip' : pick(['None', 'Picking list']),
      releaseStatus: status === 'Open order' ? 'Open' : 'Released',
      domStatus: 'Not processed',
      requestedReceiptDate: isoDaysAgo(-5).slice(0, 10),
      site: siteInfo.site,
      warehouse: siteInfo.warehouse,
      location: siteInfo.location,
      deliveryName: customer.name,
      deliveryAddress: `Plot ${10 + i}, Main Market Road, ${customer.city}`,
      creditHoldId: creditHold ? `CH-${pad(1200 + i, 6)}` : '',
      inCreditManagement: creditHold,
      excludeFromCreditMgmt: false,
      freightBilling: rand() < 0.3,
      shippingFrom: siteInfo.warehouse,
      totalDiscountPct: 0,
    };

    const product = pick(PRODUCTS);
    const groupCount = 1 + Math.floor(rand() * 2);
    const lines = [];
    const groups = [];
    let lineNum = 1;
    for (let g = 1; g <= groupCount; g++) {
      const groupId = `${product.item}-${g}`;
      const sizeQty = SIZES.map((size, idx) => ({
        size,
        packing: idx >= 1 && idx <= 5 ? [2, 4, 4, 4, 2][idx - 1] : 0,
      }));
      sizeQty.forEach((s) => (s.qty = s.packing));
      const groupLines = sizeQty.filter((s) => s.qty > 0);
      const groupStatus = status === 'Open order' ? pick(['Approved', 'Approved', 'Pending']) : 'Approved';
      for (const s of groupLines) {
        const gross = s.qty * product.price;
        const discount = +(gross * 0.09).toFixed(2);
        lines.push({
          lineNum: lineNum++,
          variantNumber: `V01-${pad(166018 + lineNum + i * 10, 6)}`,
          itemId: product.item,
          productName: product.name,
          assortmentType: product.type,
          salesCategory: product.category,
          lineStatus: status === 'Invoiced' ? 'Invoiced' : status === 'Delivered' ? 'Delivered' : 'Open order',
          qty: s.qty,
          unit: 'Prs',
          deliveryType: 'Stock',
          unitPrice: product.price,
          discount: +(product.price * 0.09).toFixed(2),
          netAmount: +(gross - discount).toFixed(2),
          lineGroup: groupId,
          lineType: 'Regular',
          size: s.size,
        });
      }
      const total = groupLines.reduce((a, s) => a + s.qty, 0);
      groups.push({
        lineGroup: groupId,
        itemId: product.item,
        productName: product.name,
        status: groupStatus,
        totalQty: total,
        lineQty: total,
        remainingQty: status === 'Open order' ? 0 : 0,
        cancelQty: 0,
        assortmentType: product.type,
        assortmentId: `A-${pad(4276 + i * 3 + g, 9)}`,
        assortmentCode: `${product.item}-060/2_070/4_080/4_090/4_100/2`,
        site: siteInfo.site,
        warehouse: siteInfo.warehouse,
        location: siteInfo.location,
        deliveryDate: order.requestedReceiptDate,
        noOfCartons: 1,
        cartonsPicked: status === 'Open order' ? 0 : 1,
        packSize: 0,
        packingAssortmentTotal: total,
        mrpCode: '00',
        divisionCode: '',
        customer: customer.account,
        sizes: sizeQty,
      });
    }

    // one cancelled line on some orders, like the SIT example
    if (status === 'Open order' && rand() < 0.4) {
      lines.unshift({
        ...lines[0],
        lineNum: 0,
        variantNumber: `V01-${pad(166017 + i * 10, 6)}`,
        lineStatus: 'Cancelled',
        qty: 16,
        netAmount: 0,
        lineGroup: '',
      });
      lines.forEach((l, idx) => (l.lineNum = idx + 1));
    }

    const activeLines = lines.filter((l) => l.lineStatus !== 'Cancelled');
    const dl = activeLines.map((l) => {
      const trade = +(l.discount * l.qty).toFixed(2);
      const cash = +(l.qty * 0.01).toFixed(2);
      const freight = +(l.qty * 0.01).toFixed(2);
      return {
        lineNum: l.lineNum,
        itemId: l.itemId,
        productName: l.productName,
        qty: l.qty,
        unitPrice: l.unitPrice,
        discount: l.discount,
        trade,
        scheme: 0,
        ncb: 0,
        cash,
        freight,
        totalDiscount: +(trade + cash + freight).toFixed(2),
        netAmount: l.netAmount,
        style: '00',
        size: l.size,
        site: siteInfo.site,
        warehouse: siteInfo.warehouse,
        location: siteInfo.location,
      };
    });
    const sum = (k) => +dl.reduce((a, r) => a + r[k], 0).toFixed(2);
    discountBySo[salesId] = {
      summary: {
        trade: sum('trade'),
        scheme: sum('scheme'),
        ncb: sum('ncb'),
        cash: sum('cash'),
        freight: sum('freight'),
        total: sum('totalDiscount'),
      },
      lines: dl,
    };

    order.totalAmount = +lines.reduce((a, l) => a + l.netAmount, 0).toFixed(2);
    linesBySo[salesId] = lines;
    lineGroupsBySo[salesId] = groups;
    salesOrders.push(order);
    return order;
  }

  // ---------- Buffer rows ----------
  const bufferRows = [];
  let bufferSeq = 17;

  function bufferRow(user, customer, siteInfo, product, status, extra = {}) {
    const created = extra.createdDateTime || isoDaysAgo(Math.floor(rand() * 10));
    return {
      recId: `${5637144576 + bufferSeq}`,
      salesGroupRef: `SOLG${pad(bufferSeq++, 9)}`,
      salesOrderRef: extra.salesOrderRef || `SO26-${pad(Math.floor(rand() * 900) + 1, 3)}`,
      custAccount: customer.account,
      itemId: product.item,
      qty: [16, 24, 32, 48, 96][Math.floor(rand() * 5)],
      assortmentType: product.type,
      channel: 'W',
      site: siteInfo.site,
      warehouse: siteInfo.warehouse,
      location: siteInfo.location,
      deliveryDate: isoDaysAgo(-7).slice(0, 10),
      noOfCartons: 1 + Math.floor(rand() * 4),
      ticketNumber: `TKT6069-${created.slice(5, 7)}${created.slice(8, 10)}26-${pad(10 + Math.floor(rand() * 5), 3)}`,
      status,
      errorMessage: status === 'Error' ? pick(['Duplicate Assortment code for the line group', 'Item not released for site', 'Customer on hold']) : '',
      origSalesId: '',
      freightBilling: false,
      isMutatedLine: false,
      assortmentCode: `${product.item}-${pick(['050', '060', '070', '080', '090'])}`,
      style: '',
      createdDateTime: created,
      modifiedDateTime: created,
      submittedBy: user,
      ...extra,
    };
  }

  let orderIdx = 0;
  for (const user of USERS) {
    for (let i = 0; i < 7; i++) {
      const customer = CUSTOMERS[(orderIdx + i) % CUSTOMERS.length];
      const siteInfo = SITES[(orderIdx + i) % SITES.length];
      const so = buildOrder(orderIdx++, customer, siteInfo);
      const product = PRODUCTS.find((p) => p.item === linesBySo[so.salesId][0].itemId);
      const rows = 1 + Math.floor(rand() * 3);
      for (let r = 0; r < rows; r++) {
        const mutated = r > 0;
        bufferRows.push(
          bufferRow(user, customer, siteInfo, product, mutated ? 'Mutation Applied' : 'Processed', {
            origSalesId: so.salesId,
            isMutatedLine: !mutated && rows > 1,
            createdDateTime: so.createdDateTime,
            modifiedDateTime: so.createdDateTime,
          })
        );
      }
    }
    for (let i = 0; i < 9; i++) {
      bufferRows.push(bufferRow(user, pick(CUSTOMERS), pick(SITES), pick(PRODUCTS), 'Error'));
    }
  }

  // ---------- EYV Plan Assortment View ----------
  const planAssortment = [];
  const MONTHS = ['JAN2026', 'AUG2024', 'JAN2022', 'FEB2020', 'SEP2024', 'APR2020', 'JUN2026'];
  for (let i = 0; i < 900; i++) {
    const s = pick(SITES);
    const item = pick(['1111855', '1116205', '1116289', '1116851', '1116955', '1211197', '8546139', '8306410']);
    const month = pick(MONTHS);
    const assortmentId = `A-${pad(Math.floor(rand() * 26000), 9)}`;
    const avail = pick([1, 2, 3, 9, 12, 24, 36, 72, 108, 288]);
    const size = pick(['040', '050', '060', '070', '080']);
    planAssortment.push({
      itemId: item,
      available: avail,
      planNumber: pick(['JAN20', '455X', '2045X', '0085X', '6045X', '0165X']),
      assortmentNumber: `${item}-${size}`,
      bataBatchNumber: month,
      assortmentId,
      totalSizeWiseQty: `${item}-${size}/${Math.max(1, Math.floor(avail / 4))}`,
      warehouse: s.warehouse,
      site: s.site,
      location: s.location.replace('GT-1', pick(['GT-3', 'GT-X', 'GT-C'])),
      batchNumber: `${assortmentId}-${month}`,
      availableCartons: +(avail / 36).toFixed(2),
    });
  }

  return {
    SITES,
    USERS,
    salesOrders,
    linesBySo,
    lineGroupsBySo,
    discountBySo,
    bufferRows,
    planAssortment,
    nextBufferSeq: () => bufferSeq++,
    buildOrder: (customerAccount, site) => {
      const customer = CUSTOMERS.find((c) => c.account === customerAccount) || CUSTOMERS[0];
      const siteInfo = SITES.find((s) => s.site === site) || SITES[0];
      return buildOrder(orderIdx++, customer, siteInfo, 'Open order');
    },
  };
}

function startOfTodayUtc() {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}
