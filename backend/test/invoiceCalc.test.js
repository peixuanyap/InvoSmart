// Server-side invoice arithmetic (services/invoiceCalc.js).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { calcLine, recalcInvoiceBody } from "../src/services/invoiceCalc.js";

const body = (items, extra = {}) => ({ taxOption: "exclusive", items, ...extra });

describe("calcLine", () => {
  it("tax exclusive: tax is added on top and rounded per line", () => {
    const r = calcLine({ quantity: 3, unitPrice: 33.33, taxType: "01", taxPercent: 6 });
    assert.equal(r.lineExtension, 99.99);
    assert.equal(r.tax, 6); // 5.9994 → 6.00
  });
  it("exempt and not-applicable lines carry no tax whatever rate was typed", () => {
    assert.equal(calcLine({ quantity: 1, unitPrice: 100, taxType: "E", taxPercent: 6 }).tax, 0);
    assert.equal(calcLine({ quantity: 1, unitPrice: 100, taxType: "06", taxPercent: 6 }).tax, 0);
    assert.equal(calcLine({ quantity: 1, unitPrice: 100, taxType: "06", taxPercent: 6 }).taxPercent, 0);
  });
  it("tax inclusive: the price is split into net amount and tax", () => {
    const r = calcLine({ quantity: 1, unitPrice: 106, taxType: "01", taxPercent: 6 }, "inclusive");
    assert.equal(r.base, 100);
    assert.equal(r.tax, 6);
    assert.equal(r.unitPrice, 100);
  });
  it("a line discount reduces the taxable amount", () => {
    const r = calcLine({ quantity: 2, unitPrice: 50, discount: 10, taxType: "01", taxPercent: 10 });
    assert.equal(r.base, 90);
    assert.equal(r.tax, 9);
  });
  it("a discount larger than the line is reported", () => {
    const r = calcLine({ quantity: 1, unitPrice: 10, discount: 20 });
    assert.match(r.problems.join(), /more than the line amount/);
  });
  it("a tax amount given on the line (consolidated receipts) is kept", () => {
    assert.equal(calcLine({ quantity: 1, unitPrice: 100, taxType: "01", taxPercent: 6, taxAmount: 5.99 }).tax, 5.99);
  });
});

describe("recalcInvoiceBody", () => {
  it("replaces wrong totals from the browser with the server's", () => {
    const b = body([{ quantity: 2, unitPrice: 100, taxType: "01", taxPercent: 6 }], {
      totalExcludingTax: 150, totalTaxAmount: 9, totalIncludingTax: 159, totalPayableAmount: 159,
    });
    const { differences } = recalcInvoiceBody(b);
    assert.equal(b.totalExcludingTax, 200);
    assert.equal(b.totalTaxAmount, 12);
    assert.equal(b.totalPayableAmount, 212);
    assert.ok(differences.some((d) => d.field === "totalPayableAmount" && d.sent === 159 && d.saved === 212));
  });
  it("totals follow the remaining lines after a line is deleted", () => {
    const b = body([
      { quantity: 1, unitPrice: 50, taxType: "01", taxPercent: 6 },
    ], { totalExcludingTax: 150, totalTaxAmount: 9, totalIncludingTax: 159, totalPayableAmount: 159 });
    recalcInvoiceBody(b);
    assert.deepEqual([b.totalExcludingTax, b.totalTaxAmount, b.totalPayableAmount], [50, 3, 53]);
  });
  it("applies the document discount and service charge", () => {
    const b = body([{ quantity: 1, unitPrice: 100, taxType: "06", taxPercent: 0 }], { discountAmount: 10, chargeAmount: 5 });
    recalcInvoiceBody(b);
    assert.equal(b.totalExcludingTax, 95);
    assert.equal(b.totalPayableAmount, 95);
  });
  it("rounds to the nearest 5 sen when rounding is on", () => {
    const b = body([{ quantity: 1, unitPrice: 10.02, taxType: "06", taxPercent: 0 }], { roundingAmount: -0.02 });
    recalcInvoiceBody(b);
    assert.equal(b.roundingAmount, -0.02);
    assert.equal(b.totalPayableAmount, 10);
  });
  it("allows a zero-amount invoice", () => {
    const b = body([{ quantity: 1, unitPrice: 0, taxType: "06", taxPercent: 0 }]);
    const { problems } = recalcInvoiceBody(b);
    assert.deepEqual(problems, []);
    assert.equal(b.totalPayableAmount, 0);
  });
  it("refuses a document discount larger than the lines", () => {
    const b = body([{ quantity: 1, unitPrice: 10, taxType: "06" }], { discountAmount: 50 });
    assert.match(recalcInvoiceBody(b).problems.join(), /Invoice discount is more than/);
  });
});
