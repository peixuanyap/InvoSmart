// backend/src/config/selfBilledRules.js
// ─────────────────────────────────────────────────────────────────────────────
// When the BUYER must issue the e-Invoice on the seller's behalf.
// Source: IRBM e-Invoice Specific Guideline v4.9 (7 Sep 2026), §8.3.
// The keys are stored in invoices.self_billed_reason and mirrored in the
// frontend's core/lhdn/self-billed-reasons.json.
// ─────────────────────────────────────────────────────────────────────────────

export const SELF_BILLED_REASONS = {
  agent_commission: 'Payments to agents, dealers or distributors',
  foreign_supplier: 'Goods or services from a foreign supplier',
  profit_distribution: 'Profit distribution (e.g. dividends)',
  ecommerce: 'E-commerce payouts to sellers or service providers',
  betting_winnings: 'Pay-outs to betting and gaming winners',
  individual: 'Purchases from an individual not conducting a business',
  interest: 'Interest payments',
  insurance: 'Insurance claims, compensation or benefits',
  capital_return: 'Capital reduction, share redemption, buyback or liquidation proceeds',
};
