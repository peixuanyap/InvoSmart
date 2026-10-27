// backend/src/services/invoiceSubmission.js
// ─────────────────────────────────────────────────────────────────────────────
// Loading an invoice in the shape the UBL builder needs, submitting it to
// MyInvois, and cancelling it within LHDN's 72-hour window. Shared by the
// invoice controller and the consolidated-batch controller, so both paths
// validate, submit and record results identically.
// ─────────────────────────────────────────────────────────────────────────────

import pool from "../config/db.js";
import {
  getInvoiceByIdService,
  updateInvoiceLhdnStatusService,
} from "../models/invoiceModel.js";
import { validateInvoiceForSubmission } from "./lhdnValidation.js";
import { submitDocument, pollSubmission, cancelDocument } from "./lhdnService.js";
import {
  notifyLhdnValidated,
  notifyLhdnRejected,
  notifyLhdnPending,
} from "./notificationService.js";

/** e-Invoice Guideline v4.8 §2.3.6: cancel or reject within 72 hours of validation. */
export const LHDN_WINDOW_HOURS = 72;

/**
 * Loads a full invoice and attaches the company columns the UBL builder needs
 * but the invoice join doesn't carry (MSIC, tourism tax, CertEX).
 *
 * Note: the business description lives in companies.business_description — an
 * earlier version of this query asked for a non-existent `msic_description`
 * column, which silently degraded every document to "Not Applicable".
 *
 * @returns {Promise<object|null>} enriched invoice, or null if not found
 */
export const loadInvoiceForUbl = async (invoiceId, companyId) => {
  const invoice = await getInvoiceByIdService(invoiceId, companyId);
  if (!invoice) return null;

  const { rows } = await pool.query(
    `SELECT msic_code, business_description, tourism_tax_registration_no, certex_no
       FROM companies WHERE id = $1`,
    [companyId],
  );
  const co = rows[0] || {};

  invoice.comp_msic_code = co.msic_code || "00000";
  invoice.comp_msic_description = co.business_description || "Not Applicable";
  invoice.comp_ttx = co.tourism_tax_registration_no || "NA";
  invoice.comp_certex = co.certex_no || null;
  invoice.client_ttx = invoice.client_ttx || "NA";
  // On a self-billed document the client is the supplier, and a supplier must
  // carry an MSIC code. Individuals and foreign sellers have none, which LHDN
  // expresses as 00000 "Not Applicable".
  invoice.client_msic_code = invoice.client_msic_code || "00000";

  return invoice;
};

/**
 * Validates, submits and polls one approved invoice, and records the outcome.
 *
 * @returns {Promise<object>} one of
 *   { outcome: 'invalid_local', errors, warnings }   — failed our own checks
 *   { outcome: 'rejected', message, lhdnError }       — LHDN said Invalid
 *   { outcome: 'validated' | 'submitted', uuid, longId, submissionUid, dateTimeValidated }
 */
export const submitApprovedInvoice = async (invoice) => {
  // Validate locally before spending an LHDN submission slot. A rejected
  // document still occupies a slot and appears in the taxpayer's audit trail,
  // so format errors are caught here rather than round-tripped.
  const check = validateInvoiceForSubmission(invoice);
  if (!check.valid) {
    return { outcome: "invalid_local", errors: check.errors, warnings: check.warnings };
  }
  if (check.warnings.length) {
    console.warn(
      `⚠ ${invoice.invoice_number} submitted with ${check.warnings.length} warning(s)`,
    );
  }

  const { submissionUid, uuid } = await submitDocument(invoice);

  let finalStatus = "submitted";
  let finalUuid = uuid;
  // longId is LHDN's public reference — it is what goes in the QR code on a
  // printed invoice, so it is worth surfacing rather than discarding.
  let finalLongId = null;
  let validatedAt = null;
  try {
    const result = await pollSubmission(submissionUid, {
      maxAttempts: 10,
      intervalMs: 3000,
    });
    finalStatus = "validated";
    finalUuid = result.uuid;
    finalLongId = result.longId || null;
    validatedAt = result.dateTimeValidated || null;
  } catch (pollErr) {
    console.warn("⚠ LHDN poll result:", pollErr.message);
    // pollErr.pending means "still validating" — the document IS lodged.
    // Only a real Invalid verdict (422) should mark the invoice rejected.
    if (pollErr.statusCode === 422 && !pollErr.pending) {
      await pool.query(
        `UPDATE invoices SET lhdn_status = 'Invalid', lhdn_uuid = COALESCE($2, lhdn_uuid),
                updated_at = NOW() WHERE id = $1`,
        [invoice.id, uuid || null],
      );
      // No actorId: this is LHDN's verdict, not a person's action, so even
      // the user who pressed Submit should be told.
      notifyLhdnRejected(invoice, pollErr.message);
      return { outcome: "rejected", message: pollErr.message, lhdnError: pollErr.lhdnError, uuid };
    }
    // Timed out — save as submitted, UUID still assigned
  }

  await updateInvoiceLhdnStatusService(invoice.id, invoice.company_id, {
    lhdnUuid: finalUuid,
    lhdnStatus: finalStatus === "validated" ? "Valid" : "Submitted",
    validationDatetime: validatedAt || new Date().toISOString(),
    lhdnLongId: finalLongId,
  });
  await pool.query(
    `UPDATE invoices SET status = $1, updated_at = NOW() WHERE id = $2`,
    [finalStatus, invoice.id],
  );

  console.log(
    `✓ Invoice ${invoice.invoice_number} → LHDN status: ${finalStatus}, UUID: ${finalUuid}`,
  );
  if (finalStatus === "validated") notifyLhdnValidated(invoice, finalUuid);
  else notifyLhdnPending(invoice);

  return {
    outcome: finalStatus,
    uuid: finalUuid,
    longId: finalLongId,
    submissionUid,
    dateTimeValidated: validatedAt,
  };
};

/**
 * Where an invoice stands relative to the 72-hour cancellation / rejection
 * window. Only a validated document has a window.
 *
 * @returns {{ open: boolean, hoursLeft: number, closesAt: string|null, reason: string }}
 */
export const lhdnWindow = (invoice, now = new Date()) => {
  if (invoice.status !== "validated" || !invoice.validation_datetime) {
    return {
      open: false,
      hoursLeft: 0,
      closesAt: null,
      reason:
        invoice.status === "cancelled"
          ? "This document has already been cancelled."
          : "Only a document LHDN has validated can be cancelled.",
    };
  }
  const validated = new Date(invoice.validation_datetime);
  const closes = new Date(validated.getTime() + LHDN_WINDOW_HOURS * 36e5);
  const hoursLeft = Math.max(0, (closes.getTime() - now.getTime()) / 36e5);
  const open = hoursLeft > 0;
  return {
    open,
    hoursLeft: Math.round(hoursLeft * 10) / 10,
    closesAt: closes.toISOString(),
    reason: open
      ? ""
      : "More than 72 hours have passed since validation, so LHDN no longer allows " +
        "cancellation. Issue a credit, debit or refund note that references it instead.",
  };
};

/**
 * Cancels a validated document in MyInvois and marks it cancelled locally.
 * Throws a 400 when the window has closed.
 */
export const cancelInLhdn = async (invoice, reason) => {
  const win = lhdnWindow(invoice);
  if (!win.open) {
    throw Object.assign(new Error(win.reason), { statusCode: 400 });
  }
  const text = String(reason || "").trim();
  if (!text) {
    throw Object.assign(new Error("A cancellation reason is required"), { statusCode: 400 });
  }
  await cancelDocument(invoice.lhdn_uuid, text);
  const { rows } = await pool.query(
    `UPDATE invoices SET status = 'cancelled', lhdn_status = 'Cancelled',
            lhdn_cancelled_at = NOW(), lhdn_cancel_reason = $3, updated_at = NOW()
      WHERE id = $1 AND company_id = $2 RETURNING *`,
    [invoice.id, invoice.company_id, text.slice(0, 300)],
  );
  // The receipts behind a cancelled consolidated document still have to be
  // reported, so the batch reopens for correction and a fresh submission.
  if (invoice.consolidation_batch_id) {
    await pool.query(
      `UPDATE consolidation_batch
          SET status = 'open', invoice_id = NULL, lhdn_uuid = NULL,
              submitted_at = NULL, validated_at = NULL,
              rejection_reason = $2, updated_at = NOW()
        WHERE id = $1`,
      [invoice.consolidation_batch_id, `Cancelled in MyInvois: ${text.slice(0, 250)}`],
    );
  }
  return rows[0];
};
