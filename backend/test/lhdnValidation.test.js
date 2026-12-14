import { before, describe, it, mock } from "node:test";
import assert from "node:assert/strict";

import {
  GENERAL_TINS,
  generalTinFor,
  normalisePhone,
  validateField,
  validateInvoiceForSubmission,
  validateRegistration,
} from "../src/services/lhdnValidation.js";
import { makeInvoice } from "./fixtures/invoice.js";

// The issue-date rule reads the date in Malaysia time and the time-of-day in
// the server's local zone, so pin the zone to keep the "issued a minute ago"
// fixture stable whatever machine runs the suite.
process.env.TZ = "Asia/Kuala_Lumpur";

// validateInvoiceForSubmission logs the whole invoice on every call.
before(() => mock.method(console, "log", () => {}));

const validate = (overrides) => validateInvoiceForSubmission(makeInvoice(overrides));
const errorFields = (res) => res.errors.map((e) => e.field);
const warningFields = (res) => res.warnings.map((w) => w.field);

// ── Part 2 of VALIDATION-GUIDE.md: the field reference table ────────────────
const TIN_FORMAT =
  "TIN must start with a valid prefix (C, D, E, F, G, IG, J…) followed by 8–12 digits, e.g. C25845632020";
const BRN_FORMAT =
  "Business registration number must be 12 digits (e.g. 202001234567) or the legacy format (e.g. 1234567-A)";
const PHONE_FORMAT =
  "Phone number must be digits only, 8–20 characters, e.g. 0123456789 or +60123456789";
const EMAIL_FORMAT = "Enter a valid email address, e.g. name@company.com";
const MSIC_FORMAT = "MSIC code must be exactly 5 digits, e.g. 46510";
const POSTCODE_FORMAT = "Postcode must be exactly 5 digits, e.g. 50480";
const CURRENCY_FORMAT = "Currency must be a 3-letter ISO 4217 code, e.g. MYR";
const COUNTRY_FORMAT = "Country must be a 3-letter ISO 3166-1 code, e.g. MYS";
const CLASS_FORMAT = "Classification code must be exactly 3 digits, e.g. 022";

const FIELD_TABLE = [
  ["tin", "C25845632020", null],
  ["tin", "IG5698099070", null],
  ["tin", "EI00000000010", null],
  ["tin", "C25845632021", "Non-individual TINs must end with 0"],
  ["tin", "C2584563", TIN_FORMAT],
  ["tin", "ABC123", TIN_FORMAT],
  ["brn", "202001234567", null],
  ["brn", "1234567-A", null],
  ["brn", "NA", null],
  ["brn", "20200123456", BRN_FORMAT],
  ["brn", "ABCD", BRN_FORMAT],
  ["nric", "770625015324", null],
  ["nric", "NA", null],
  ["nric", "771325015324", "NRIC contains an invalid date of birth"],
  ["nric", "7706250153", "NRIC must be exactly 12 digits, e.g. 770625015324"],
  ["passport", "A12345678", null],
  ["passport", "AB1234567", null],
  ["passport", "NA", null],
  ["passport", "12345678", "Passport number must be 1–2 letters followed by 6–8 digits, e.g. A12345678"],
  ["army", "551587706543", null],
  ["army", "NA", null],
  ["army", "12345", "Army number must be 6–12 digits"],
  ["sst", "W10-1812-32000001", null],
  ["sst", "A01-2301-32000060", null],
  ["sst", "NA", null],
  ["sst", "W10-1812", 'SST number must look like A01-2301-32000060, or be 15–17 digits. Use "NA" if not SST-registered'],
  ["ttx", "123-4567-89012345", null],
  ["ttx", "NA", null],
  ["ttx", "123-4567", 'Tourism tax number must look like 123-4567-89012345. Use "NA" if not registered'],
  ["phone", "+60123456789", null],
  ["phone", "0123456789", null],
  ["phone", "012-345 6789", null],
  ["phone", "60312345678", null],
  ["phone", "012ABC789", "Phone number must not contain letters"],
  ["phone", "1234567", PHONE_FORMAT],
  ["email", "name@company.com", null],
  ["email", "a.b@sub.domain.co", null],
  ["email", "name@company", EMAIL_FORMAT],
  ["email", "plain-text", EMAIL_FORMAT],
  ["msic", "46510", null],
  ["msic", "01111", null],
  ["msic", "4651", MSIC_FORMAT],
  ["msic", "ABCDE", MSIC_FORMAT],
  ["postcode", "50480", null],
  ["postcode", "93350", null],
  ["postcode", "5048", POSTCODE_FORMAT],
  ["postcode", "504801", POSTCODE_FORMAT],
  ["state", "14", null],
  ["state", "01", null],
  ["state", "17", null],
  ["state", "99", "Select a valid Malaysian state code (00–17)"],
  ["state", "2", null],
  ["currency", "MYR", null],
  ["currency", "USD", null],
  ["currency", "SGD", null],
  ["currency", "myr", null],
  ["currency", "MY", CURRENCY_FORMAT],
  ["country", "MYS", null],
  ["country", "SGP", null],
  ["country", "USA", null],
  ["country", "MY", COUNTRY_FORMAT],
  ["country", "Malaysia", COUNTRY_FORMAT],
  ["classification", "022", null],
  ["classification", "003", null],
  ["classification", "045", null],
  ["classification", "22", CLASS_FORMAT],
  ["classification", "0022", CLASS_FORMAT],
];

describe("validateField (VALIDATION-GUIDE field reference)", () => {
  for (const [field, value, message] of FIELD_TABLE) {
    it(`${field} ${JSON.stringify(value)} → ${message ? "fail" : "pass"}`, () => {
      assert.deepEqual(validateField(field, value), {
        valid: message === null,
        message: message ?? "",
      });
    });
  }

  it("treats unknown field names as valid", () => {
    assert.deepEqual(validateField("nonsense", "x"), { valid: true, message: "" });
  });

  it("requires TIN and currency", () => {
    assert.equal(validateField("tin", "").valid, false);
    assert.equal(validateField("currency", "").valid, false);
  });
});

describe("validateRegistration", () => {
  it("checks the value against its declared scheme", () => {
    // Month 20 is not a valid birth month, but it is a valid 12-digit BRN.
    assert.equal(validateRegistration("NRIC", "202001234567").valid, false);
    assert.equal(validateRegistration("BRN", "202001234567").valid, true);
    assert.equal(validateRegistration("passport", "A12345678").valid, true);
    assert.equal(validateRegistration("NA", "anything").valid, true);
  });
});

describe("normalisePhone", () => {
  it("strips spaces, hyphens, brackets, dots and slashes", () => {
    assert.equal(normalisePhone(" (03) 1234-5678 "), "0312345678");
    assert.equal(normalisePhone("+60.12/345 6789"), "+60123456789");
  });
});

describe("generalTinFor (VALIDATION-GUIDE §3.6)", () => {
  const cases = [
    ["company", false, null],
    ["individual", false, null],
    ["general_public", false, GENERAL_TINS.GENERAL_PUBLIC],
    ["foreign_company", false, GENERAL_TINS.FOREIGN_BUYER],
    ["foreign_company", true, GENERAL_TINS.FOREIGN_SUPPLIER],
    ["foreign_individual", false, GENERAL_TINS.FOREIGN_BUYER],
    ["foreign_individual", true, GENERAL_TINS.FOREIGN_SUPPLIER],
    ["exempted", false, GENERAL_TINS.GOVERNMENT_EXEMPT],
    ["government", false, GENERAL_TINS.GOVERNMENT_EXEMPT],
  ];
  for (const [category, asSupplier, expected] of cases) {
    it(`${category} asSupplier=${asSupplier} → ${expected ?? "own TIN required"}`, () => {
      assert.equal(generalTinFor(category, asSupplier), expected);
    });
  }
});

describe("validateInvoiceForSubmission", () => {
  it("accepts the baseline invoice with no errors or warnings", () => {
    const res = validate();
    assert.deepEqual(res.errors, []);
    assert.deepEqual(res.warnings, []);
    assert.equal(res.valid, true);
  });

  it("rejects a missing invoice", () => {
    const res = validateInvoiceForSubmission(null);
    assert.equal(res.valid, false);
    assert.deepEqual(errorFields(res), ["invoice"]);
  });

  describe("document header", () => {
    it("requires an invoice number of at most 50 characters", () => {
      assert.deepEqual(errorFields(validate({ invoice_number: "" })), ["invoice_number"]);
      assert.deepEqual(errorFields(validate({ invoice_number: "X".repeat(51) })), ["invoice_number"]);
    });

    it("rejects unknown type codes", () => {
      assert.deepEqual(errorFields(validate({ type_code: "05" })), ["type_code"]);
    });

    it("rejects documents issued more than 72 hours ago", () => {
      const old = new Date(Date.now() - 4 * 24 * 3600 * 1000);
      const res = validate({ issue_date: old });
      assert.deepEqual(errorFields(res), ["issue_date"]);
      assert.match(res.errors[0].message, /older than 72 hours/);
    });

    it("rejects future-dated documents", () => {
      const future = new Date(Date.now() + 2 * 24 * 3600 * 1000);
      const res = validate({ issue_date: future });
      assert.deepEqual(errorFields(res), ["issue_date"]);
      assert.match(res.errors[0].message, /future/);
    });

    it("requires an issue date", () => {
      assert.deepEqual(errorFields(validate({ issue_date: null })), ["issue_date"]);
    });
  });

  describe("currency", () => {
    it("requires an exchange rate on non-MYR documents", () => {
      assert.deepEqual(errorFields(validate({ currency_code: "USD" })), ["currency_exchange_rate"]);
      assert.deepEqual(errorFields(validate({ currency_code: "USD", currency_exchange_rate: 4.7 })), []);
    });

    it("rejects a malformed currency code", () => {
      assert.ok(errorFields(validate({ currency_code: "US" })).includes("currency_code"));
    });
  });

  describe("parties", () => {
    it("requires name, contact and address on both parties", () => {
      const res = validate({
        comp_name: "",
        client_phone: "",
        client_email: "",
        client_add1: "",
        client_city: "",
        client_state: "",
      });
      assert.deepEqual(errorFields(res).sort(), [
        "client_add1",
        "client_city",
        "client_email",
        "client_phone",
        "client_state",
        "comp_name",
      ]);
    });

    it("requires the supplier's MSIC code", () => {
      assert.deepEqual(errorFields(validate({ comp_msic_code: "" })), ["comp_msic_code"]);
      assert.deepEqual(errorFields(validate({ comp_msic_code: "465" })), ["comp_msic_code"]);
    });

    it("validates the registration number against its type", () => {
      assert.deepEqual(errorFields(validate({ client_reg_type: "NRIC" })), ["client_reg_no"]);
      assert.deepEqual(errorFields(validate({ client_reg_no: "" })), ["client_reg_no"]);
      assert.deepEqual(errorFields(validate({ client_reg_type: "" })), ["client_reg_type"]);
      assert.deepEqual(errorFields(validate({ client_reg_type: "XYZ" })), ["client_reg_type"]);
    });

    it("rejects malformed SST, phone and email", () => {
      const res = validate({ client_sst: "W10-1812", client_phone: "012ABC789", client_email: "bad" });
      assert.deepEqual(errorFields(res).sort(), ["client_email", "client_phone", "client_sst"]);
    });

    it("skips state and postcode rules for non-Malaysian addresses", () => {
      const res = validate({
        client_category: "foreign_company",
        client_tin: GENERAL_TINS.FOREIGN_BUYER,
        client_reg_type: "NA",
        client_country: "SGP",
        client_state: "",
        client_postcode: "018989",
      });
      assert.deepEqual(res.errors, []);
    });
  });

  // VALIDATION-GUIDE §3.6 "Through the invoice validator"
  describe("client TIN by category", () => {
    const foreign = { client_reg_type: "PASSPORT", client_reg_no: "A12345678", client_country: "SGP", client_postcode: "018956" };
    const cases = [
      ["Malaysian company, real TIN", {}, true],
      ["Malaysian company using 010", { client_tin: "EI00000000010" }, false],
      ["Foreign buyer with 020", { ...foreign, client_category: "foreign_company", client_tin: "EI00000000020" }, true],
      ["Foreign buyer with 010", { ...foreign, client_category: "foreign_company", client_tin: "EI00000000010" }, false],
      // A foreign party's general TIN follows its side of the document, so a
      // record holding the other side's code is corrected, not rejected.
      ["Foreign buyer stored with 030 (sent as 020)", { ...foreign, client_category: "foreign_company", client_tin: "EI00000000030" }, true],
      ["Self-billed, foreign supplier with 030", { ...foreign, type_code: "11", client_category: "foreign_company", client_tin: "EI00000000030", client_msic_code: "46510" }, true],
      ["Self-billed, foreign supplier stored with 020 (sent as 030)", { ...foreign, type_code: "11", client_category: "foreign_company", client_tin: "EI00000000020", client_msic_code: "46510" }, true],
      ["Malaysian individual, MyKad only, 010", { client_category: "individual", client_tin: "EI00000000010", client_reg_type: "NRIC", client_reg_no: "900101145678" }, true],
      ["Self-billed, Malaysian individual seller, MyKad only, 010", { type_code: "11", client_category: "individual", client_tin: "EI00000000010", client_reg_type: "NRIC", client_reg_no: "900101145678", client_msic_code: "00000" }, true],
      ["Malaysian individual, TIN only, twelve zeros", { client_category: "individual", client_tin: "IG12345678901", client_reg_type: "NRIC", client_reg_no: "000000000000" }, true],
      ["Government body with 040", { client_category: "government", client_tin: "EI00000000040" }, true],
      ["Government body with 010", { client_category: "government", client_tin: "EI00000000010" }, false],
      ["General public with 010", { client_category: "general_public", client_tin: "EI00000000010", client_reg_type: "NA" }, true],
    ];
    for (const [name, overrides, ok] of cases) {
      it(`${name} → ${ok ? "accepted" : "blocked"}`, () => {
        const res = validate(overrides);
        if (ok) {
          assert.deepEqual(res.errors, []);
        } else {
          assert.equal(res.valid, false);
          assert.ok(errorFields(res).some((f) => f.endsWith("_tin")), JSON.stringify(res.errors));
        }
      });
    }

    it("needs the MyKad when a Malaysian individual has no TIN", () => {
      const res = validate({ client_category: "individual", client_tin: "EI00000000010", client_reg_type: "NRIC", client_reg_no: "000000000000" });
      assert.deepEqual(errorFields(res), ["client_reg_no"]);
    });

    it("still checks the real identifier when a general TIN is used", () => {
      const res = validate({
        ...foreign,
        client_category: "foreign_company",
        client_tin: "EI00000000020",
        client_reg_no: "12345678",
      });
      assert.deepEqual(errorFields(res), ["client_reg_no"]);
    });

    it("requires the client's MSIC on a self-billed document", () => {
      const res = validate({ type_code: "11" });
      assert.deepEqual(errorFields(res), ["client_msic_code"]);
    });
  });

  describe("consolidated invoices", () => {
    const consolidated = {
      is_consolidated: true,
      client_category: "general_public",
      client_tin: "EI00000000010",
      client_name: "General Public",
      billing_period_start: "2026-09-01",
      billing_period_end: "2026-09-30",
      self_billed_reason: "individual_not_in_business",
    };
    const withCode = (overrides, code = "004") => {
      const inv = makeInvoice({ ...consolidated, ...overrides });
      for (const l of inv.lines) l.classification_code = code;
      return validateInvoiceForSubmission(inv);
    };

    it("accepts a General Public buyer with a billing period", () => {
      assert.deepEqual(withCode({}).errors, []);
    });

    it("requires the General Public TIN on the buyer", () => {
      const res = withCode({ client_tin: "C20880050010" });
      assert.deepEqual(errorFields(res), ["client_tin"]);
    });

    it("requires a billing period that ends after it starts", () => {
      assert.deepEqual(errorFields(withCode({ billing_period_end: null })), ["billing_period_start"]);
      assert.deepEqual(
        errorFields(withCode({ billing_period_end: "2026-08-01" })),
        ["billing_period_end"],
      );
    });

    it("checks the supplier side on a consolidated self-billed document", () => {
      const res = withCode({ type_code: "11", client_tin: "C20880050010" });
      assert.deepEqual(errorFields(res), ["client_tin"]);
    });

    it("requires classification 004 on every consolidated sales line", () => {
      assert.deepEqual(errorFields(withCode({}, "022")), [
        "lines[0].classification_code",
        "lines[1].classification_code",
      ]);
    });

    it("requires a reason on a consolidated self-billed document", () => {
      const res = withCode({ type_code: "11", self_billed_reason: null });
      assert.deepEqual(errorFields(res), ["self_billed_reason"]);
    });

    it("warns about state 17 only outside consolidated documents", () => {
      assert.deepEqual(warningFields(validate({ client_state: "17" })), ["client_state"]);
      assert.deepEqual(warningFields(validate({ ...consolidated, client_state: "17" })), []);
    });
  });

  describe("adjustment notes", () => {
    for (const type_code of ["02", "03", "04"]) {
      it(`type ${type_code} must reference the original invoice`, () => {
        assert.deepEqual(errorFields(validate({ type_code })), ["original_invoice_uuid"]);
      });
    }

    it("warns when the original has a number but no LHDN UUID", () => {
      const res = validate({ type_code: "02", original_invoice_number: "INV-0000" });
      assert.deepEqual(res.errors, []);
      assert.deepEqual(warningFields(res), ["original_invoice_uuid"]);
    });

    it("accepts a fully referenced credit note", () => {
      const res = validate({ type_code: "02", original_invoice_number: "INV-0000", original_invoice_uuid: "F9D425P6DS7D8IU" });
      assert.deepEqual(res.errors, []);
      assert.deepEqual(res.warnings, []);
    });
  });

  describe("line items", () => {
    const withLine = (patch) => {
      const inv = makeInvoice();
      Object.assign(inv.lines[0], patch);
      return validateInvoiceForSubmission(inv);
    };

    it("requires at least one line", () => {
      assert.ok(errorFields(validate({ lines: [] })).includes("lines"));
    });

    it("requires description, positive quantity and non-negative price", () => {
      assert.ok(errorFields(withLine({ description: "" })).includes("lines[0].description"));
      assert.ok(errorFields(withLine({ quantity: 0 })).includes("lines[0].quantity"));
      assert.ok(errorFields(withLine({ unit_price: -1 })).includes("lines[0].unit_price"));
    });

    it("requires a 3-digit classification code", () => {
      assert.deepEqual(errorFields(withLine({ classification_code: "" })), ["lines[0].classification_code"]);
      assert.deepEqual(errorFields(withLine({ classification_code: "22" })), ["lines[0].classification_code"]);
    });

    it("requires at least one known tax line", () => {
      assert.deepEqual(errorFields(withLine({ tax_lines: [] })), ["lines[0].tax_lines"]);
      const res = withLine({ tax_lines: [{ tax_type_code: "99", tax_amount: 240 }] });
      assert.deepEqual(errorFields(res), ["lines[0].tax_lines[0].tax_type_code"]);
    });

    it("requires an exemption reason on exempt tax lines", () => {
      const inv = makeInvoice();
      delete inv.lines[1].tax_lines[0].tax_exemption_reason;
      assert.deepEqual(errorFields(validateInvoiceForSubmission(inv)), ["lines[1].tax_lines[0].tax_exemption_reason"]);
    });

    it("warns when a line total disagrees with quantity × price", () => {
      assert.ok(warningFields(withLine({ quantity: 3 })).includes("lines[0].line_extension_amount"));
    });

    it("accounts for line-level discounts and charges", () => {
      const res = withLine({
        line_extension_amount: 2900,
        allowance_charges: [{ charge_indicator: false, amount: 100 }],
      });
      assert.ok(!warningFields(res).includes("lines[0].line_extension_amount"));
    });
  });

  describe("document totals", () => {
    it("rejects negative and non-numeric totals", () => {
      assert.deepEqual(errorFields(validate({ total_payable_amount: -1 })), ["total_payable_amount"]);
      assert.deepEqual(errorFields(validate({ total_tax_amount: "abc" })), ["total_tax_amount"]);
    });

    it("rejects amounts that serialise in scientific notation", () => {
      assert.ok(errorFields(validate({ total_payable_amount: 1e21 })).includes("total_payable_amount"));
    });

    it("takes the invoice discount and charge off the lines before comparing", () => {
      // Lines 3,200, invoice discount 50, charge 20: total excluding tax 3,170.
      const ok = validate({ allowance_total_amount: 50, charge_total_amount: 20, total_excluding_tax: 3170, total_including_tax: 3410, total_payable_amount: 3410 });
      assert.ok(!warningFields(ok).includes("total_excluding_tax"));
      const bad = validate({ allowance_total_amount: 50, total_excluding_tax: 3200 });
      const w = bad.warnings.find((x) => x.field === "total_excluding_tax");
      assert.match(w.message, /line totals \(3200\) less the discount \(50\), which come to 3150/);
    });

    it("a line kept before its own discount counts at its net amount", () => {
      // Line 1: 2 × 1,500 = 3,000 less a 100 line discount; with line 2 (200), 3,100.
      const inv = makeInvoice({ total_excluding_tax: 3100, total_including_tax: 3340, total_payable_amount: 3340 });
      inv.lines[0].allowance_charges = [{ charge_indicator: false, amount: 100 }];
      const res = validateInvoiceForSubmission(inv);
      assert.ok(!warningFields(res).includes("lines[0].line_extension_amount"));
      assert.ok(!warningFields(res).includes("total_excluding_tax"));
    });

    it("warns when totals disagree with the lines (5 sen tolerance)", () => {
      assert.deepEqual(warningFields(validate({ total_excluding_tax: 3200.04, total_including_tax: 3440.04 })), []);
      const res = validate({ total_excluding_tax: 3300, total_tax_amount: 250 });
      assert.deepEqual(warningFields(res).sort(), [
        "total_excluding_tax",
        "total_including_tax",
        "total_tax_amount",
      ]);
    });
  });

  it("warns on an unknown payment mode", () => {
    assert.deepEqual(warningFields(validate({ payment: { payment_mode_code: "99" } })), ["payment.payment_mode_code"]);
  });

  it("warns when the document approaches the 300 KB limit", () => {
    assert.ok(warningFields(validate({ notes: "x".repeat(310 * 1024) })).includes("lines"));
  });
});

// ── LHDN's own answer on the client's TIN ───────────────────────────────────
describe("a client TIN LHDN has refused", () => {
  it("stops the document before it reaches LHDN, with what to do", () => {
    const res = validate({ client_tin_validated: false, client_tin_message: "TIN not found, or it does not match the supplied ID number" });
    const e = res.errors.find((x) => x.field === "client_tin");
    assert.ok(e, "expected a client_tin error");
    assert.match(e.message, /Buyer TIN C20880050010 was refused by LHDN: TIN not found/);
    assert.match(e.message, /Search TIN/);
    assert.equal(res.valid, false);
  });

  it("does not stop a TIN LHDN accepted, or one not checked yet", () => {
    assert.ok(!errorFields(validate({ client_tin_validated: true })).includes("client_tin"));
    assert.ok(!errorFields(validate({ client_tin_validated: null })).includes("client_tin"));
    assert.ok(!errorFields(validate({})).includes("client_tin"));
  });

  it("names the supplier on a self-billed document", () => {
    const res = validate({ type_code: "11", client_tin_validated: false });
    const e = res.errors.find((x) => x.field === "client_tin");
    assert.ok(e);
    assert.match(e.message, /^Supplier TIN/);
  });

  it("ignores a stale refusal once the client carries a general TIN", () => {
    const res = validate({ client_tin: GENERAL_TINS.FOREIGN_BUYER, client_category: "foreign_company", client_tin_validated: false });
    assert.ok(!errorFields(res).includes("client_tin"));
  });
});
