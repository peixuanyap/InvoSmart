/**
 * adjustmentRules.js — limits on credit, debit and refund notes.
 *
 * A note corrects an e-Invoice that LHDN has already validated:
 *   - credit note (02 / self-billed 12) lowers the amount owed,
 *   - debit note (03 / 13) raises it,
 *   - refund note (04 / 14) returns money already paid.
 *
 * Rules checked before a note is sent for approval:
 *   1. The original e-Invoice must be validated by LHDN (it needs a UUID to
 *      reference, and an unvalidated document is corrected by editing it).
 *   2. Credit and refund notes together cannot take back more than the
 *      original is worth, counting every earlier note on it (debit notes add
 *      to what can be taken back). Cancelled, rejected and draft notes do not
 *      count.
 *   3. A note must be for more than zero.
 */

import pool from "../config/db.js";

const DECREASE = new Set(["02", "04", "12", "14"]); // credit, refund
const INCREASE = new Set(["03", "13"]); // debit
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const rm = (n) => `RM ${round2(n).toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Finds the original e-Invoice a note refers to, by id or by LHDN UUID. */
const findOriginal = async (body, companyId) => {
  if (body.originalInvoiceId) {
    const { rows } = await pool.query(
      `SELECT id, invoice_number, status, total_payable_amount, currency_code
         FROM invoices WHERE id = $1 AND company_id = $2`,
      [parseInt(body.originalInvoiceId), companyId],
    );
    return rows[0] || null;
  }
  if (body.originalInvoiceUuid) {
    const { rows } = await pool.query(
      `SELECT id, invoice_number, status, total_payable_amount, currency_code
         FROM invoices WHERE lhdn_uuid = $1 AND company_id = $2`,
      [String(body.originalInvoiceUuid), companyId],
    );
    return rows[0] || null;
  }
  return null;
};

/**
 * @param {object} body       the note as sent by the form, already recalculated
 * @param {number} companyId
 * @param {number} [excludeId] the note itself, when it is being edited
 * @returns {Promise<string|null>} why the note is not allowed, or null
 */
export const checkAdjustmentAmount = async (body, companyId, excludeId = null) => {
  const typeCode = String(body.typeCode || "");
  const amount = round2(body.totalPayableAmount);
  if (!(amount > 0)) return "A credit, debit or refund note must be for more than RM 0.00";

  const original = await findOriginal(body, companyId);
  // An original issued outside InvoSmart (referenced only by its UUID) cannot
  // be checked here; LHDN checks the reference itself.
  if (!original) return null;

  if (original.status !== "validated")
    return `Invoice ${original.invoice_number} has not been validated by LHDN yet. ` +
      "Edit the invoice itself instead of issuing a note.";

  if (!DECREASE.has(typeCode)) return null; // a debit note may raise the amount freely

  const { rows } = await pool.query(
    `SELECT type_code, COALESCE(SUM(total_payable_amount), 0) AS total
       FROM invoices
      WHERE company_id = $1
        AND original_invoice_id = $2
        AND status NOT IN ('draft', 'rejected', 'cancelled')
        AND ($3::int IS NULL OR id <> $3)
      GROUP BY type_code`,
    [companyId, original.id, excludeId],
  );
  let decreased = 0;
  let increased = 0;
  for (const r of rows) {
    if (DECREASE.has(r.type_code)) decreased += Number(r.total);
    if (INCREASE.has(r.type_code)) increased += Number(r.total);
  }
  const remaining = round2(Number(original.total_payable_amount) + increased - decreased);
  if (amount > remaining + 0.005) {
    const what = typeCode === "04" || typeCode === "14" ? "refund" : "credit";
    return remaining <= 0
      ? `Invoice ${original.invoice_number} has already been fully credited or refunded.`
      : `This ${what} note is ${rm(amount)}, but only ${rm(remaining)} of invoice ` +
        `${original.invoice_number} is left to credit or refund ` +
        `(${rm(original.total_payable_amount)} invoiced` +
        (increased ? `, ${rm(increased)} added by debit notes` : "") +
        (decreased ? `, ${rm(decreased)} already credited or refunded` : "") + ").";
  }
  return null;
};

/** What is left to credit or refund on an original (for the form to show). */
export const remainingOnOriginal = async (originalId, companyId) => {
  const { rows: orig } = await pool.query(
    `SELECT total_payable_amount FROM invoices WHERE id = $1 AND company_id = $2`,
    [originalId, companyId],
  );
  if (!orig[0]) return null;
  const { rows } = await pool.query(
    `SELECT type_code, COALESCE(SUM(total_payable_amount), 0) AS total
       FROM invoices
      WHERE company_id = $1 AND original_invoice_id = $2
        AND status NOT IN ('draft', 'rejected', 'cancelled')
      GROUP BY type_code`,
    [companyId, originalId],
  );
  let left = Number(orig[0].total_payable_amount);
  for (const r of rows) {
    if (DECREASE.has(r.type_code)) left -= Number(r.total);
    if (INCREASE.has(r.type_code)) left += Number(r.total);
  }
  return round2(left);
};
