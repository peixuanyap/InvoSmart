// backend/src/services/ublBuilder.js
// ─────────────────────────────────────────────────────────────────────────────
// LHDN MyInvois UBL 2.1 Document Builder
//
// Single source of truth for e-Invoice document generation. Builds ONE canonical
// tree (LHDN's JSON shape) and serialises it to either JSON or XML, so both
// formats can never drift apart.
//
// Supported scenarios (driven by invoice.type_code / flags):
//   01  Invoice              (individual, multi-line, or consolidated)
//   02  Credit Note          03  Debit Note          04  Refund Note
//   11  Self-Billed Invoice  12  SB Credit Note
//   13  SB Debit Note        14  SB Refund Note
//
// The canonical tree follows the LHDN JSON convention:
//   • Every element is an ARRAY of objects.
//   • A leaf element carries its value under the "_" key, plus any attributes.
//   • A branch element has no "_" key, only nested element keys.
// That single rule is what lets jsonToXml() pick cbc: (leaf) vs cac: (branch).
// ─────────────────────────────────────────────────────────────────────────────

// ── Scenario constants ───────────────────────────────────────────────────────
import { malaysiaDay, lhdnIssueDateTime } from './malaysiaTime.js';
import { normalizeIdNumber } from './lhdnValidation.js';

const ADJUSTMENT_TYPES = ['02', '03', '04', '12', '13', '14'];
const SELF_BILLED_TYPES = ['11', '12', '13', '14'];

/** LHDN's reserved TIN for consolidated (general public) e-Invoices. */
const GENERAL_PUBLIC_TIN = 'EI00000000010';
const GENERAL_PUBLIC_NAME = 'General Public';

export const isAdjustmentType = (code) => ADJUSTMENT_TYPES.includes(code);
export const isSelfBilledType = (code) => SELF_BILLED_TYPES.includes(code);

// ── Small value helpers ──────────────────────────────────────────────────────
const num = (v, dp = 2) => Number(Number(v ?? 0).toFixed(dp));
const str = (v, fallback = '') => (v === null || v === undefined ? fallback : String(v));

/** Leaf element: { _: value, ...attrs } wrapped in an array. */
const leaf = (value, attrs = {}) => [{ _: value, ...attrs }];

/** Drop keys whose value is undefined / null / empty array, recursively. */
const prune = (obj) => {
  if (Array.isArray(obj)) {
    const arr = obj.map(prune).filter((v) => v !== undefined);
    return arr.length ? arr : undefined;
  }
  if (obj && typeof obj === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      const p = prune(v);
      if (p !== undefined) out[k] = p;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return obj === null || obj === undefined ? undefined : obj;
};

/**
 * Phone → digits only (a leading + is preserved).
 *
 * LHDN rejects spaces, hyphens and brackets in contact numbers
 * (errors CF401 / CF403 / CF410), but users reasonably type "012-345 6789".
 * Normalising here means the form can stay human-friendly while the document
 * that reaches MyInvois is always clean.
 */
const toPhone = (v) => {
  const s = String(v ?? '').trim();
  if (!s || s.toUpperCase() === 'NA') return 'NA';
  const digits = s.replace(/[^\d+]/g, '');
  // Keep only a leading +, never an embedded one.
  return digits.replace(/(?!^)\+/g, '') || 'NA';
};

/** DATE → 'YYYY-MM-DD'. Accepts Date objects or ISO strings. */
// A DATE column as the Malaysian day it holds, whatever the server's timezone
// (a Date read at local midnight in Malaysia used to come out a day early).
const toDate = (v) => malaysiaDay(v) || undefined;

/** TIME → 'HH:MM:SSZ' as required by LHDN. */
const toTime = (v) => {
  if (!v) return '00:00:00Z';
  if (v instanceof Date) return v.toISOString().slice(11, 19) + 'Z';
  const s = String(v);
  const m = s.match(/(\d{2}:\d{2}:\d{2})/);
  return (m ? m[1] : '00:00:00') + 'Z';
};

// ─────────────────────────────────────────────────────────────────────────────
// Party normalisation
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Flattens the company (comp_*) or client (client_*) column prefixes coming out
 * of getInvoiceByIdService into one neutral party shape.
 */
const partyFromPrefix = (invoice, p) => ({
  name: invoice[`${p}_name`],
  tin: invoice[`${p}_tin`],
  regType: invoice[`${p}_reg_type`],
  regNo: invoice[`${p}_reg_no`],
  sst: invoice[`${p}_sst`],
  ttx: invoice[`${p}_ttx`],
  msicCode: invoice[`${p}_msic_code`],
  msicName: invoice[`${p}_msic_description`],
  certEx: invoice[`${p}_certex`],
  phone: invoice[`${p}_phone`],
  email: invoice[`${p}_email`],
  add1: invoice[`${p}_add1`],
  add2: invoice[`${p}_add2`],
  add3: invoice[`${p}_add3`],
  city: invoice[`${p}_city`],
  state: invoice[`${p}_state`],
  postcode: invoice[`${p}_postcode`],
  country: invoice[`${p}_country`],
});

/**
 * The General Public party: the buyer on a consolidated e-Invoice (Specific
 * Guideline Table 3.5) and the supplier on a consolidated self-billed one
 * (Table 3.4, which adds MSIC 00000 and business activity "NA"). Every other
 * field is "NA". The guideline gives the address only as "NA"; the schema
 * needs the parts, so the city is "NA", the state is 17 ("Not Applicable")
 * and the country is MYS.
 */
const generalPublicParty = () => ({
  name: GENERAL_PUBLIC_NAME,
  tin: GENERAL_PUBLIC_TIN,
  regType: 'BRN',
  regNo: 'NA',
  sst: 'NA',
  ttx: 'NA',
  msicCode: '00000',
  msicName: 'NA',
  phone: 'NA',
  email: 'NA',
  add1: 'NA',
  add2: '',
  add3: '',
  city: 'NA',
  state: '17',
  postcode: '',
  country: 'MYS',
});

/** Reserved general TINs (Specific Guideline Appendix 1). */
const FOREIGN_BUYER_TIN = 'EI00000000020';
const FOREIGN_SUPPLIER_TIN = 'EI00000000030';

/**
 * A foreign counterparty without a Malaysian TIN takes a different general
 * TIN depending on which side of the document it sits: EI00000000020 as a
 * buyer, EI00000000030 as a supplier (Table 8.3). One client record can be
 * both — a foreign customer we also buy from — so the side decides, not the
 * stored value.
 */
const sideCorrectTin = (party, category, asSupplier) => {
  const foreign = ['foreign_company', 'foreign_individual'].includes(category);
  const tin = str(party.tin).trim().toUpperCase();
  if (!foreign || (tin && tin !== FOREIGN_BUYER_TIN && tin !== FOREIGN_SUPPLIER_TIN)) {
    return party;
  }
  return { ...party, tin: asSupplier ? FOREIGN_SUPPLIER_TIN : FOREIGN_BUYER_TIN };
};

/** <cac:PostalAddress> — three address lines are always emitted, even if blank. */
const buildPostalAddress = (party) => ({
  CityName: leaf(str(party.city)),
  PostalZone: leaf(str(party.postcode)),
  CountrySubentityCode: leaf(str(party.state)),
  AddressLine: [
    { Line: leaf(str(party.add1)) },
    { Line: leaf(str(party.add2)) },
    { Line: leaf(str(party.add3)) },
  ],
  Country: [
    {
      IdentificationCode: leaf(str(party.country) || '', {
        listID: 'ISO3166-1',
        listAgencyID: '6',
      }),
    },
  ],
});

/**
 * <cac:Party>. LHDN expects all four identification schemes (TIN, BRN/NRIC/…,
 * SST, TTX) to be present; unavailable ones are sent as "NA".
 */
const buildParty = (party, { includeMsic = false } = {}) => ({
  ...(includeMsic
    ? {
        IndustryClassificationCode: leaf(str(party.msicCode) || '00000', {
          name: str(party.msicName) || 'Not Applicable',
        }),
      }
    : {}),
  PartyIdentification: [
    { ID: leaf(str(party.tin) || 'NA', { schemeID: 'TIN' }) },
    { ID: leaf(normalizeIdNumber(party.regType, str(party.regNo)) || 'NA', { schemeID: str(party.regType) || 'BRN' }) },
    { ID: leaf(str(party.sst) || 'NA', { schemeID: 'SST' }) },
    { ID: leaf(str(party.ttx) || 'NA', { schemeID: 'TTX' }) },
  ],
  PostalAddress: [buildPostalAddress(party)],
  PartyLegalEntity: [{ RegistrationName: leaf(str(party.name)) }],
  Contact: [
    {
      Telephone: leaf(toPhone(party.phone)),
      ElectronicMail: leaf(str(party.email) || 'NA'),
    },
  ],
});

/**
 * The shipping recipient's TIN and ID. LHDN rejects "NA" as a TIN, so when
 * none was entered:
 *  - a foreign recipient gets the general TIN EI00000000020;
 *  - a Malaysian one with an IC (12 digits) gets EI00000000010 with that IC
 *    (the only ID LHDN accepts with it outside consolidated e-Invoices);
 *  - otherwise nothing is returned, and the recipient is not sent at all
 *    (the shipping recipient is optional; a general TIN with ID "NA" would
 *    be rejected, and so would a recipient with no identification).
 */
export const deliveryIdentification = (ship) => {
  const tin = str(ship.recipient_tin);
  const id = str(ship.recipient_brn);
  const nric = /^\d{12}$/.test(String(id || '').replace(/-/g, '')) ? String(id).replace(/-/g, '') : null;
  const foreign = (ship.country_code || 'MYS') !== 'MYS';
  const ids = (t, idValue, scheme) => ({
    PartyIdentification: [
      { ID: leaf(t, { schemeID: 'TIN' }) },
      { ID: leaf(idValue, { schemeID: scheme }) },
    ],
  });
  if (tin) return ids(tin, id || 'NA', 'BRN');   // as entered, unchanged
  if (foreign) return ids('EI00000000020', id || 'NA', 'PASSPORT');
  if (nric) return ids('EI00000000010', nric, 'NRIC');
  return {};
};

// ─────────────────────────────────────────────────────────────────────────────
// Tax
// ─────────────────────────────────────────────────────────────────────────────

/**
 * <cac:TaxCategory>. TaxExemptionReason only appears on exempt categories at
 * LINE level — the document-level aggregate carries just ID + TaxScheme.
 */
const buildTaxCategory = (tl, { docLevel = false } = {}) => ({
  ID: leaf(str(tl.tax_type_code) || '01'),
  ...(!docLevel && tl.tax_exemption_reason
    ? { TaxExemptionReason: leaf(str(tl.tax_exemption_reason)) }
    : {}),
  TaxScheme: [
    { ID: leaf('OTH', { schemeID: 'UN/ECE 5153', schemeAgencyID: '6' }) },
  ],
});

/**
 * <cac:TaxSubtotal>. Percent and the per-unit pair (BaseUnitMeasure +
 * PerUnitAmount) are mutually exclusive — LHDN uses the latter for fixed-rate
 * taxes such as tourism tax.
 *
 * At document level the subtotal aggregates several lines that may carry
 * different rates, so no rate qualifier is emitted at all — matching LHDN's
 * published samples.
 */
const buildTaxSubtotal = (tl, cur, { docLevel = false } = {}) => {
  const perUnit = tl.per_unit_amount !== null && tl.per_unit_amount !== undefined;
  return {
    TaxableAmount: leaf(num(tl.taxable_amount), { currencyID: cur }),
    TaxAmount: leaf(num(tl.tax_amount), { currencyID: cur }),
    ...(docLevel
      ? {}
      : perUnit
        ? {
            BaseUnitMeasure: leaf(num(tl.base_unit_measure ?? 1, 4), {
              unitCode: str(tl.base_unit_code) || 'C62',
            }),
            PerUnitAmount: leaf(num(tl.per_unit_amount), { currencyID: cur }),
          }
        : { Percent: leaf(num(tl.tax_percent)) }),
    TaxCategory: [buildTaxCategory(tl, { docLevel })],
  };
};

/**
 * Document-level tax subtotals. Uses the stored invoice-level tax lines when
 * present, otherwise aggregates the line-level ones per tax type code.
 */
const buildDocTaxSubtotals = (invoice, cur) => {
  if (invoice.doc_tax_lines?.length) {
    return invoice.doc_tax_lines.map((tl) =>
      buildTaxSubtotal(tl, cur, { docLevel: true }),
    );
  }

  const map = new Map();
  for (const line of invoice.lines || []) {
    for (const tl of line.tax_lines || []) {
      const key = `${tl.tax_type_code}|${tl.tax_exemption_reason || ''}`;
      const acc = map.get(key) || {
        tax_type_code: tl.tax_type_code,
        tax_percent: tl.tax_percent,
        tax_exemption_reason: tl.tax_exemption_reason,
        taxable_amount: 0,
        tax_amount: 0,
      };
      acc.taxable_amount += Number(tl.taxable_amount || 0);
      acc.tax_amount += Number(tl.tax_amount || 0);
      map.set(key, acc);
    }
  }
  return [...map.values()].map((tl) =>
    buildTaxSubtotal(tl, cur, { docLevel: true }),
  );
};

// ─────────────────────────────────────────────────────────────────────────────
// Allowances / charges
// ─────────────────────────────────────────────────────────────────────────────

const buildAllowanceCharge = (ac, cur, { withMultiplier = false } = {}) => ({
  ChargeIndicator: leaf(Boolean(ac.charge_indicator)),
  AllowanceChargeReason: leaf(str(ac.reason)),
  ...(withMultiplier
    ? { MultiplierFactorNumeric: leaf(num(ac.multiplier_factor, 4)) }
    : {}),
  Amount: leaf(num(ac.amount), { currencyID: cur }),
});

// ─────────────────────────────────────────────────────────────────────────────
// Invoice lines
// ─────────────────────────────────────────────────────────────────────────────

const buildInvoiceLine = (line, idx, cur) => {
  const taxLines = line.tax_lines || [];
  const lineTaxTotal = taxLines.reduce((s, t) => s + Number(t.tax_amount || 0), 0);

  return {
    ID: leaf(str(line.line_number ?? idx + 1)),
    InvoicedQuantity: leaf(num(line.quantity, 4), {
      unitCode: str(line.unit_code) || 'C62',
    }),
    LineExtensionAmount: leaf(num(line.line_extension_amount), { currencyID: cur }),
    AllowanceCharge: (line.allowance_charges || []).map((ac) =>
      buildAllowanceCharge(ac, cur, { withMultiplier: true }),
    ),
    TaxTotal: [
      {
        TaxAmount: leaf(num(lineTaxTotal), { currencyID: cur }),
        TaxSubtotal: taxLines.map((tl) => buildTaxSubtotal(tl, cur)),
      },
    ],
    Item: [
      {
        Description: leaf(str(line.description)),
        OriginCountry: [
          { IdentificationCode: leaf(str(line.origin_country_code) || 'MYS') },
        ],
        CommodityClassification: [
          // PTC is optional — emitted as an empty, attributed element when unset,
          // which is what LHDN's own samples do.
          { ItemClassificationCode: leaf(str(line.ptc_code), { listID: 'PTC' }) },
          {
            ItemClassificationCode: leaf(str(line.classification_code) || '022', {
              listID: 'CLASS',
            }),
          },
        ],
      },
    ],
    Price: [{ PriceAmount: leaf(num(line.unit_price, 4), { currencyID: cur }) }],
    ItemPriceExtension: [
      { Amount: leaf(num(line.line_extension_amount), { currencyID: cur }) },
    ],
  };
};

// ─────────────────────────────────────────────────────────────────────────────
// Main builder — canonical tree
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Builds the canonical LHDN UBL 2.1 document tree from a full invoice record
 * (the shape returned by getInvoiceByIdService, including comp_* / client_*).
 *
 * @param {object} invoice full invoice record
 * @returns {object} canonical tree with _D/_A/_B namespace keys
 */
export const buildUblDocument = (invoice) => {
  const typeCode = str(invoice.type_code) || '01';
  const isAdjustment = isAdjustmentType(typeCode);
  const isSelfBilled = isSelfBilledType(typeCode);
  const isConsolidated = Boolean(invoice.is_consolidated);

  const cur = str(invoice.currency_code) || 'MYR';
  const taxCur = str(invoice.tax_currency_code) || 'MYR';
  const version = str(invoice.version) || '1.0';

  const company = partyFromPrefix(invoice, 'comp');
  // A credit/debit/refund note against a consolidated e-Invoice keeps the
  // General Public counterparty, so the client's category decides too.
  const isGeneralPublic = isConsolidated || invoice.client_category === 'general_public';
  const client = isGeneralPublic
    ? generalPublicParty()
    : sideCorrectTin(partyFromPrefix(invoice, 'client'), invoice.client_category, isSelfBilled);

  // On a self-billed document the BUYER issues it, so the roles are inverted:
  // the counterparty (client) is the supplier and our company is the customer.
  const supplier = isSelfBilled ? client : company;
  const customer = isSelfBilled ? company : client;

  const ship = invoice.shipping;
  const pay = invoice.payment;
  const docRefs = invoice.document_references || [];

  // BillingReference: the original document for CN/DN/RN, plus any stored refs.
  const billingRefs = [];
  if (isAdjustment && (invoice.original_invoice_uuid || invoice.original_invoice_number)) {
    billingRefs.push({
      InvoiceDocumentReference: [
        {
          ID: leaf(
            str(invoice.original_invoice_number) ||
              str(invoice.original_invoice_id) ||
              'NA',
          ),
          UUID: leaf(str(invoice.original_invoice_uuid) || 'NA'),
        },
      ],
    });
  }
  // Stored billing references, except on a note: its original is referenced
  // above (a note also keeps a copy here, which may be empty or out of date).
  for (const r of docRefs.filter((d) => d.ref_type === 'billing' && !isAdjustment && str(d.ref_id))) {
    billingRefs.push({
      AdditionalDocumentReference: [{ ID: leaf(str(r.ref_id)) }],
    });
  }

  // AdditionalDocumentReference: customs forms, FTA, incoterms, etc.
  // (Incoterms are added once, from the invoice itself, below.)
  const additionalRefs = docRefs
    .filter((d) => d.ref_type !== 'billing' && d.ref_type !== 'incoterms')
    .map((r) => ({
      ID: leaf(str(r.ref_id)),
      ...(r.document_type ? { DocumentType: leaf(str(r.document_type)) } : {}),
      ...(r.description ? { DocumentDescription: leaf(str(r.description)) } : {}),
    }));
  if (invoice.incoterms) additionalRefs.push({ ID: leaf(str(invoice.incoterms)) });

  const doc = {
    _D: 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2',
    _A: 'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2',
    _B: 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2',
    Invoice: [
      {
        ID: leaf(str(invoice.invoice_number)),
        // The Malaysian issue date + time as one moment, written in UTC (LHDN).
        IssueDate: leaf(lhdnIssueDateTime(invoice.issue_date, invoice.issue_time).date),
        IssueTime: leaf(lhdnIssueDateTime(invoice.issue_date, invoice.issue_time).time),
        InvoiceTypeCode: leaf(typeCode, { listVersionID: version }),
        DocumentCurrencyCode: leaf(cur),
        TaxCurrencyCode: leaf(taxCur),

        // Billing period — required on consolidated documents.
        InvoicePeriod: invoice.billing_period_start
          ? [
              {
                StartDate: leaf(toDate(invoice.billing_period_start)),
                EndDate: leaf(
                  toDate(invoice.billing_period_end || invoice.billing_period_start),
                ),
                Description: leaf(str(invoice.billing_frequency) || 'Monthly'),
              },
            ]
          : undefined,

        BillingReference: billingRefs.length ? billingRefs : undefined,
        AdditionalDocumentReference: additionalRefs.length ? additionalRefs : undefined,

        // AdditionalAccountID carries the Certified Exporter authorisation
        // number (CertEX) — only applicable to certified exporters under an FTA,
        // so it is omitted entirely when the company has none on file.
        AccountingSupplierParty: [
          {
            ...(supplier.certEx
              ? {
                  AdditionalAccountID: leaf(str(supplier.certEx), {
                    schemeAgencyName: 'CertEX',
                  }),
                }
              : {}),
            Party: [buildParty(supplier, { includeMsic: true })],
          },
        ],
        AccountingCustomerParty: [{ Party: [buildParty(customer)] }],

        // Delivery — shipping recipient and/or freight charge. The recipient
        // goes only with a TIN or an ID: LHDN cannot read a DeliveryParty
        // without PartyIdentification ("Value cannot be null").
        Delivery: ship && (deliveryIdentification(ship).PartyIdentification || ship.shipment_id || Number(ship.freight_charge_amount) > 0)
          ? [
              {
                ...(deliveryIdentification(ship).PartyIdentification
                  ? {
                DeliveryParty: [
                  {
                    ...deliveryIdentification(ship),
                    PostalAddress: [
                      buildPostalAddress({
                        add1: ship.add_line1,
                        add2: ship.add_line2,
                        add3: ship.add_line3,
                        city: ship.city,
                        state: ship.state,
                        postcode: ship.postcode,
                        country: ship.country_code || 'MYS',
                      }),
                    ],
                    PartyLegalEntity: [
                      { RegistrationName: leaf(str(ship.recipient_name)) },
                    ],
                  },
                ],
                    }
                  : {}),
                ...(ship.shipment_id || Number(ship.freight_charge_amount) > 0
                  ? {
                      Shipment: [
                        {
                          ID: leaf(str(ship.shipment_id) || 'NA'),
                          FreightAllowanceCharge: [
                            {
                              ChargeIndicator: leaf(true),
                              AllowanceChargeReason: leaf(
                                str(ship.freight_charge_reason) || 'Freight charge',
                              ),
                              Amount: leaf(num(ship.freight_charge_amount), {
                                currencyID: cur,
                              }),
                            },
                          ],
                        },
                      ],
                    }
                  : {}),
              },
            ]
          : undefined,

        PaymentMeans: pay?.payment_mode_code
          ? [
              {
                PaymentMeansCode: leaf(str(pay.payment_mode_code)),
                ...(pay.payee_account_no
                  ? {
                      PayeeFinancialAccount: [
                        { ID: leaf(str(pay.payee_account_no)) },
                      ],
                    }
                  : {}),
              },
            ]
          : undefined,

        PaymentTerms: pay?.payment_terms_note
          ? [{ Note: leaf(str(pay.payment_terms_note)) }]
          : undefined,

        PrepaidPayment:
          pay && Number(pay.prepayment_amount) > 0
            ? [
                {
                  ID: leaf(str(pay.prepayment_ref_id) || 'NA'),
                  PaidAmount: leaf(num(pay.prepayment_amount), { currencyID: cur }),
                  PaidDate: leaf(toDate(pay.prepayment_date)),
                  PaidTime: leaf(toTime(pay.prepayment_time)),
                },
              ]
            : undefined,

        AllowanceCharge: (invoice.doc_allowance_charges || []).map((ac) =>
          buildAllowanceCharge(ac, cur),
        ),

        // Only present when the document currency isn't MYR.
        TaxExchangeRate:
          cur !== taxCur
            ? [
                {
                  SourceCurrencyCode: leaf(cur),
                  TargetCurrencyCode: leaf(taxCur),
                  CalculationRate: leaf(num(invoice.currency_exchange_rate || 1, 6)),
                },
              ]
            : undefined,

        TaxTotal: [
          {
            TaxAmount: leaf(num(invoice.total_tax_amount), { currencyID: cur }),
            TaxSubtotal: buildDocTaxSubtotals(invoice, cur),
          },
        ],

        LegalMonetaryTotal: [
          {
            LineExtensionAmount: leaf(num(invoice.total_excluding_tax), { currencyID: cur }),
            TaxExclusiveAmount: leaf(num(invoice.total_excluding_tax), { currencyID: cur }),
            TaxInclusiveAmount: leaf(num(invoice.total_including_tax), { currencyID: cur }),
            AllowanceTotalAmount: leaf(num(invoice.allowance_total_amount), { currencyID: cur }),
            ChargeTotalAmount: leaf(num(invoice.charge_total_amount), { currencyID: cur }),
            PayableRoundingAmount: leaf(num(invoice.rounding_amount), { currencyID: cur }),
            PayableAmount: leaf(num(invoice.total_payable_amount), { currencyID: cur }),
          },
        ],

        InvoiceLine: (invoice.lines || []).map((l, i) => buildInvoiceLine(l, i, cur)),
      },
    ],
  };

  return prune(doc);
};

// ─────────────────────────────────────────────────────────────────────────────
// JSON serialiser
// ─────────────────────────────────────────────────────────────────────────────

/** Canonical LHDN JSON document (this is what gets submitted to MyInvois). */
export const buildUblJson = (invoice) => buildUblDocument(invoice);

/** Pretty-printed JSON string, ready to write to a .json file. */
export const buildUblJsonString = (invoice) =>
  JSON.stringify(buildUblDocument(invoice), null, 2);

// ─────────────────────────────────────────────────────────────────────────────
// XML serialiser
// ─────────────────────────────────────────────────────────────────────────────

// UBL 2.1 enforces element ORDER inside each aggregate. JS object key order is
// insertion order, which we already control above — but this table makes the
// contract explicit and keeps the XML valid even if the builder is reordered.
const XML_ORDER = {
  Invoice: [
    'ID', 'IssueDate', 'IssueTime', 'InvoiceTypeCode', 'DocumentCurrencyCode',
    'TaxCurrencyCode', 'InvoicePeriod', 'BillingReference',
    'AdditionalDocumentReference', 'Signature', 'AccountingSupplierParty',
    'AccountingCustomerParty', 'Delivery', 'PaymentMeans', 'PaymentTerms',
    'PrepaidPayment', 'AllowanceCharge', 'TaxExchangeRate', 'TaxTotal',
    'LegalMonetaryTotal', 'InvoiceLine',
  ],
  AccountingSupplierParty: ['AdditionalAccountID', 'Party'],
  AccountingCustomerParty: ['Party'],
  Party: [
    'IndustryClassificationCode', 'PartyIdentification', 'PostalAddress',
    'PartyLegalEntity', 'Contact',
  ],
  PostalAddress: [
    'CityName', 'PostalZone', 'CountrySubentityCode', 'AddressLine', 'Country',
  ],
  Delivery: ['DeliveryParty', 'Shipment'],
  DeliveryParty: ['PartyIdentification', 'PostalAddress', 'PartyLegalEntity'],
  Shipment: ['ID', 'FreightAllowanceCharge'],
  PaymentMeans: ['PaymentMeansCode', 'PayeeFinancialAccount'],
  PrepaidPayment: ['ID', 'PaidAmount', 'PaidDate', 'PaidTime'],
  AllowanceCharge: [
    'ChargeIndicator', 'AllowanceChargeReason', 'MultiplierFactorNumeric', 'Amount',
  ],
  FreightAllowanceCharge: ['ChargeIndicator', 'AllowanceChargeReason', 'Amount'],
  TaxExchangeRate: ['SourceCurrencyCode', 'TargetCurrencyCode', 'CalculationRate'],
  TaxTotal: ['TaxAmount', 'TaxSubtotal'],
  TaxSubtotal: [
    'TaxableAmount', 'TaxAmount', 'Percent', 'BaseUnitMeasure', 'PerUnitAmount',
    'TaxCategory',
  ],
  TaxCategory: ['ID', 'TaxExemptionReason', 'TaxScheme'],
  LegalMonetaryTotal: [
    'LineExtensionAmount', 'TaxExclusiveAmount', 'TaxInclusiveAmount',
    'AllowanceTotalAmount', 'ChargeTotalAmount', 'PayableRoundingAmount',
    'PayableAmount',
  ],
  InvoiceLine: [
    'ID', 'InvoicedQuantity', 'LineExtensionAmount', 'AllowanceCharge', 'TaxTotal',
    'Item', 'Price', 'ItemPriceExtension',
  ],
  Item: ['Description', 'OriginCountry', 'CommodityClassification'],
  InvoicePeriod: ['StartDate', 'EndDate', 'Description'],
  InvoiceDocumentReference: ['ID', 'UUID'],
  AdditionalDocumentReference: ['ID', 'DocumentType', 'DocumentDescription'],
};

const TEXT_ESCAPE = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
const ATTR_ESCAPE = { ...TEXT_ESCAPE, '"': '&quot;' };

/** Escape for element text content (apostrophes are legal and stay literal). */
const escText = (s) => String(s).replace(/[&<>]/g, (c) => TEXT_ESCAPE[c]);
/** Escape for a double-quoted attribute value. */
const escAttr = (s) => String(s).replace(/[&<>"]/g, (c) => ATTR_ESCAPE[c]);

/**
 * Formats a leaf value for XML. Monetary values (anything carrying currencyID)
 * are fixed to 2 decimals — JSON keeps them as plain numbers, but the XML
 * samples LHDN publishes are always 2dp.
 */
const xmlValue = (value, attrs) => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (attrs.currencyID) return value.toFixed(2);
    return String(value);
  }
  return escText(value);
};

const orderedKeys = (tag, obj) => {
  const order = XML_ORDER[tag];
  const keys = Object.keys(obj);
  if (!order) return keys;
  const known = order.filter((k) => keys.includes(k));
  const rest = keys.filter((k) => !order.includes(k));
  return [...known, ...rest];
};

/**
 * Recursively serialises one canonical element.
 * A node with a "_" key is a cbc: leaf; anything else is a cac: aggregate.
 */
const elementToXml = (tag, node, depth, forcePrefix) => {
  const pad = '\t'.repeat(depth);
  const isLeaf = Object.prototype.hasOwnProperty.call(node, '_');
  const prefix = forcePrefix ?? (isLeaf ? 'cbc' : 'cac');
  const name = prefix ? `${prefix}:${tag}` : tag;

  const attrs = Object.entries(node)
    .filter(([k]) => k !== '_' && !Array.isArray(node[k]))
    .map(([k, v]) => ` ${k}="${escAttr(v)}"`)
    .join('');

  if (isLeaf) {
    const value = xmlValue(node._, node);
    return value === ''
      ? `${pad}<${name}${attrs}/>`
      : `${pad}<${name}${attrs}>${value}</${name}>`;
  }

  const children = [];
  for (const key of orderedKeys(tag, node)) {
    const list = node[key];
    if (!Array.isArray(list)) continue;
    for (const child of list) children.push(elementToXml(key, child, depth + 1));
  }

  if (!children.length) return `${pad}<${name}${attrs}/>`;
  return `${pad}<${name}${attrs}>\n${children.join('\n')}\n${pad}</${name}>`;
};

/**
 * Converts a canonical tree (as produced by buildUblDocument) into UBL 2.1 XML.
 * The _D/_A/_B namespace keys become the root element's xmlns declarations.
 */
export const jsonToXml = (doc) => {
  const root = doc.Invoice[0];
  const ns =
    `xmlns="${doc._D}" ` +
    `xmlns:cac="${doc._A}" ` +
    `xmlns:cbc="${doc._B}"`;

  const children = [];
  for (const key of orderedKeys('Invoice', root)) {
    const list = root[key];
    if (!Array.isArray(list)) continue;
    for (const child of list) children.push(elementToXml(key, child, 1));
  }

  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    `<Invoice ${ns}>\n${children.join('\n')}\n</Invoice>`
  );
};

/** UBL 2.1 XML string, ready to write to a .xml file. */
export const buildUblXml = (invoice) => jsonToXml(buildUblDocument(invoice));

/**
 * Convenience wrapper used by the download endpoint.
 * @param {object} invoice full invoice record
 * @param {'json'|'xml'} format
 * @returns {{ content: string, mimeType: string, fileName: string }}
 */
export const buildUblFile = (invoice, format, { signedDocument = null } = {}) => {
  const fmt = String(format).toLowerCase();
  const safeNumber = str(invoice.invoice_number, 'document').replace(/[^\w.-]+/g, '_');

  // When a signed document is supplied, serve exactly those bytes: re-deriving
  // it would produce a different SigningTime and a different signature.
  if (signedDocument) {
    if (fmt === 'json') {
      return {
        content: JSON.stringify(signedDocument, null, 2),
        mimeType: 'application/json',
        fileName: `${safeNumber}-signed.json`,
      };
    }
    if (fmt === 'xml') {
      return {
        content: jsonToXml(signedDocument),
        mimeType: 'application/xml',
        fileName: `${safeNumber}-signed.xml`,
      };
    }
  }

  if (fmt === 'xml') {
    return {
      content: buildUblXml(invoice),
      mimeType: 'application/xml',
      fileName: `${safeNumber}.xml`,
    };
  }
  if (fmt === 'json') {
    return {
      content: buildUblJsonString(invoice),
      mimeType: 'application/json',
      fileName: `${safeNumber}.json`,
    };
  }
  throw Object.assign(new Error(`Unsupported format "${format}" — use json or xml`), {
    status: 400,
  });
};