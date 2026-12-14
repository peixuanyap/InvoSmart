/**
 * approvalRules.js — who may approve what, and when a document may move on.
 *
 * Two controls on the approval workflow:
 *
 * 1. Separation of duties. The person who created a document cannot approve
 *    it; someone else with approval rights must. The only exception is a
 *    company where nobody else can approve (a one-person business): there the
 *    creator's own approval is the only one possible, so it is allowed.
 *
 * 2. Validation before approval. A document is checked against the full
 *    MyInvois rules (lhdnValidation.js) before it may enter the approval
 *    queue and again before it is approved, so an approver never signs off
 *    on something LHDN would reject for its format.
 */

import pool from "../config/db.js";
import { loadInvoiceForUbl } from "./invoiceSubmission.js";
import { validateInvoiceForSubmission } from "./lhdnValidation.js";

/**
 * True when someone other than `userId` in the company can approve
 * documents: an active admin, or an active staff member with the
 * approve permission.
 */
export const hasOtherApprover = async (companyId, userId) => {
  const { rows } = await pool.query(
    `SELECT 1
       FROM users u
       LEFT JOIN permissions p ON p.id = u.permissions_id
      WHERE u.company_id = $1
        AND u.id <> $2
        AND u.is_active = TRUE
        AND (u.role IN ('super_admin', 'admin') OR p.can_approve_invoices = TRUE)
      LIMIT 1`,
    [companyId, userId],
  );
  return rows.length > 0;
};

/** True when this user holds approval rights (admins always do). */
export const userCanApprove = async (user) => {
  if (["super_admin", "admin"].includes(user.role)) return true;
  const { rows } = await pool.query(
    `SELECT p.can_approve_invoices FROM users u
       LEFT JOIN permissions p ON p.id = u.permissions_id
      WHERE u.id = $1`,
    [user.id],
  );
  return rows[0]?.can_approve_invoices === true;
};

/** May this user approve a document they created themselves? */
export const canSelfApprove = async (companyId, userId) =>
  !(await hasOtherApprover(companyId, userId));

export const SELF_APPROVAL_MESSAGE =
  "You created this document, so another approver must approve it. " +
  "This keeps the person who prepares an e-Invoice separate from the person who signs it off.";

/**
 * Runs the full MyInvois check on a saved document.
 * Returns { valid, errors, warnings } (valid is true when the document is not found,
 * so callers report "not found" through their own path).
 */
export const checkDocument = async (invoiceId, companyId) => {
  const invoice = await loadInvoiceForUbl(invoiceId, companyId);
  if (!invoice) return { valid: true, errors: [], warnings: [], missing: true };
  return validateInvoiceForSubmission(invoice);
};

/** "3 issues must be fixed first: Postcode must be ...; Line 2: ...; and 1 more." */
export const describeIssues = (errors, intro = "must be fixed first") => {
  const n = errors.length;
  const shown = errors.slice(0, 3).map((e) => e.message).join("; ");
  const more = n > 3 ? `; and ${n - 3} more` : "";
  return `${n} issue${n === 1 ? "" : "s"} ${intro}: ${shown}${more}.`;
};
