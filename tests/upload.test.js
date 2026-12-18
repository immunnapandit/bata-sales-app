import { describe, it, expect } from 'vitest';
import { validateUploadRow } from '../shared/uploadColumns.js';
import { mapSheetRows, toIsoDate } from '../src/lib/excel.js';

const good = { SalesId: 'SO26-1', CustAccount: 'C1', ItemId: 'I1', SalesQty: 16, Site: 'JAM', Warehouse: 'JAM-GT', Channel: 'GT' };

describe('validateUploadRow', () => {
  it('accepts a complete row and keeps only known fields', () => {
    const { payload, problems } = validateUploadRow({ ...good, Hacker: 'x', DeliveryDate: '2026-12-15' });
    expect(problems).toEqual([]);
    expect(payload).toEqual({ ...good, DeliveryDate: '2026-12-15' });
  });

  it('reports every missing required field', () => {
    const { problems } = validateUploadRow({});
    expect(problems).toContain('Sales order is required');
    expect(problems).toContain('Warehouse is required');
  });

  it('rejects bad numbers, negative cartons and non-integers', () => {
    expect(validateUploadRow({ ...good, SalesQty: 'abc' }).problems).toContain('Quantity must be a number');
    expect(validateUploadRow({ ...good, SalesQty: 0 }).problems).toContain('Quantity must be more than 0');
    expect(validateUploadRow({ ...good, NoOfCartons: -1 }).problems).toContain('No of cartons cannot be negative');
    expect(validateUploadRow({ ...good, NoOfCartons: 1.5 }).problems).toContain('No of cartons must be a whole number');
  });

  it('accepts numbers written with thousands separators', () => {
    expect(validateUploadRow({ ...good, SalesQty: '1,200' }).payload.SalesQty).toBe(1200);
  });

  it('rejects impossible dates and over-long text', () => {
    expect(validateUploadRow({ ...good, DeliveryDate: '2026-02-30' }).problems[0]).toMatch(/valid date/);
    expect(validateUploadRow({ ...good, SalesId: 'x'.repeat(21) }).problems[0]).toMatch(/longer than 20/);
  });

  it('handles junk input', () => {
    expect(validateUploadRow(null).problems).toEqual(['Row is not an object']);
    expect(validateUploadRow([1]).problems).toEqual(['Row is not an object']);
  });
});

describe('Excel mapping', () => {
  it('converts day-first dates and Date objects', () => {
    expect(toIsoDate('15/12/2026')).toBe('2026-12-15');
    expect(toIsoDate('5-1-2027')).toBe('2027-01-05');
    expect(toIsoDate(new Date(2026, 11, 15))).toBe('2026-12-15');
    expect(toIsoDate('')).toBe('');
  });

  it('matches headers loosely and reports missing and unknown columns', () => {
    const res = mapSheetRows([{ 'SALES ORDER': 'SO1', 'customer account': 'C1', 'Item Number': 'I1', quantity: 4, Site: 'JAM', Remarks: 'x' }]);
    expect(res.missingColumns).toEqual(['Channel', 'Warehouse']);
    expect(res.unknownHeaders).toEqual(['Remarks']);
    expect(res.rows[0].rowNo).toBe(2);
    expect(res.rows[0].payload.SalesQty).toBe(4);
  });
});
