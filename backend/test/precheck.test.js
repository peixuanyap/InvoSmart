// Pre-submission check (services/precheck.js): the pure parts, without a
// database or the ai-service.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ruleFindings, smartRuleFindings, exchangeRateFinding, classifierFindings,
  robustStats, isOutlier, unusualAmountFindings, duplicateFindings, sectionFor,
} from "../src/services/precheck.js";
import { makeInvoice } from "./fixtures/invoice.js";

const withLine = (over, inv = {}) => {
  const base = makeInvoice(inv);
  base.lines = [{ ...base.lines[0], ...over, tax_lines: [{ ...base.lines[0].tax_lines[0], ...(over.tax || {}) }] }];
  return base;
};
const ids = (fs) => fs.map((f) => f.id);

describe("ruleFindings", () => {
  it("a valid invoice has no LHDN findings", () => {
    assert.deepEqual(ruleFindings(makeInvoice()).filter((f) => f.severity === "error"), []);
  });
  it("an issue date past 72 hours offers today's date", () => {
    const old = new Date(Date.now() - 80 * 36e5);
    const f = ruleFindings(makeInvoice({ issue_date: old, issue_time: "00:00:00" })).find((x) => /72 hours/.test(x.message));
    assert.equal(f.severity, "error");
    assert.equal(f.fix.changes[0].control, "invoiceDate");
  });
  it("an issue time later than now offers the current date and time", () => {
    const soon = new Date(Date.now() + 5 * 36e5);
    const day = new Date(soon.getTime() + 8 * 36e5).toISOString().slice(0, 10);
    const time = new Date(soon.getTime() + 8 * 36e5).toISOString().slice(11, 19);
    const f = ruleFindings(makeInvoice({ issue_date: day, issue_time: time })).find((x) => /in the future/.test(x.message));
    assert.equal(f.severity, "error");
    assert.equal(f.fix.label, "Use the current date and time");
    assert.equal(f.fix.changes[0].control, "invoiceDate");
  });
  it("places each finding in its form section", () => {
    assert.equal(sectionFor("lines[2].quantity"), "items");
    assert.equal(sectionFor("client_postcode"), "billing");
    assert.equal(sectionFor("comp_tin"), "company");
    assert.equal(sectionFor("issue_date"), "general");
  });
});

describe("smartRuleFindings", () => {
  it("6% sales tax is questioned, with the real choices as fixes", () => {
    const f = smartRuleFindings(withLine({ tax: { tax_type_code: "01", tax_percent: 6 } })).find((x) => x.id === "smart:tax-type:6");
    assert.match(f.message, /Sales tax is charged at 5% or 10%/);
    assert.deepEqual(f.choices.map((c) => c.label), ["Sales Tax 10%", "Sales Tax 5%", "Service Tax 6%", "Exempt"]);
    assert.deepEqual(f.choices[0].changes, [
      { control: "items.0.taxType", value: "01" },
      { control: "items.0.taxPercent", value: 10 },
    ]);
    assert.deepEqual(f.choices[2].changes, [{ control: "items.0.taxType", value: "02" }]);
    assert.deepEqual(f.fix, f.choices[0]);
  });
  it("lines with the same tax problem are one finding, and its fixes change every one", () => {
    const inv = {
      type_code: "01", comp_sst: "W10-1808-32000001",
      lines: [0, 1].map(() => ({ quantity: 1, unit_price: 10, tax_lines: [{ tax_type_code: "01", tax_percent: 6 }] })),
    };
    const fs = smartRuleFindings(inv).filter((x) => x.id.startsWith("smart:tax-type"));
    assert.equal(fs.length, 1);
    assert.match(fs[0].message, /^Lines 1 and 2: /);
    assert.deepEqual(fs[0].lines, [0, 1]);
    assert.deepEqual(fs[0].choices[1].changes.map((c) => c.control),
      ["items.0.taxType", "items.0.taxPercent", "items.1.taxType", "items.1.taxPercent"]);
  });
  it("10% service tax is questioned and offers service tax rates or sales tax", () => {
    const f = smartRuleFindings(withLine({ tax: { tax_type_code: "02", tax_percent: 10 } })).find((x) => x.id === "smart:tax-type:10");
    assert.deepEqual(f.choices.map((c) => c.label), ["Service Tax 8%", "Service Tax 6%", "Sales Tax 10%"]);
    assert.deepEqual(f.choices[2].changes, [{ control: "items.0.taxType", value: "01" }]);
  });
  it("matching tax type and rate are left alone", () => {
    assert.deepEqual(ids(smartRuleFindings(withLine({ tax: { tax_type_code: "02", tax_percent: 8 } }))), []);
  });
  it("SST charged without an SST number offers to remove it", () => {
    const f = smartRuleFindings(withLine({ tax: { tax_type_code: "02", tax_percent: 8, tax_amount: 240 } }, { comp_sst: "NA" }))
      .find((x) => x.id === "smart:sst-unregistered");
    assert.match(f.message, /no SST registration number/);
    assert.deepEqual(f.fix.changes, [{ control: "items.0.taxType", value: "06" }, { control: "items.0.taxPercent", value: 0 }]);
  });
  it("on a self-billed document the supplier's SST number counts", () => {
    const inv = withLine({ tax: { tax_type_code: "02", tax_percent: 8, tax_amount: 240 } }, { type_code: "11", comp_sst: "NA", client_sst: "NA" });
    assert.match(smartRuleFindings(inv).find((x) => x.id === "smart:sst-unregistered").message, /This supplier/);
  });
  it("a foreign address on a local-category client suggests EI00000000020", () => {
    const f = smartRuleFindings(makeInvoice({ client_id: 7, client_country: "SGP", client_tin: "" })).find((x) => x.id === "smart:foreign-tin");
    assert.match(f.message, /EI00000000020/);
    assert.equal(f.fix.clientId, 7);
  });
  it("a foreign supplier on a self-billed document gets EI00000000030", () => {
    const f = smartRuleFindings(makeInvoice({ type_code: "11", client_id: 7, client_country: "SGP", client_tin: "EI00000000020" }))
      .find((x) => x.id === "smart:foreign-tin");
    assert.match(f.message, /EI00000000030/);
  });
  it("warns when the 72-hour limit is close", () => {
    const issued = new Date(Date.now() - 60 * 36e5);
    const day = issued.toLocaleDateString("en-CA", { timeZone: "Asia/Kuala_Lumpur" });
    const time = issued.toLocaleTimeString("en-GB", { timeZone: "Asia/Kuala_Lumpur", hour12: false });
    const f = smartRuleFindings(makeInvoice({ status: "pending", issue_date: day, issue_time: time })).find((x) => x.id === "smart:issue-date-ageing");
    assert.match(f.message, /About 1[12] hours left/);
  });
});

describe("exchangeRateFinding", () => {
  const usd = (rate) => makeInvoice({ currency_code: "USD", currency_exchange_rate: rate });
  it("close to Bank Negara's rate is fine", () => assert.equal(exchangeRateFinding(usd(4.1), { rate: 4.0865 }), null));
  it("far from it is questioned, with Bank Negara's rate offered", () => {
    const f = exchangeRateFinding(usd(41), { rate: 4.0865, date: "2026-12-11" });
    assert.match(f.message, /903% away/);
    assert.deepEqual(f.fix.changes, [{ control: "exchangeRate", value: 4.0865 }]);
  });
  it("missing is an error, with Bank Negara's rate offered", () => assert.equal(exchangeRateFinding(usd(0), { rate: 4.0865 }).severity, "error"));
  it("MYR or no Bank Negara rate: nothing to compare", () => {
    assert.equal(exchangeRateFinding(makeInvoice(), { rate: 1 }), null);
    assert.equal(exchangeRateFinding(usd(41), null), null);
  });
});

describe("classifierFindings", () => {
  const inv = makeInvoice();
  it("a confident disagreement suggests the classifier's code", () => {
    const f = classifierFindings(inv, [{ code: "003", confidence: 92, description: "Computer, smartphone or tablet", source: "rule" }]);
    assert.equal(f.length, 1);
    assert.equal(f[0].source, "ml");
    assert.deepEqual(f[0].fix.changes, [{ control: "items.0.classifCode", value: "003" }]);
  });
  it("an unsure, default or agreeing prediction says nothing", () => {
    assert.deepEqual(classifierFindings(inv, [{ code: "003", confidence: 55, source: "model" }]), []);
    assert.deepEqual(classifierFindings(inv, [{ code: "003", confidence: 99, source: "default" }]), []);
    assert.deepEqual(classifierFindings(inv, [{ code: "022", confidence: 99, source: "model" }]), []);
  });
  it("never suggests 004, which belongs to consolidated documents", () => {
    assert.deepEqual(classifierFindings(inv, [{ code: "004", confidence: 99, source: "model" }]), []);
  });
});

describe("unusual amounts", () => {
  it("median and MAD", () => {
    assert.deepEqual(robustStats([1, 2, 3, 4, 100]), { median: 3, mad: 1, min: 1, max: 100, n: 5 });
  });
  it("an outlier needs enough history", () => {
    assert.equal(isOutlier(1000, robustStats([100, 110, 95, 105])), false);
    assert.equal(isOutlier(1000, robustStats([100, 110, 95, 105, 100])), true);
    assert.equal(isOutlier(108, robustStats([100, 110, 95, 105, 100])), false);
  });
  it("identical history: more than 50% away is unusual", () => {
    assert.equal(isOutlier(160, robustStats([100, 100, 100, 100, 100])), true);
    assert.equal(isOutlier(120, robustStats([100, 100, 100, 100, 100])), false);
  });
  it("flags a unit price typed ten times too high, and offers the typical price", () => {
    const inv = withLine({ description: "Monthly cleaning service", unit_price: 4500, quantity: 1 });
    const hist = [[450, 460, 450, 440, 455, 450].map((p) => ({ unit_price: p, quantity: 1 }))];
    const f = unusualAmountFindings(inv, hist);
    assert.equal(f[0].id, "ml:unusual-price:0");
    assert.match(f[0].message, /typically RM 450.00/);
    assert.deepEqual(f[0].fix.changes, [{ control: "items.0.unitPrice", value: 450 }]);
  });
  it("flags a quantity far above anything before", () => {
    const inv = withLine({ description: "A4 paper ream", unit_price: 12, quantity: 1000 });
    const hist = [[10, 12, 8, 10, 15, 10].map((q) => ({ unit_price: 12, quantity: q }))];
    assert.equal(unusualAmountFindings(inv, hist)[0].id, "ml:unusual-qty:0");
  });
});

describe("duplicateFindings", () => {
  it("names the other document and links to it", () => {
    const f = duplicateFindings(makeInvoice({ total_payable_amount: 212 }), [{ id: 9, invoice_number: "INV-0009", issue_date: "2026-12-10", status: "validated" }]);
    assert.match(f[0].message, /INV-0009 \(2026-12-10, validated\) has the same buyer/);
    assert.equal(f[0].fix.route, "/invoices/9");
  });
});

describe("duplicateFindings with several matches", () => {
  it("one finding names them all and opens the closest", () => {
    const rows = [9, 10, 11].map((id) => ({ id, invoice_number: `INV-00${id}`, issue_date: "2026-12-10", status: "draft" }));
    const f = duplicateFindings(makeInvoice({ total_payable_amount: 212 }), rows);
    assert.equal(f.length, 1);
    assert.match(f[0].message, /INV-009 \(2026-12-10, draft\) and INV-0010, INV-0011 have the same buyer/);
    assert.equal(f[0].fix.route, "/invoices/9");
  });
});

describe("shipping recipient that LHDN will not get", () => {
  it("says so when there is no TIN or IC, and not when there is", () => {
    const inv = { type_code: "01", lines: [], shipping: { recipient_name: "John", add_line1: "Bandar Country Home", country_code: "MYS" } };
    const f = smartRuleFindings(inv).find((x) => x.id === "smart:ship-recipient-unsent");
    assert.equal(f.severity, "tip");
    assert.match(f.message, /^John has no TIN or IC number/);
    inv.shipping.recipient_brn = "040821100604";
    assert.ok(!smartRuleFindings(inv).some((x) => x.id === "smart:ship-recipient-unsent"));
  });
});
