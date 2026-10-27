import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { buildUblDocument } from "../src/services/ublBuilder.js";
import { makeInvoice } from "./fixtures/invoice.js";

const root = (doc) => doc.Invoice[0];
const val = (el) => el?.[0]?._;
const ids = (party) =>
  Object.fromEntries(party.PartyIdentification.map((p) => [p.ID[0].schemeID, p.ID[0]._]));
const supplierOf = (inv) => inv.AccountingSupplierParty[0].Party[0];
const buyerOf = (inv) => inv.AccountingCustomerParty[0].Party[0];

const consolidated = (over = {}) =>
  makeInvoice({
    is_consolidated: true,
    client_category: "general_public",
    billing_period_start: "2026-09-01",
    billing_period_end: "2026-09-30",
    ...over,
  });

/** Specific Guideline Table 3.4 / 3.5: every field except name and TIN is NA. */
const assertGeneralPublic = (party) => {
  assert.equal(val(party.PartyLegalEntity[0].RegistrationName), "General Public");
  assert.deepEqual(ids(party), { TIN: "EI00000000010", BRN: "NA", SST: "NA", TTX: "NA" });
  assert.equal(val(party.Contact[0].Telephone), "NA");
  assert.equal(val(party.Contact[0].ElectronicMail), "NA");
  const addr = party.PostalAddress[0];
  assert.equal(val(addr.AddressLine[0].Line), "NA");
  assert.equal(val(addr.CityName), "NA");
  assert.equal(val(addr.CountrySubentityCode), "17");
  assert.equal(addr.Country[0].IdentificationCode[0]._, "MYS");
};

describe("consolidated sales to the public (01)", () => {
  it("puts General Public on the buyer side and keeps the company as supplier", () => {
    const inv = root(buildUblDocument(consolidated()));
    assertGeneralPublic(buyerOf(inv));
    assert.equal(ids(supplierOf(inv)).TIN, "C25845632020");
  });
});

describe("consolidated self-billed payments to individuals (11)", () => {
  it("puts General Public on the SUPPLIER side with MSIC 00000 and NA activity", () => {
    const inv = root(buildUblDocument(consolidated({ type_code: "11" })));
    const supplier = supplierOf(inv);
    assertGeneralPublic(supplier);
    assert.equal(val(supplier.IndustryClassificationCode), "00000");
    assert.equal(supplier.IndustryClassificationCode[0].name, "NA");
    assert.equal(ids(buyerOf(inv)).TIN, "C25845632020");
  });
});

describe("adjustment notes against a consolidated e-Invoice", () => {
  it("keep the General Public counterparty and reference the original by number", () => {
    const inv = root(
      buildUblDocument(
        makeInvoice({
          type_code: "02",
          client_category: "general_public",
          client_name: "General Public",
          client_tin: "EI00000000010",
          original_invoice_number: "CON-202609-01",
          original_invoice_uuid: "F9D425P6DS7D8IU",
        }),
      ),
    );
    assertGeneralPublic(buyerOf(inv));
    const ref = inv.BillingReference[0].InvoiceDocumentReference[0];
    assert.equal(val(ref.ID), "CON-202609-01");
    assert.equal(val(ref.UUID), "F9D425P6DS7D8IU");
  });
});

describe("general TIN of a foreign counterparty follows its side", () => {
  const foreign = {
    client_category: "foreign_company",
    client_reg_type: "PASSPORT",
    client_reg_no: "A12345678",
    client_country: "SGP",
  };

  it("uses EI00000000030 when the foreign party is the self-billed supplier", () => {
    const inv = root(buildUblDocument(makeInvoice({ ...foreign, type_code: "11", client_tin: "EI00000000020" })));
    assert.equal(ids(supplierOf(inv)).TIN, "EI00000000030");
  });

  it("uses EI00000000020 when the foreign party is the buyer", () => {
    const inv = root(buildUblDocument(makeInvoice({ ...foreign, client_tin: "EI00000000030" })));
    assert.equal(ids(buyerOf(inv)).TIN, "EI00000000020");
  });

  it("leaves a real foreign TIN alone", () => {
    const inv = root(buildUblDocument(makeInvoice({ ...foreign, client_tin: "C20880050010" })));
    assert.equal(ids(buyerOf(inv)).TIN, "C20880050010");
  });
});

describe("Malaysian individual seller without a TIN", () => {
  it("is sent as EI00000000010 with the MyKad as the NRIC identifier", () => {
    const inv = root(
      buildUblDocument(
        makeInvoice({
          type_code: "11",
          client_category: "individual",
          client_tin: "EI00000000010",
          client_reg_type: "NRIC",
          client_reg_no: "900101145678",
        }),
      ),
    );
    assert.deepEqual(ids(supplierOf(inv)), {
      TIN: "EI00000000010",
      NRIC: "900101145678",
      SST: "NA",
      TTX: "NA",
    });
  });
});
