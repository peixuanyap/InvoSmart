// Received e-Invoices (documents suppliers issued to this company).
//  - Which company a document belongs to: LHDN's Get Recent Documents answers
//    for the taxpayer whose token made the call (each company signs in with
//    its own client ID). Its list spells TINs with capitals (buyerTIN,
//    supplierTIN) and does not always carry the buyer's TIN.
//  - The company is told once when a document arrives, and when the supplier
//    cancels it.
//  - The details page reads the supplier's document (Get Document, raw),
//    fetched from LHDN once and kept.
import { describe, it, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import axios from "axios";

process.env.CREDENTIALS_KEY ||= "test-credentials-key-for-received";

const { default: pool } = await import("../src/config/db.js");
const { encryptSecret } = await import("../src/services/lhdnCredentials.js");
const { runAsCompany, clearTokenCache, buildUblJson } = await import("../src/services/lhdnService.js");
const { syncReceivedDocumentsFor } = await import("../src/jobs/lhdnStatusSync.js");
const { summarizeUblJson, documentFormat, validationLink } = await import("../src/services/receivedDocumentView.js");
const { getReceived, downloadReceived } = await import("../src/controllers/receivedDocumentController.js");
const { makeInvoice } = await import("./fixtures/invoice.js");

const TINS = { 1: "IG51795819080", 2: "C25845632020" };
const credentials = (companyId) => ({
  rows: [{ environment: "sandbox", client_id: `client-${companyId}`, client_secret1_enc: encryptSecret("s") }],
});

/**
 * A stand-in database. `existing` maps uuid → status already stored, so the
 * upsert can say whether the row is new. Records what is saved and notified.
 */
const setup = (docs, { existing = {} } = {}) => {
  const saved = [];
  const notified = [];
  mock.method(pool, "query", async (sql, params = []) => {
    if (/company_lhdn_credentials/.test(sql)) return credentials(params[0]);
    if (/FROM companies WHERE id/.test(sql)) return { rows: [{ tin: TINS[params[0]] }] };
    if (/INSERT INTO received_documents/.test(sql)) {
      const [companyId, uuid, , internalId, typeName, supplierName, supplierTin, total, , , status] = params;
      saved.push({ companyId, uuid, total, supplierTin });
      const had = uuid in existing;
      return { rows: [{ uuid, internal_id: internalId, type_name: typeName, supplier_name: supplierName, total, status,
                        existed: had, old_status: had ? existing[uuid] : null }] };
    }
    if (/FROM users u/.test(sql)) return { rows: [{ id: 10 }, { id: 11 }] };
    if (/INSERT INTO notifications/.test(sql)) {
      notified.push({ type: params[2], title: params[3], body: params[4], link: params[5] });
      return { rowCount: 2 };
    }
    return { rows: [] };
  });
  mock.method(axios, "post", async () => ({ data: { access_token: "t", expires_in: 3600 } }));
  mock.method(axios, "get", async () => ({ data: { result: docs, metadata: { totalPages: 1 } } }));
  return { saved, notified };
};

// What LHDN actually sent for INV-202611-0005 (field names from the log).
const lhdnRow = (over = {}) => ({
  uuid: "41BC2NQD8GFADZDJ152QFV8M10", internalId: "INV-202611-0005", typeName: "Invoice", status: "Valid",
  supplierTIN: "IG51795819080", supplierName: "Yap Trading", issuerTIN: "IG51795819080",
  buyerTIN: "IG51795819080", receiverID: "IG51795819080", total: 1060, ...over,
});

describe("received documents: which company", () => {
  afterEach(() => { mock.restoreAll(); clearTokenCache(); });

  it("keeps a document without a buyer TIN for the company that fetched it", async () => {
    const { saved } = setup([{ uuid: "U1", status: "Valid", totalPayableAmount: 106 }]);
    assert.equal(await runAsCompany(1, () => syncReceivedDocumentsFor(1)), 1);
    assert.deepEqual(saved, [{ companyId: 1, uuid: "U1", total: 106, supplierTin: null }]);
  });

  it("reads LHDN's capitalised fields: supplierTIN, buyerTIN, total", async () => {
    const { saved } = setup([lhdnRow()]);
    assert.equal(await runAsCompany(1, () => syncReceivedDocumentsFor(1)), 1);
    assert.deepEqual(saved[0], { companyId: 1, uuid: "41BC2NQD8GFADZDJ152QFV8M10", total: 1060, supplierTin: "IG51795819080" });
  });

  it("files it under the company whose credentials fetched it, not another", async () => {
    const { saved } = setup([{ uuid: "U2", status: "Valid", buyerTIN: TINS[2] }]);
    assert.equal(await runAsCompany(2, () => syncReceivedDocumentsFor(2)), 1);
    assert.equal(saved[0].companyId, 2);
  });

  it("leaves out a document whose buyer TIN is another company's", async () => {
    const warn = mock.method(console, "warn", () => {});
    const { saved } = setup([{ uuid: "U3", status: "Valid", buyerTIN: "C99999999990" }, { uuid: "U4", status: "Valid", buyerTIN: TINS[1].toLowerCase() }]);
    assert.equal(await runAsCompany(1, () => syncReceivedDocumentsFor(1)), 1);
    assert.deepEqual(saved.map((s) => s.uuid), ["U4"]);
    assert.match(warn.mock.calls[0].arguments[0], /U3 skipped: buyer TIN C99999999990/);
  });
});

describe("received documents: notifications", () => {
  afterEach(() => { mock.restoreAll(); clearTokenCache(); });

  it("tells the company when a new e-Invoice arrives, with a link to it", async () => {
    const { notified } = setup([lhdnRow()]);
    await runAsCompany(1, () => syncReceivedDocumentsFor(1));
    assert.equal(notified.length, 1);
    assert.equal(notified[0].type, "document_received");
    assert.equal(notified[0].title, "New invoice from Yap Trading");
    assert.match(notified[0].body, /^INV-202611-0005, RM 1,060\.00\. Review it/);
    assert.equal(notified[0].link, "/received/41BC2NQD8GFADZDJ152QFV8M10");
  });

  it("says nothing the next time the same document is seen", async () => {
    const { notified } = setup([lhdnRow()], { existing: { "41BC2NQD8GFADZDJ152QFV8M10": "Valid" } });
    await runAsCompany(1, () => syncReceivedDocumentsFor(1));
    assert.equal(notified.length, 0);
  });

  it("tells the company once when the supplier cancels it", async () => {
    const doc = lhdnRow({ status: "Cancelled", documentStatusReason: "Wrong amount" });
    let r = setup([doc], { existing: { [doc.uuid]: "Valid" } });
    await runAsCompany(1, () => syncReceivedDocumentsFor(1));
    assert.equal(r.notified.length, 1);
    assert.equal(r.notified[0].type, "received_cancelled");
    assert.match(r.notified[0].title, /Yap Trading cancelled INV-202611-0005/);
    assert.equal(r.notified[0].body, "Reason: Wrong amount");
    mock.restoreAll(); clearTokenCache();

    r = setup([doc], { existing: { [doc.uuid]: "Cancelled" } });
    await runAsCompany(1, () => syncReceivedDocumentsFor(1));
    assert.equal(r.notified.length, 0);
  });
});

describe("reading the supplier's document", () => {
  const ubl = JSON.stringify(buildUblJson(makeInvoice()));

  it("lays out the parties, lines, taxes and totals", () => {
    const s = summarizeUblJson(ubl);
    assert.equal(s.number, "INV-0001");
    assert.equal(s.typeName, "Invoice");
    assert.equal(s.supplier.name, "InvoSmart Test Sdn Bhd");
    assert.equal(s.supplier.tin, "C25845632020");
    assert.equal(s.supplier.registration, "202001234567");
    assert.equal(s.supplier.sst, "A01-2301-32000060");
    assert.match(s.supplier.address, /Lot 66, Bangunan Merdeka, Persiaran Jaya, 50480 Kuala Lumpur/);
    assert.equal(s.buyer.name, "Buyer Trading Sdn Bhd");
    assert.equal(s.lines.length, 2);
    assert.deepEqual(
      { d: s.lines[0].description, q: s.lines[0].quantity, p: s.lines[0].unitPrice, t: s.lines[0].taxTypeName, r: s.lines[0].taxRate, a: s.lines[0].taxAmount, c: s.lines[0].classification },
      { d: "Laptop", q: 2, p: 1500, t: "Service tax", r: 8, a: 240, c: "022" });
    assert.equal(s.lines[1].taxTypeName, "Tax exemption");
    assert.deepEqual(s.totals, { subtotal: 3200, excludingTax: 3200, tax: 240, includingTax: 3440, discount: 0, charges: 0, rounding: 0, payable: 3440 });
  });

  it("returns nothing for XML, which is offered as a download instead", () => {
    assert.equal(summarizeUblJson("<Invoice/>"), null);
    assert.equal(documentFormat("<Invoice/>"), "xml");
    assert.equal(documentFormat(ubl), "json");
  });

  it("links to the public MyInvois page for each environment", () => {
    assert.equal(validationLink("sandbox", "U1", "L1"), "https://preprod.myinvois.hasil.gov.my/U1/share/L1");
    assert.equal(validationLink("production", "U1", "L1"), "https://myinvois.hasil.gov.my/U1/share/L1");
    assert.equal(validationLink("sandbox", "U1", null), null);
  });
});

describe("GET /api/received-documents/:uuid", () => {
  afterEach(() => { mock.restoreAll(); clearTokenCache(); });

  const row = { id: 1, company_id: 1, uuid: "U1", long_id: null, internal_id: "INV-1", status: "Valid",
                validated_at: new Date(), reject_requested_at: null, raw_document: null };
  const call = async (handler, uuid = "U1") => {
    const res = { headers: {}, statusCode: 0, body: null,
      status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; },
      setHeader(k, v) { this.headers[k] = v; }, send(b) { this.statusCode ||= 200; this.body = b; } };
    let error = null;
    await runAsCompany(1, () => handler({ user: { company_id: 1 }, params: { uuid } }, res, (e) => { error = e; }));
    if (error) throw error;
    return res;
  };
  const db = (stored) => {
    const updates = [];
    mock.method(pool, "query", async (sql, params = []) => {
      if (/company_lhdn_credentials/.test(sql)) return credentials(1);
      if (/SELECT \* FROM received_documents/.test(sql)) return { rows: stored && params[1] === stored.uuid ? [stored] : [] };
      if (/UPDATE received_documents/.test(sql)) {
        updates.push(params);
        Object.assign(stored, { raw_document: params[2], long_id: stored.long_id || params[3] });
        return { rows: [{ ...stored }] };
      }
      return { rows: [] };
    });
    return updates;
  };

  it("fetches the document from LHDN the first time, then uses the stored copy", async () => {
    const stored = { ...row };
    const updates = db(stored);
    mock.method(axios, "post", async () => ({ data: { access_token: "t", expires_in: 3600 } }));
    const get = mock.method(axios, "get", async (url) => {
      assert.match(url, /\/api\/v1\.0\/documents\/U1\/raw$/);
      return { data: { uuid: "U1", longId: "LONG1", status: "Valid", document: JSON.stringify(buildUblJson(makeInvoice())) } };
    });

    const first = await call(getReceived);
    assert.equal(first.statusCode, 200);
    assert.equal(first.body.data.format, "json");
    assert.equal(first.body.data.details.supplier.name, "InvoSmart Test Sdn Bhd");
    assert.equal(first.body.data.validation_link, "https://preprod.myinvois.hasil.gov.my/U1/share/LONG1");
    assert.equal(first.body.data.raw_document, undefined);        // not sent to the browser
    assert.equal(updates.length, 1);

    await call(getReceived);
    // Second time the document comes from the database (nothing saved again);
    // LHDN is only asked for its status, since the supplier can still cancel.
    assert.equal(updates.length, 1);
    assert.equal(get.mock.callCount(), 2);
  });

  it("after the 72 hours, opening it does not ask LHDN again", async () => {
    const stored = { ...row, validated_at: new Date(Date.now() - 80 * 3600e3), raw_document: JSON.stringify(buildUblJson(makeInvoice())) };
    db(stored);
    mock.method(axios, "post", async () => ({ data: { access_token: "t", expires_in: 3600 } }));
    const get = mock.method(axios, "get", async () => ({ data: {} }));
    await call(getReceived);
    assert.equal(get.mock.callCount(), 0);
  });

  it("a cancellation shows as soon as the document is opened", async () => {
    const stored = { ...row, raw_document: JSON.stringify(buildUblJson(makeInvoice())) };
    const updates = db(stored);
    mock.method(axios, "post", async () => ({ data: { access_token: "t", expires_in: 3600 } }));
    mock.method(axios, "get", async () => ({ data: { uuid: "U1", status: "Cancelled", document: stored.raw_document } }));
    await call(getReceived);
    assert.equal(updates.length, 1);
  });

  it("downloads JSON as XML too, and names a cancelled copy as such", async () => {
    db({ ...row, status: "Cancelled", raw_document: JSON.stringify(buildUblJson(makeInvoice())) });
    const res = { headers: {}, statusCode: 0, body: null,
      status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; },
      setHeader(k, v) { this.headers[k] = v; }, send(b) { this.statusCode ||= 200; this.body = b; } };
    await runAsCompany(1, () => downloadReceived({ user: { company_id: 1 }, params: { uuid: "U1" }, query: { format: "xml" } }, res, (e) => { throw e; }));
    assert.match(res.headers["Content-Disposition"], /filename="INV-1_CANCELLED\.xml"/);
    assert.match(res.body, /^<\?xml[\s\S]*<cbc:ID>INV-0001<\/cbc:ID>/);
  });

  it("downloads the document as the supplier submitted it", async () => {
    db({ ...row, raw_document: JSON.stringify(buildUblJson(makeInvoice())) });
    const res = await call(downloadReceived);
    assert.match(res.headers["Content-Disposition"], /filename="INV-1\.json"/);
    assert.equal(JSON.parse(res.body).Invoice[0].ID[0]._, "INV-0001");
  });

  it("is not found for another company's document", async () => {
    db(null);
    const res = await call(getReceived);
    assert.equal(res.statusCode, 404);
  });
});

describe("received documents: credit, debit, refund notes and self-billed", () => {
  afterEach(() => { mock.restoreAll(); clearTokenCache(); });

  it("keeps notes like invoices, and says which kind arrived", async () => {
    const { saved, notified } = setup([lhdnRow({ uuid: "CN1", internalId: "CN-0007", typeName: "Credit Note", total: 106 })]);
    await runAsCompany(1, () => syncReceivedDocumentsFor(1));
    assert.equal(saved[0].uuid, "CN1");
    assert.equal(notified[0].title, "New credit note from Yap Trading");
  });

  it("a self-billed document comes from the buyer who issued it; this company is its supplier", async () => {
    const warn = mock.method(console, "warn", () => {});
    const { saved, notified } = setup([
      { uuid: "SB1", internalId: "SB-1", typeName: "Self-billed Invoice", status: "Valid", total: 50,
        supplierTIN: TINS[1], supplierName: "Us", buyerTIN: "C77777777770", buyerName: "Customer Bhd" },
      { uuid: "SB2", typeName: "Self-billed Invoice", status: "Valid", supplierTIN: "C99999999990", buyerTIN: TINS[1] },
    ]);
    await runAsCompany(1, () => syncReceivedDocumentsFor(1));
    assert.deepEqual(saved.map((s) => [s.uuid, s.supplierTin]), [["SB1", "C77777777770"]]);
    assert.equal(notified[0].title, "New self-billed invoice from Customer Bhd");
    assert.match(warn.mock.calls[0].arguments[0], /SB2 skipped: supplier TIN C99999999990/);
  });

  it("reads the original document a note refers to", () => {
    const s = summarizeUblJson(JSON.stringify(buildUblJson(makeInvoice({ type_code: "02", original_invoice_number: "INV-0001", original_invoice_uuid: "ABC" }))));
    assert.equal(s.typeName, "Credit note");
    assert.equal(s.reference, "INV-0001");
  });
});
