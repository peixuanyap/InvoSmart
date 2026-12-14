/**
 * invoiceCalc.js — the one place where invoice amounts are worked out.
 *
 * The browser shows totals as the user types, but the server never trusts
 * them: every invoice is recalculated here before it is saved, so what is
 * stored (and later sent to LHDN) always adds up.
 *
 * Rules (the Angular form follows the same ones, see invoice-calc.ts):
 *   - Money is rounded to 2 decimals per line, then summed.
 *   - Tax type "E" (exempt) and "06" (not applicable) carry no tax, whatever
 *     rate was typed.
 *   - "Tax exclusive": the unit price is before tax; tax is added on top.
 *   - "Tax inclusive": the unit price already contains the tax. The price is
 *     split into the amount before tax and the tax, and the unit price saved
 *     for LHDN is the price before tax (LHDN's UBL always uses net prices).
 *   - A line discount cannot be more than the line amount, and the document
 *     discount cannot be more than the sum of the lines.
 *   - Rounding (when used) rounds the total to the nearest 5 sen.
 *   - A line may carry its own tax amount (consolidated receipts record the
 *     tax actually charged); it is kept as given.
 */

export const NO_TAX_TYPES = new Set(["E", "06"]);

export const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const round4 = (n) => Math.round((Number(n) + Number.EPSILON) * 10000) / 10000;
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const given = (v) => v !== undefined && v !== null && v !== "";

/** Works out one line. Returns the amounts and any problem found. */
export const calcLine = (it, taxOption = "exclusive") => {
  const qty = num(it.quantity);
  const price = num(it.unitPrice);
  const discount = round2(num(it.discount));
  const taxType = String(it.taxType || "01").toUpperCase();
  const rate = NO_TAX_TYPES.has(taxType) ? 0 : num(it.taxPercent);
  const problems = [];

  if (discount < 0) problems.push("discount cannot be negative");
  if (rate < 0 || rate > 100) problems.push("tax rate must be between 0 and 100");

  let unitPrice = price;
  let lineExtension = round2(qty * price); // before the line discount
  let base;
  let tax;

  if (taxOption === "inclusive" && !given(it.taxAmount)) {
    const gross = round2(qty * price) - discount; // what the buyer pays for this line
    base = round2(gross / (1 + rate / 100));
    tax = round2(gross - base);
    lineExtension = round2(base + discount);
    unitPrice = qty > 0 ? round4(lineExtension / qty) : 0;
  } else {
    base = round2(lineExtension - discount);
    tax = given(it.taxAmount) ? round2(num(it.taxAmount)) : round2((base * rate) / 100);
  }

  if (discount > round2(qty * price) + 0.005)
    problems.push("discount is more than the line amount");

  return {
    unitPrice,
    lineExtension,
    discount,
    taxType,
    taxPercent: rate,
    taxable: NO_TAX_TYPES.has(taxType) ? 0 : base,
    base,
    tax: NO_TAX_TYPES.has(taxType) ? 0 : tax,
    problems,
  };
};

/**
 * Recalculates a whole invoice body (as sent by the form) in place:
 * each item gets its net unit price, line amount and tax, and the totals
 * are replaced by the server's figures.
 *
 * Returns { problems, differences }:
 *   problems    — amounts that cannot be right (the request should be refused)
 *   differences — totals the browser sent that did not match (for the log)
 */
export const recalcInvoiceBody = (body) => {
  const taxOption = body.taxOption === "inclusive" ? "inclusive" : "exclusive";
  const items = Array.isArray(body.items) ? body.items : [];
  const problems = [];

  let lines = 0;
  let tax = 0;
  items.forEach((it, i) => {
    const r = calcLine(it, taxOption);
    r.problems.forEach((p) => problems.push(`Line ${i + 1}: ${p}`));
    it.unitPrice = r.unitPrice;
    it.lineExtensionAmount = r.lineExtension;
    it.discount = r.discount;
    it.taxType = r.taxType;
    it.taxPercent = r.taxPercent;
    it.taxAmount = r.tax;
    lines = round2(lines + r.base);
    tax = round2(tax + r.tax);
  });

  const docDiscount = round2(num(body.discountAmount));
  const docCharge = round2(num(body.chargeAmount));
  if (docDiscount < 0) problems.push("Invoice discount cannot be negative");
  if (docCharge < 0) problems.push("Service charge cannot be negative");
  if (docDiscount > 0 && docDiscount > lines + 0.005)
    problems.push("Invoice discount is more than the total of the lines");

  const totalExcl = round2(lines - docDiscount + docCharge);
  const totalIncl = round2(totalExcl + tax);
  // Rounding is opt-in on the form; it is on when the form sent a rounding amount.
  const rounding =
    given(body.roundingAmount) && Math.abs(num(body.roundingAmount)) > 0
      ? round2(Math.round(totalIncl / 0.05) * 0.05 - totalIncl)
      : 0;
  const payable = round2(totalIncl + rounding);

  const ours = {
    totalExcludingTax: totalExcl,
    totalTaxAmount: tax,
    totalIncludingTax: totalIncl,
    allowanceTotalAmount: docDiscount,
    chargeTotalAmount: docCharge,
    roundingAmount: rounding,
    totalPayableAmount: payable,
  };

  const differences = [];
  for (const [key, value] of Object.entries(ours)) {
    if (given(body[key]) && Math.abs(num(body[key]) - value) > 0.009)
      differences.push({ field: key, sent: round2(num(body[key])), saved: value });
    body[key] = value;
  }
  body.discountAmount = docDiscount;
  body.chargeAmount = docCharge;

  return { problems, differences };
};
