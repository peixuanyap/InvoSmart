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
 *   2. Credit notes cannot take back more than the original is worth, and
 *      refund notes cannot pay back more than it is worth: each against its
 *      own earlier notes (debit notes add to both). They are counted apart,
 *      because goods returned are usually a credit note AND a refund note
 *      for the same money. Cancelled, rejected and draft notes do not count.
 *   3. A note must be for more than zero.
 */

import pool from "../config/db.js";

const DECREASE = new Set(["02", "04", "12", "14"]); // credit, refund
const CREDIT = new Set(["02", "12"]);
const REFUND = new Set(["04", "14"]);
/** The notes a note of this type is limited against: credits with credits, refunds with refunds. */
const sameKind = (typeCode) => (REFUND.has(typeCode) ? REFUND : CREDIT);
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
    `SELECT invoice_number, type_code, status, total_payable_amount AS total
       FROM invoices
      WHERE company_id = $1
        AND original_invoice_id = $2
        AND status NOT IN ('draft', 'rejected', 'cancelled')
        AND ($3::int IS NULL OR id <> $3)
      ORDER BY id`,
    [companyId, original.id, excludeId],
  );
  const kind = sameKind(typeCode);
  const what = REFUND.has(typeCode) ? "refund" : "credit";
  let decreased = 0;
  let increased = 0;
  for (const r of rows) {
    if (kind.has(r.type_code)) decreased += Number(r.total);
    if (INCREASE.has(r.type_code)) increased += Number(r.total);
  }
  const remaining = round2(Number(original.total_payable_amount) + increased - decreased);
  if (amount > remaining + 0.005) {
    // Notes not validated yet still hold their amount back: name them, so the
    // user can see which one to cancel, reject or lower.
    const STAGE = { pending: "awaiting approval", approved: "approved, not sent yet", submitted: "sent to LHDN, awaiting its verdict" };
    const open = rows.filter((r) => kind.has(r.type_code) && STAGE[r.status]);
    const held = open.length
      ? ` Notes not validated yet count too: ${open.map((r) => `${r.invoice_number} (${rm(r.total)}, ${STAGE[r.status]})`).join(", ")}.` +
        " Cancel or reject one you no longer need, or lower this note."
      : "";
    const earlier = `${rm(decreased)} already in ${what} notes`;
    return (remaining <= 0
      ? `Nothing is left to ${what} on invoice ${original.invoice_number} ` +
        `(${rm(original.total_payable_amount)} invoiced` +
        (increased ? `, ${rm(increased)} added by debit notes` : "") +
        `, ${earlier}).`
      : `This ${what} note is ${rm(amount)}, but only ${rm(remaining)} of invoice ` +
        `${original.invoice_number} is left to ${what} ` +
        `(${rm(original.total_payable_amount)} invoiced` +
        (increased ? `, ${rm(increased)} added by debit notes` : "") +
        (decreased ? `, ${earlier}` : "") + ").") + held;
  }
  return null;
};

/** What is left to credit on an original (refunds are limited apart; see checkAdjustmentAmount). */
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
    if (CREDIT.has(r.type_code)) left -= Number(r.total);
    if (INCREASE.has(r.type_code)) left += Number(r.total);
  }
  return round2(left);
};

/**
 * The notes raised against an original invoice, for its details page, and
 * what they add up to. Only notes LHDN has validated change the balance; notes
 * still on their way are listed and totalled apart, and invalid or cancelled
 * ones are listed for the record only. Drafts, and notes an approver rejected
 * before they reached LHDN, are left out. Refund notes record money paid
 * back, so they are listed but do not change the amount invoiced.
 */
export const notesOnOriginal = async (originalId, companyId) => {
  const { rows: orig } = await pool.query(
    `SELECT total_payable_amount FROM invoices WHERE id = $1 AND company_id = $2`,
    [originalId, companyId],
  );
  if (!orig[0]) return null;
  const { rows } = await pool.query(
    `SELECT id, invoice_number, type_code, status, lhdn_status, total_payable_amount,
            issue_date, validation_datetime, lhdn_cancelled_at
       FROM invoices
      WHERE company_id = $1 AND original_invoice_id = $2
        AND status <> 'draft'
        AND NOT (status = 'rejected' AND lhdn_status IS NULL)
      ORDER BY issue_date, id`,
    [companyId, originalId],
  );
  if (!rows.length) return null;
  const sum = { credited: 0, debited: 0, refunded: 0, pending_credit: 0, pending_debit: 0, pending_refund: 0 };
  const kind = (t) => (t === "04" || t === "14" ? "refund" : DECREASE.has(t) ? "credit" : "debit");
  for (const n of rows) {
    const amt = Number(n.total_payable_amount);
    const k = kind(n.type_code);
    if (n.status === "validated") sum[k === "credit" ? "credited" : k === "debit" ? "debited" : "refunded"] += amt;
    else if (["pending", "approved", "submitted"].includes(n.status)) sum[`pending_${k}`] += amt;
  }
  for (const k of Object.keys(sum)) sum[k] = round2(sum[k]);
  return {
    notes: rows.map((n) => ({ ...n, kind: kind(n.type_code), total_payable_amount: Number(n.total_payable_amount) })),
    original: Number(orig[0].total_payable_amount),
    ...sum,
    balance: round2(Number(orig[0].total_payable_amount) - sum.credited + sum.debited),
  };
};
