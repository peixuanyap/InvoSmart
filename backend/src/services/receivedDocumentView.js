// backend/src/services/receivedDocumentView.js
// ─────────────────────────────────────────────────────────────────────────────
// What the buyer sees when opening a received e-Invoice.
//
// MyInvois "Get Document" (GET /api/v1.0/documents/{uuid}/raw) returns the
// document exactly as the supplier submitted it, as a string in `document`:
// UBL 2.1 in JSON (what InvoSmart sends) or XML (some other systems). The
// buyer may fetch it once it is Valid or Cancelled
// (sdk.myinvois.hasil.gov.my/einvoicingapi/07-get-document). LHDN asks
// systems to keep their own copy rather than fetch it again, so it is stored
// with the received document and read from there afterwards.
// ─────────────────────────────────────────────────────────────────────────────

/** First value at a UBL JSON path: v(node, 'Party', 'PartyLegalEntity', 'RegistrationName'). */
const node = (n, ...path) => {
  let cur = n;
  for (const key of path) {
    if (cur == null) return undefined;
    cur = Array.isArray(cur) ? cur[0] : cur;
    cur = cur?.[key];
  }
  return Array.isArray(cur) ? cur[0] : cur;
};
const text = (n, ...path) => {
  const x = node(n, ...path);
  if (x == null) return null;
  const s = typeof x === 'object' ? x._ : x;
  return s === undefined || s === null || String(s).trim() === '' ? null : String(s).trim();
};
const num = (n, ...path) => {
  const s = text(n, ...path);
  const v = s == null ? NaN : Number(s);
  return Number.isFinite(v) ? v : null;
};
const all = (n, key) => {
  const x = Array.isArray(n) ? n[0] : n;
  return Array.isArray(x?.[key]) ? x[key] : [];
};

export const TAX_TYPES = {
  '01': 'Sales tax', '02': 'Service tax', '03': 'Tourism tax', '04': 'High-value goods tax',
  '05': 'Sales tax on low-value goods', '06': 'Not applicable', E: 'Tax exemption',
};
export const DOCUMENT_TYPES = {
  '01': 'Invoice', '02': 'Credit note', '03': 'Debit note', '04': 'Refund note',
  '11': 'Self-billed invoice', '12': 'Self-billed credit note', '13': 'Self-billed debit note', '14': 'Self-billed refund note',
};

/** A party (supplier or buyer): name, IDs, address, contact. */
const party = (p) => {
  if (!p) return null;
  const ids = {};
  for (const pid of all(p, 'PartyIdentification')) {
    const id = node(pid, 'ID');
    const scheme = id?.schemeID;
    const value = text(pid, 'ID');
    if (scheme && value && value !== 'NA') ids[scheme] = value;
  }
  const addr = node(p, 'PostalAddress');
  const lines = all(addr, 'AddressLine').map((l) => text(l, 'Line')).filter(Boolean);
  const address = [
    ...lines,
    [text(addr, 'PostalZone'), text(addr, 'CityName')].filter(Boolean).join(' '),
  ].filter(Boolean).join(', ');
  return {
    name: text(p, 'PartyLegalEntity', 'RegistrationName'),
    tin: ids.TIN || null,
    registration: ids.BRN || ids.NRIC || ids.PASSPORT || ids.ARMY || null,
    registrationType: ids.BRN ? 'BRN' : ids.NRIC ? 'NRIC' : ids.PASSPORT ? 'Passport' : ids.ARMY ? 'Army' : null,
    sst: ids.SST || null,
    address: address || null,
    phone: text(p, 'Contact', 'Telephone'),
    email: text(p, 'Contact', 'ElectronicMail'),
    msic: text(p, 'IndustryClassificationCode'),
    activity: node(p, 'IndustryClassificationCode')?.name || null,
  };
};

/** One invoice line. */
const line = (l) => {
  const sub = node(l, 'TaxTotal', 'TaxSubtotal');
  const taxType = text(sub, 'TaxCategory', 'ID');
  const classes = all(node(l, 'Item'), 'CommodityClassification')
    .map((c) => ({ code: text(c, 'ItemClassificationCode'), list: node(c, 'ItemClassificationCode')?.listID }))
    .filter((c) => c.code && c.list === 'CLASS');
  return {
    no: text(l, 'ID'),
    description: text(l, 'Item', 'Description'),
    classification: classes.map((c) => c.code).join(', ') || null,
    quantity: num(l, 'InvoicedQuantity'),
    unit: node(l, 'InvoicedQuantity')?.unitCode || null,
    unitPrice: num(l, 'Price', 'PriceAmount'),
    discount: num(l, 'AllowanceCharge', 'Amount'),
    subtotal: num(l, 'LineExtensionAmount'),
    taxType,
    taxTypeName: TAX_TYPES[taxType] || taxType || null,
    taxRate: num(sub, 'Percent'),
    taxAmount: num(l, 'TaxTotal', 'TaxAmount'),
  };
};

/**
 * The parts of a UBL JSON document the details page shows. Returns null when
 * the string is not UBL JSON (e.g. the supplier submitted XML).
 */
export const summarizeUblJson = (documentString) => {
  let doc;
  try {
    doc = typeof documentString === 'string' ? JSON.parse(documentString) : documentString;
  } catch {
    return null;
  }
  const rootKey = ['Invoice', 'CreditNote', 'DebitNote'].find((k) => doc?.[k]);
  const inv = rootKey && node(doc, rootKey);
  if (!inv) return null;
  const typeCode = text(inv, 'InvoiceTypeCode');
  const totals = node(inv, 'LegalMonetaryTotal');
  return {
    number: text(inv, 'ID'),
    typeCode,
    typeName: DOCUMENT_TYPES[typeCode] || null,
    issueDate: text(inv, 'IssueDate'),
    issueTime: text(inv, 'IssueTime'),
    currency: text(inv, 'DocumentCurrencyCode') || 'MYR',
    exchangeRate: num(inv, 'TaxExchangeRate', 'CalculationRate'),
    reference: text(inv, 'BillingReference', 'InvoiceDocumentReference', 'ID'),
    supplier: party(node(inv, 'AccountingSupplierParty', 'Party')),
    buyer: party(node(inv, 'AccountingCustomerParty', 'Party')),
    lines: all(inv, 'InvoiceLine').map(line),
    taxes: all(node(inv, 'TaxTotal'), 'TaxSubtotal').map((s) => {
      const t = text(s, 'TaxCategory', 'ID');
      return { type: t, name: TAX_TYPES[t] || t, taxable: num(s, 'TaxableAmount'), amount: num(s, 'TaxAmount') };
    }),
    totals: {
      subtotal: num(totals, 'LineExtensionAmount'),
      excludingTax: num(totals, 'TaxExclusiveAmount'),
      tax: num(inv, 'TaxTotal', 'TaxAmount'),
      includingTax: num(totals, 'TaxInclusiveAmount'),
      discount: num(totals, 'AllowanceTotalAmount'),
      charges: num(totals, 'ChargeTotalAmount'),
      rounding: num(totals, 'PayableRoundingAmount'),
      payable: num(totals, 'PayableAmount'),
    },
    paymentMode: text(inv, 'PaymentMeans', 'PaymentMeansCode'),
    paymentTerms: text(inv, 'PaymentTerms', 'Note'),
    signed: Boolean(node(inv, 'UBLExtensions') || node(inv, 'Signature')),
  };
};

/** 'json' | 'xml' for a stored document string. */
export const documentFormat = (s) => (/^\s*</.test(String(s || '')) ? 'xml' : 'json');

/** The public MyInvois page for a document (what the QR code on a printout opens). */
export const validationLink = (environment, uuid, longId) => {
  if (!uuid || !longId) return null;
  const portal = environment === 'production'
    ? 'https://myinvois.hasil.gov.my'
    : 'https://preprod.myinvois.hasil.gov.my';
  return `${portal}/${encodeURIComponent(uuid)}/share/${encodeURIComponent(longId)}`;
};
