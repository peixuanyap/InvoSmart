import { calcLine, calcInvoice } from './invoice-calc';

describe('invoice-calc', () => {
  it('adds tax on top for tax-exclusive prices, rounding per line', () => {
    const r = calcLine({ quantity: 3, unitPrice: 33.33, taxType: '01', taxPercent: 6 });
    expect(r.base).toBe(99.99);
    expect(r.tax).toBe(6);
    expect(r.total).toBe(105.99);
  });

  it('charges no tax on exempt or not-applicable lines', () => {
    expect(calcLine({ quantity: 1, unitPrice: 100, taxType: 'E', taxPercent: 6 }).tax).toBe(0);
    expect(calcLine({ quantity: 1, unitPrice: 100, taxType: '06', taxPercent: 6 }).tax).toBe(0);
  });

  it('works the tax out of tax-inclusive prices', () => {
    const r = calcLine({ quantity: 1, unitPrice: 106, taxType: '01', taxPercent: 6 }, 'inclusive');
    expect([r.base, r.tax, r.total]).toEqual([100, 6, 106]);
  });

  it('flags a discount larger than the line', () => {
    expect(calcLine({ quantity: 1, unitPrice: 10, discount: 20 }).problem).toMatch(/more than the line amount/);
  });

  it('totals follow the lines that remain after one is deleted', () => {
    const items = [
      { quantity: 1, unitPrice: 100, taxType: '01', taxPercent: 6 },
      { quantity: 1, unitPrice: 50, taxType: '01', taxPercent: 6 },
    ];
    expect(calcInvoice(items).payable).toBe(159);
    expect(calcInvoice(items.slice(0, 1)).payable).toBe(106);
  });

  it('applies the invoice discount, service charge and 5 sen rounding', () => {
    const t = calcInvoice([{ quantity: 1, unitPrice: 100.02, taxType: '06' }], { discount: 10, charge: 5, rounding: true });
    expect(t.excludingTax).toBe(95.02);
    expect(t.rounding).toBe(-0.02);
    expect(t.payable).toBe(95);
  });

  it('refuses an invoice discount larger than the lines', () => {
    expect(calcInvoice([{ quantity: 1, unitPrice: 10, taxType: '06' }], { discount: 50 }).problems[0]).toMatch(/Invoice discount/);
  });

  it('allows a zero total', () => {
    const t = calcInvoice([{ quantity: 1, unitPrice: 0, taxType: '06' }]);
    expect(t.payable).toBe(0);
    expect(t.problems).toEqual([]);
  });
});
