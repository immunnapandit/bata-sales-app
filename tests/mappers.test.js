import { describe, it, expect } from 'vitest';
import { mapLineGroup } from '../server/d365/mappers.js';

describe('mapLineGroup (EYVSalesLineGrpTable + EYVSalesLineGrpDetail)', () => {
  const header = {
    LineGroup: '8306410-1', ItemId: '8306410', LineQty: 16, LineGroupQty: 16, NoOfCartons: 1,
    WareHouse: 'JAM-GT', Location: '06069-GT-1', Concept: 'JAM', LineGroupStatus: 'Approved',
    AsortmentId: 'A1', AsortmentType: 'Wholesale Assortment', SourceRecId: 5637144576, SourceRefId: 'SOJAM1',
  };
  const details = [
    { LineGroup: '8306410-1', SourceRecId: 5637144576, RowType: 'Qty', Size_60: 2, Size_70: 4, Size_80: 4, Size_90: 4, Size_100: 2 },
    { LineGroup: '8306410-1', SourceRecId: 5637144576, RowType: 'Assortment', Size_60: 1, Size_70: 2 },
    { LineGroup: '9999999-1', SourceRecId: 1, RowType: 'Qty', Size_60: 50 },
  ];

  it('builds the size matrix from the Qty row of the same line group', () => {
    const g = mapLineGroup(header, details);
    expect(g.sizes.map((s) => s.size)).toEqual(['060', '070', '080', '090', '100']);
    expect(g.sizes.reduce((a, s) => a + s.qty, 0)).toBe(16);
    expect(g.sizes[0]).toEqual({ size: '060', packing: 1, qty: 2 });
  });

  it('reads the Dev 20 row types "Quantity" and "Packing assortment" (SOKOL2600000156, 8779190-1)', () => {
    const h = { ...header, LineGroup: '8779190-1', SourceRecId: 5637226338, NoOfCartons: 5 };
    const rows = [
      { LineGroup: '8779190-1', SourceRecId: 5637226338, RowType: 'Packing assortment', Size_60: 6, Size_70: 10, Size_80: 10, Size_90: 6, Size_100: 4 },
      { LineGroup: '8779190-1', SourceRecId: 5637226338, RowType: 'Quantity', Size_60: 30, Size_70: 50, Size_80: 50, Size_90: 30, Size_100: 20 },
    ];
    const g = mapLineGroup(h, rows);
    expect(g.sizes).toEqual([
      { size: '060', packing: 6, qty: 30 },
      { size: '070', packing: 10, qty: 50 },
      { size: '080', packing: 10, qty: 50 },
      { size: '090', packing: 6, qty: 30 },
      { size: '100', packing: 4, qty: 20 },
    ]);
    expect(g.sizes.reduce((a, x) => a + x.packing, 0) * 5).toBe(g.sizes.reduce((a, x) => a + x.qty, 0)); // 36 x 5 = 180
  });

  it('maps the header fields', () => {
    const g = mapLineGroup(header, details);
    expect(g).toMatchObject({ lineGroup: '8306410-1', warehouse: 'JAM-GT', site: 'JAM', totalQty: 16, status: 'Approved' });
  });
});

describe('line groups from EYVSalesAssortments rows', () => {
  it('groups joined rows into one line group with its size matrix', async () => {
    const { createD365Repo } = await import('../server/d365/repo.js');
    const base = { LineGroup: '8306410-1', SourceRecId: 7, SourceRefId: 'SOJAM1', ItemId: '8306410', LineGroupQty: 16, dataAreaId: '500' };
    const rows = [
      { ...base, RowType: 'Qty', Size_60: 2, Size_70: 4, Size_80: 4, Size_90: 4, Size_100: 2 },
      { ...base, RowType: 'Assortment', Size_60: 1, Size_70: 2, Size_80: 2, Size_90: 2, Size_100: 1 },
    ];
    let query;
    const client = { getAll: async (entity, q) => { query = { entity, ...q }; return rows; } };
    const repo = createD365Repo(client, { company: '500', entities: { lineGroup: 'EYVSalesAssortments' } });
    const groups = await repo.getLineGroups('SOJAM1');
    expect(query.entity).toBe('EYVSalesAssortments');
    expect(query.$filter).toContain("SourceRefId eq 'SOJAM1'");
    expect(groups).toHaveLength(1);
    expect(groups[0].sizes.map((s) => [s.size, s.packing, s.qty])).toEqual([
      ['060', 1, 2], ['070', 2, 4], ['080', 2, 4], ['090', 2, 4], ['100', 1, 2],
    ]);
  });
});

describe('enum None values', () => {
  it('shows None as empty text', () => {
    const g = mapLineGroup({ LineGroup: 'X-1', LineGroupStatus: 'None', AsortmentType: 'None' }, []);
    expect(g.status).toBe('');
    expect(g.assortmentType).toBe('');
  });
});
