import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  buildUblDocument,
  buildUblFile,
  buildUblXml,
  isAdjustmentType,
  isSelfBilledType,
  jsonToXml,
  deliveryIdentification,
} from "../src/services/ublBuilder.js";
import { makeInvoice } from "./fixtures/invoice.js";

const root = (doc) => doc.Invoice[0];
const val = (el) => el?.[0]?._;

/** PartyIdentification IDs keyed by schemeID. */
const ids = (party) =>
  Object.fromEntries(party.PartyIdentification.map((p) => [p.ID[0].schemeID, p.ID[0]._]));

describe("scenario helpers", () => {
  it("classifies adjustment and self-billed type codes", () => {
    for (const c of ["02", "03", "04", "12", "13", "14"]) assert.ok(isAdjustmentType(c), c);
    for (const c of ["01", "11"]) assert.ok(!isAdjustmentType(c), c);
    for (const c of ["11", "12", "13", "14"]) assert.ok(isSelfBilledType(c), c);
    for (const c of ["01", "02", "03", "04"]) assert.ok(!isSelfBilledType(c), c);
  });
});

describe("buildUblDocument", () => {
  it("emits the UBL namespaces and header fields", () => {
    const doc = buildUblDocument(makeInvoice({ issue_date: "2026-10-01", issue_time: "09:30:15" }));
    assert.match(doc._D, /Invoice-2$/);
    assert.match(doc._A, /CommonAggregateComponents-2$/);
    assert.match(doc._B, /CommonBasicComponents-2$/);

    const inv = root(doc);
    assert.equal(val(inv.ID), "INV-0001");
    // 1 Oct 2026, 09:30:15 in Malaysia is 01:30:15 UTC, which is what LHDN wants.
    assert.equal(val(inv.IssueDate), "2026-10-01");
    assert.equal(val(inv.IssueTime), "01:30:15Z");
    assert.equal(val(inv.InvoiceTypeCode), "01");
    assert.equal(inv.InvoiceTypeCode[0].listVersionID, "1.0");
    assert.equal(val(inv.DocumentCurrencyCode), "MYR");
    assert.equal(val(inv.TaxCurrencyCode), "MYR");
  });

  it("follows the LHDN JSON convention: every element is an array", () => {
    const walk = (node, path) => {
      for (const [k, v] of Object.entries(node)) {
        if (k === "_" || typeof v !== "object") continue;
        assert.ok(Array.isArray(v), `${path}.${k} should be an array`);
        v.forEach((child, i) => walk(child, `${path}.${k}[${i}]`));
      }
    };
    walk(root(buildUblDocument(makeInvoice())), "Invoice");
  });

  it("puts the company on the supplier side and the client on the buyer side", () => {
    const inv = root(buildUblDocument(makeInvoice()));
    const supplier = inv.AccountingSupplierParty[0].Party[0];
    const buyer = inv.AccountingCustomerParty[0].Party[0];

    assert.equal(val(supplier.PartyLegalEntity[0].RegistrationName), "InvoSmart Test Sdn Bhd");
    assert.deepEqual(ids(supplier), {
      TIN: "C25845632020",
      BRN: "202001234567",
      SST: "A01-2301-32000060",
      TTX: "NA",
    });
    assert.equal(val(supplier.IndustryClassificationCode), "46510");

    assert.equal(val(buyer.PartyLegalEntity[0].RegistrationName), "Buyer Trading Sdn Bhd");
    assert.equal(ids(buyer).TIN, "C20880050010");
    assert.equal(buyer.IndustryClassificationCode, undefined, "MSIC is supplier-only");
  });

  it("normalises phone numbers to digits", () => {
    const inv = root(buildUblDocument(makeInvoice({ client_phone: "(03) 1234-5678" })));
    const buyer = inv.AccountingCustomerParty[0].Party[0];
    assert.equal(val(buyer.Contact[0].Telephone), "0312345678");

    const supplier = inv.AccountingSupplierParty[0].Party[0];
    assert.equal(val(supplier.Contact[0].Telephone), "+60123456789");
  });

  it("fills missing identifiers and contact details with NA", () => {
    const inv = root(
      buildUblDocument(makeInvoice({ client_sst: null, client_phone: "", client_email: null })),
    );
    const buyer = inv.AccountingCustomerParty[0].Party[0];
    assert.equal(ids(buyer).SST, "NA");
    assert.equal(val(buyer.Contact[0].Telephone), "NA");
    assert.equal(val(buyer.Contact[0].ElectronicMail), "NA");
  });

  it("always emits three address lines", () => {
    const inv = root(buildUblDocument(makeInvoice()));
    const addr = inv.AccountingCustomerParty[0].Party[0].PostalAddress[0];
    assert.equal(addr.AddressLine.length, 3);
    assert.equal(val(addr.CountrySubentityCode), "14");
    assert.equal(addr.Country[0].IdentificationCode[0]._, "MYS");
  });

  it("swaps supplier and buyer on self-billed documents", () => {
    const inv = root(buildUblDocument(makeInvoice({ type_code: "11" })));
    const supplier = inv.AccountingSupplierParty[0].Party[0];
    const buyer = inv.AccountingCustomerParty[0].Party[0];
    assert.equal(ids(supplier).TIN, "C20880050010");
    assert.equal(ids(buyer).TIN, "C25845632020");
  });

  it("replaces the buyer with General Public on a consolidated invoice", () => {
    const inv = root(
      buildUblDocument(
        makeInvoice({
          is_consolidated: true,
          billing_period_start: "2026-09-01",
          billing_period_end: "2026-09-30",
        }),
      ),
    );
    const buyer = inv.AccountingCustomerParty[0].Party[0];
    assert.equal(ids(buyer).TIN, "EI00000000010");
    assert.equal(val(buyer.PartyLegalEntity[0].RegistrationName), "General Public");

    assert.equal(val(inv.InvoicePeriod[0].StartDate), "2026-09-01");
    assert.equal(val(inv.InvoicePeriod[0].EndDate), "2026-09-30");
    assert.equal(val(inv.InvoicePeriod[0].Description), "Monthly");
  });

  it("references the original invoice on adjustment notes", () => {
    const inv = root(
      buildUblDocument(
        makeInvoice({
          type_code: "02",
          original_invoice_number: "INV-0000",
          original_invoice_uuid: "F9D425P6DS7D8IU",
        }),
      ),
    );
    const ref = inv.BillingReference[0].InvoiceDocumentReference[0];
    assert.equal(val(ref.ID), "INV-0000");
    assert.equal(val(ref.UUID), "F9D425P6DS7D8IU");
  });

  it("a note references its original once, and Incoterms appear once", () => {
    const inv = root(
      buildUblDocument(
        makeInvoice({
          type_code: "02",
          original_invoice_number: "INV-0000",
          original_invoice_uuid: "F9D425P6DS7D8IU",
          incoterms: "FOB",
          // The copy a note keeps when it is created, empty number included.
          document_references: [
            { ref_type: "billing", ref_id: "", ref_uuid: "F9D425P6DS7D8IU" },
            { ref_type: "incoterms", ref_id: "FOB" },
          ],
        }),
      ),
    );
    assert.equal(inv.BillingReference.length, 1);
    assert.equal(inv.AdditionalDocumentReference.filter((r) => val(r.ID) === "FOB").length, 1);
  });

  it("omits BillingReference on a plain invoice even if an original is set", () => {
    const inv = root(buildUblDocument(makeInvoice({ original_invoice_number: "INV-0000" })));
    assert.equal(inv.BillingReference, undefined);
  });

  it("omits optional blocks that have no data", () => {
    const inv = root(buildUblDocument(makeInvoice()));
    for (const key of [
      "InvoicePeriod",
      "BillingReference",
      "AdditionalDocumentReference",
      "Delivery",
      "PaymentMeans",
      "PaymentTerms",
      "PrepaidPayment",
      "AllowanceCharge",
      "TaxExchangeRate",
    ]) {
      assert.equal(inv[key], undefined, key);
    }
    assert.equal(inv.AccountingSupplierParty[0].AdditionalAccountID, undefined);
  });

  it("adds TaxExchangeRate only for foreign-currency documents", () => {
    const inv = root(
      buildUblDocument(makeInvoice({ currency_code: "USD", currency_exchange_rate: 4.7123456 })),
    );
    const rate = inv.TaxExchangeRate[0];
    assert.equal(val(rate.SourceCurrencyCode), "USD");
    assert.equal(val(rate.TargetCurrencyCode), "MYR");
    assert.equal(val(rate.CalculationRate), 4.712346);
    assert.equal(inv.LegalMonetaryTotal[0].PayableAmount[0].currencyID, "USD");
  });

  it("builds invoice lines with quantity, tax and classification", () => {
    const [line1, line2] = root(buildUblDocument(makeInvoice())).InvoiceLine;

    assert.equal(val(line1.ID), "1");
    assert.equal(val(line1.InvoicedQuantity), 2);
    assert.equal(line1.InvoicedQuantity[0].unitCode, "C62");
    assert.equal(val(line1.LineExtensionAmount), 3000);
    assert.equal(val(line1.Price[0].PriceAmount), 1500);
    assert.equal(val(line1.TaxTotal[0].TaxAmount), 240);

    const sub = line1.TaxTotal[0].TaxSubtotal[0];
    assert.equal(val(sub.Percent), 8);
    assert.equal(val(sub.TaxCategory[0].ID), "02");
    assert.equal(sub.TaxCategory[0].TaxScheme[0].ID[0]._, "OTH");

    const classes = line1.Item[0].CommodityClassification.map((c) => c.ItemClassificationCode[0]);
    assert.deepEqual(classes.find((c) => c.listID === "CLASS")._, "022");
    assert.equal(val(line1.Item[0].OriginCountry[0].IdentificationCode), "MYS");

    const exempt = line2.TaxTotal[0].TaxSubtotal[0].TaxCategory[0];
    assert.equal(val(exempt.ID), "E");
    assert.equal(val(exempt.TaxExemptionReason), "Exempt service");
  });

  it("uses BaseUnitMeasure + PerUnitAmount instead of Percent for fixed-rate tax", () => {
    const invoice = makeInvoice();
    invoice.lines[0].tax_lines = [
      { tax_type_code: "06", per_unit_amount: 10, base_unit_measure: 1, base_unit_code: "DAY", taxable_amount: 3000, tax_amount: 20 },
    ];
    const sub = root(buildUblDocument(invoice)).InvoiceLine[0].TaxTotal[0].TaxSubtotal[0];
    assert.equal(sub.Percent, undefined);
    assert.equal(val(sub.PerUnitAmount), 10);
    assert.equal(sub.BaseUnitMeasure[0].unitCode, "DAY");
  });

  it("aggregates line taxes into document subtotals per tax type", () => {
    const invoice = makeInvoice();
    invoice.lines.push({
      line_number: 3,
      description: "Mouse",
      quantity: 1,
      unit_price: 100,
      line_extension_amount: 100,
      classification_code: "022",
      tax_lines: [{ tax_type_code: "02", tax_percent: 8, taxable_amount: 100, tax_amount: 8 }],
    });
    const subs = root(buildUblDocument(invoice)).TaxTotal[0].TaxSubtotal;
    const sst = subs.find((s) => val(s.TaxCategory[0].ID) === "02");

    assert.equal(subs.length, 2);
    assert.equal(val(sst.TaxableAmount), 3100);
    assert.equal(val(sst.TaxAmount), 248);
    assert.equal(sst.Percent, undefined, "document-level subtotals carry no rate");
    assert.equal(sst.TaxCategory[0].TaxExemptionReason, undefined);
  });

  it("rounds monetary totals to 2 decimals", () => {
    const totals = root(buildUblDocument(makeInvoice({ total_payable_amount: 3440.006 })))
      .LegalMonetaryTotal[0];
    assert.equal(val(totals.TaxExclusiveAmount), 3200);
    assert.equal(val(totals.PayableAmount), 3440.01);
  });

  it("includes delivery, payment and prepayment blocks when supplied", () => {
    const inv = root(
      buildUblDocument(
        makeInvoice({
          shipping: {
            recipient_name: "Warehouse",
            recipient_tin: "C1234567890",
            add_line1: "Jalan Gudang",
            city: "Shah Alam",
            state: "10",
            postcode: "40000",
            freight_charge_amount: 50,
          },
          payment: {
            payment_mode_code: "03",
            payee_account_no: "1234567890",
            payment_terms_note: "Net 30",
            prepayment_amount: 100,
            prepayment_date: "2026-09-30",
          },
        }),
      ),
    );
    const delivery = inv.Delivery[0];
    assert.equal(val(delivery.DeliveryParty[0].PartyLegalEntity[0].RegistrationName), "Warehouse");
    assert.equal(val(delivery.Shipment[0].FreightAllowanceCharge[0].Amount), 50);

    assert.equal(val(inv.PaymentMeans[0].PaymentMeansCode), "03");
    assert.equal(val(inv.PaymentMeans[0].PayeeFinancialAccount[0].ID), "1234567890");
    assert.equal(val(inv.PaymentTerms[0].Note), "Net 30");
    assert.equal(val(inv.PrepaidPayment[0].PaidAmount), 100);
  });
});

describe("jsonToXml / buildUblXml", () => {
  it("produces a UBL 2.1 XML document with namespaces", () => {
    const xml = buildUblXml(makeInvoice());
    assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.match(xml, /<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="[^"]+" xmlns:cbc="[^"]+">/);
    assert.ok(xml.trimEnd().endsWith("</Invoice>"));
  });

  it("uses cbc: for leaves and cac: for aggregates", () => {
    const xml = buildUblXml(makeInvoice());
    assert.match(xml, /<cbc:ID>INV-0001<\/cbc:ID>/);
    assert.match(xml, /<cac:AccountingSupplierParty>/);
    assert.match(xml, /<cbc:ID schemeID="TIN">C25845632020<\/cbc:ID>/);
  });

  it("formats monetary amounts with 2 decimals", () => {
    const xml = buildUblXml(makeInvoice());
    assert.match(xml, /<cbc:PayableAmount currencyID="MYR">3440.00<\/cbc:PayableAmount>/);
  });

  it("escapes special characters in text and attributes", () => {
    const xml = buildUblXml(makeInvoice({ client_name: 'A & B <"Co">' }));
    assert.match(xml, /<cbc:RegistrationName>A &amp; B &lt;"Co"&gt;<\/cbc:RegistrationName>/);
  });

  it("orders Invoice children per the UBL schema even if the tree is reordered", () => {
    const doc = buildUblDocument(makeInvoice());
    const inv = root(doc);
    // Rebuild the root with keys in reverse insertion order.
    doc.Invoice[0] = Object.fromEntries(Object.entries(inv).reverse());
    const xml = jsonToXml(doc);

    const order = ["<cbc:ID>", "<cbc:IssueDate>", "<cac:AccountingSupplierParty>", "<cac:TaxTotal>", "<cac:LegalMonetaryTotal>", "<cac:InvoiceLine>"];
    const positions = order.map((tag) => xml.indexOf(tag));
    assert.ok(positions.every((p) => p >= 0), "all tags present");
    assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
  });
});

describe("buildUblFile", () => {
  it("returns JSON content with a safe file name", () => {
    const file = buildUblFile(makeInvoice({ invoice_number: "INV/2026 01" }), "JSON");
    assert.equal(file.mimeType, "application/json");
    assert.equal(file.fileName, "INV_2026_01.json");
    assert.equal(JSON.parse(file.content).Invoice[0].ID[0]._, "INV/2026 01");
  });

  it("returns XML content", () => {
    const file = buildUblFile(makeInvoice(), "xml");
    assert.equal(file.mimeType, "application/xml");
    assert.equal(file.fileName, "INV-0001.xml");
    assert.match(file.content, /^<\?xml/);
  });

  it("serves the signed document verbatim when one is supplied", () => {
    const signedDocument = { ...buildUblDocument(makeInvoice()), marker: "signed" };
    const file = buildUblFile(makeInvoice(), "json", { signedDocument });
    assert.equal(file.fileName, "INV-0001-signed.json");
    assert.equal(JSON.parse(file.content).marker, "signed");
  });

  it("rejects unknown formats with a 400", () => {
    assert.throws(() => buildUblFile(makeInvoice(), "pdf"), { status: 400 });
  });
});

describe("shipping recipient TIN", () => {
  const ids = (ship) => (deliveryIdentification(ship).PartyIdentification || []).map((p) => [p.ID[0].schemeID, p.ID[0]._]);
  it("sends the TIN that was entered", () => {
    assert.deepEqual(ids({ recipient_tin: "C1234567890", recipient_brn: "201901000003" }), [["TIN", "C1234567890"], ["BRN", "201901000003"]]);
  });
  it("never sends NA as the TIN", () => {
    // Malaysian with an IC: LHDN's general TIN with that IC.
    assert.deepEqual(ids({ recipient_brn: "040821-10-0604" }), [["TIN", "EI00000000010"], ["NRIC", "040821100604"]]);
    // Foreign: the foreign recipient's general TIN.
    assert.deepEqual(ids({ country_code: "SGP", recipient_brn: "K1234567" }), [["TIN", "EI00000000020"], ["PASSPORT", "K1234567"]]);
    // Nothing known: left out (optional for a shipping recipient).
    assert.deepEqual(ids({ recipient_name: "John" }), []);
  });
});

describe("shipping recipient without a TIN or ID", () => {
  it("is not sent: LHDN cannot read a DeliveryParty without PartyIdentification", () => {
    const base = makeInvoice();
    const inv = buildUblDocument({ ...base, shipping: { recipient_name: "John", add_line1: "Bandar Country Home", city: "Kuala Lumpur", state: "14", postcode: "52000", country_code: "MYS", shipment_id: "SHP-1", freight_charge_amount: 0 } }).Invoice[0];
    assert.equal(inv.Delivery[0].DeliveryParty, undefined);
    assert.equal(inv.Delivery[0].Shipment[0].ID[0]._, "SHP-1");
    const none = buildUblDocument({ ...base, shipping: { recipient_name: "John", add_line1: "x", country_code: "MYS" } }).Invoice[0];
    assert.equal(none.Delivery, undefined);
    const withIc = buildUblDocument({ ...base, shipping: { recipient_name: "John", recipient_brn: "040821100604", add_line1: "x", country_code: "MYS" } }).Invoice[0];
    assert.equal(withIc.Delivery[0].DeliveryParty[0].PartyIdentification[0].ID[0]._, "EI00000000010");
  });
});
