/**
 * Invoice arithmetic for the form. The backend repeats the same steps
 * (backend/src/services/invoiceCalc.js) and saves its own figures, so keep
 * the two in step: what the user sees here is what gets saved.
 *
 *   - Money is rounded to 2 decimals per line, then summed.
 *   - Tax type "E" (exempt) and "06" (not applicable) carry no tax.
 *   - Tax exclusive: the unit price is before tax; tax is added on top.
 *   - Tax inclusive: the unit price already contains the tax, which is
 *     worked out of it.
 *   - A line discount cannot be more than the line amount, and the invoice
 *     discount cannot be more than the sum of the lines.
 *   - Rounding, when switched on, rounds the total to the nearest 5 sen.
 */

export type TaxOption = 'exclusive' | 'inclusive';

export interface CalcItem {
  quantity?: number | string | null;
  unitPrice?: number | string | null;
  discount?: number | string | null;
  taxType?: string | null;
  taxPercent?: number | string | null;
}

export interface LineResult {
  /** Quantity × unit price, before the discount. */
  amount: number;
  /** Amount after the line discount and before tax. */
  base: number;
  tax: number;
  /** What the buyer pays for the line, tax included. */
  total: number;
  problem: string | null;
}

export interface InvoiceTotals {
  lines: LineResult[];
  subtotal: number;
  tax: number;
  excludingTax: number;
  includingTax: number;
  rounding: number;
  payable: number;
  problems: string[];
}

export const NO_TAX_TYPES = new Set(['E', '06']);

/** Sales tax is charged at 5% or 10%; service tax at 6% or 8%. */
export const SALES_TAX_RATES = new Set([5, 10]);
export const SERVICE_TAX_RATES = new Set([6, 8]);

/**
 * The rate a line should have after its tax type changes: 0 for exempt and
 * not applicable, the usual rate (sales 10%, service 8%) when the current
 * rate does not belong to the new tax, otherwise the rate as it is.
 */
export const rateForType = (type: string, rate: number): number => {
  if (NO_TAX_TYPES.has(type)) return 0;
  if (type === '01') return SALES_TAX_RATES.has(rate) ? rate : 10;
  if (type === '02') return SERVICE_TAX_RATES.has(rate) ? rate : 8;
  return rate;
};

export const round2 = (n: number) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export function calcLine(it: CalcItem, taxOption: TaxOption = 'exclusive'): LineResult {
  const qty = num(it.quantity);
  const price = num(it.unitPrice);
  const discount = round2(num(it.discount));
  const noTax = NO_TAX_TYPES.has(String(it.taxType || '01').toUpperCase());
  const rate = noTax ? 0 : num(it.taxPercent);
  const amount = round2(qty * price);

  let base: number;
  let tax: number;
  if (taxOption === 'inclusive') {
    const gross = round2(amount - discount);
    base = round2(gross / (1 + rate / 100));
    tax = round2(gross - base);
  } else {
    base = round2(amount - discount);
    tax = round2((base * rate) / 100);
  }

  let problem: string | null = null;
  if (discount < 0) problem = 'Discount cannot be negative';
  else if (discount > amount + 0.005) problem = `Discount is more than the line amount (RM ${amount.toFixed(2)})`;
  else if (rate < 0 || rate > 100) problem = 'Tax rate must be between 0 and 100';

  return { amount, base, tax, total: round2(base + tax), problem };
}

export function calcInvoice(
  items: CalcItem[],
  opts: { taxOption?: TaxOption; discount?: unknown; charge?: unknown; rounding?: boolean } = {},
): InvoiceTotals {
  const lines = (items || []).map((it) => calcLine(it, opts.taxOption === 'inclusive' ? 'inclusive' : 'exclusive'));
  const problems = lines.flatMap((l, i) => (l.problem ? [`Line ${i + 1}: ${l.problem}`] : []));

  const subtotal = lines.reduce((s, l) => round2(s + l.base), 0);
  const tax = lines.reduce((s, l) => round2(s + l.tax), 0);
  const discount = round2(num(opts.discount));
  const charge = round2(num(opts.charge));
  if (discount < 0) problems.push('Invoice discount cannot be negative');
  else if (discount > 0 && discount > subtotal + 0.005) problems.push(`Invoice discount is more than the total of the lines (RM ${subtotal.toFixed(2)})`);
  if (charge < 0) problems.push('Service charge cannot be negative');

  const excludingTax = round2(subtotal - discount + charge);
  const includingTax = round2(excludingTax + tax);
  const rounding = opts.rounding ? round2(Math.round(includingTax / 0.05) * 0.05 - includingTax) : 0;
  return { lines, subtotal, tax, excludingTax, includingTax, rounding, payable: round2(includingTax + rounding), problems };
}

/**
 * The lines' total before the invoice-level discount and charge (the
 * "Subtotal" row): total excluding tax + discount - charge.
 */
export const linesTotal = (inv: { total_excluding_tax?: any; allowance_total_amount?: any; charge_total_amount?: any }): number =>
  Math.round(((Number(inv.total_excluding_tax) || 0) + (Number(inv.allowance_total_amount) || 0) - (Number(inv.charge_total_amount) || 0)) * 100) / 100;
