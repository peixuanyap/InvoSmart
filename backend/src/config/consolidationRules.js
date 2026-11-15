// backend/src/config/consolidationRules.js
// ─────────────────────────────────────────────────────────────────────────────
// LHDN rules for consolidated e-Invoices, kept in one place so they can be
// updated when the guideline changes. Source for every rule below:
//   IRBM e-Invoice Specific Guideline v4.9 (7 Sep 2026)
//   https://www.hasil.gov.my/wp-content/uploads/IRBM-e-Invoice-Specific-Guideline.pdf
// ─────────────────────────────────────────────────────────────────────────────

/** §3.6.2: submit within 7 calendar days after the month end. */
export const DEADLINE_DAY = 7;

/**
 * Table 3.6 "All industries": any single transaction above RM10,000 needs its
 * own e-Invoice (effective 1 January 2026).
 */
export const SINGLE_TRANSACTION_LIMIT = 10000;

/** SDK classification code 004 = "Consolidated e-Invoice". */
export const CONSOLIDATED_CLASSIFICATION = '004';

/** Table 3.5 / 3.4: the reserved General Public party. */
export const GENERAL_PUBLIC = {
  name: 'General Public',
  tin: 'EI00000000010',
};

/** Batch types and the document type each one produces. */
export const BATCH_TYPES = {
  public_sales: { typeCode: '01', label: 'Sales to the public' },
  individual_payments: { typeCode: '11', label: 'Payments to individuals' },
};

/**
 * §3.6.5: consolidation does not apply to self-billed e-Invoices except for
 * these four cases.
 */
export const SELF_BILLED_CONSOLIDATION_REASONS = {
  individual_not_in_business: 'Payments to individuals not conducting a business',
  interest_to_public: 'Interest paid to the public at large',
  insurance_payout: 'Insurance claims, compensation or benefits paid to individuals or government bodies',
  overseas_branch: 'Self-billed transactions with overseas branches or offices',
};

/**
 * Table 3.6: activities that may not consolidate, as MSIC 2008 code prefixes.
 * Luxury goods and jewellery are deliberately absent — the guideline says
 * consolidation is still allowed for them "until further notice".
 */
export const EXCLUDED_ACTIVITIES = [
  { key: 'automotive', label: 'Sale of motor vehicles', msic: ['45101', '45102', '45103', '45104', '45105', '45106', '45109', '45401'] },
  { key: 'aviation', label: 'Sale of flight tickets and private charters', msic: ['51101', '51102', '51103'] },
  { key: 'construction', label: 'Construction contracts', msic: ['41', '42', '43'] },
  { key: 'gaming', label: 'Licensed betting and gaming pay-outs', msic: ['92000'] },
  { key: 'electricity', label: 'Distribution, supply or sale of electricity', msic: ['35101', '35102'] },
  { key: 'telecom', label: 'Telecommunications (postpaid, internet subscriptions, devices)', msic: ['61'] },
];

/** LHDN tax type codes (SDK code list). */
export const TAX_TYPES = new Set(['01', '02', '03', '04', '05', '06', 'E']);

/** Tax types that carry no tax amount. */
export const NO_TAX_TYPES = new Set(['06', 'E']);
