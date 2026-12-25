// backend/src/services/invoiceSubmission.js
// ─────────────────────────────────────────────────────────────────────────────
// Loading an invoice in the shape the UBL builder needs, submitting it to
// MyInvois, and cancelling it within LHDN's 72-hour window. Shared by the
// invoice controller and the consolidated-batch controller, so both paths
// validate, submit and record results identically.
// ─────────────────────────────────────────────────────────────────────────────

import pool from "../config/db.js";
import { EVENTS, recordEvent } from "./documentEvents.js";
import {
  getInvoiceByIdService,
  updateInvoiceLhdnStatusService,
} from "../models/invoiceModel.js";
import { validateInvoiceForSubmission } from "./lhdnValidation.js";
import {
  submitDocument,
  pollSubmission,
  cancelDocument,
  getDocumentDetails,
  describeValidationResults,
} from "./lhdnService.js";
import {
  notifyLhdnValidated,
  notifyLhdnRejected,
  notifyLhdnPending,
  notifyLhdnCancelled,
} from "./notificationService.js";

/**
 * How long Submit to LHDN waits for the verdict while the user watches the
 * pop-up: checks after 2, 3, 4.5, 5 and 5 seconds, never more than 25 seconds
 * in all. A document LHDN has not decided on by then is saved as Submitted;
 * the background sync collects its verdict and notifies the user.
 */
export const SUBMIT_WAIT = Object.freeze({ maxAttempts: 6, intervalMs: 2000, maxIntervalMs: 5000, maxWaitMs: 25_000 });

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
    `SELECT msic_code, business_description, tourism_tax_registration_no, certex_no,
            invoice_settings
       FROM companies WHERE id = $1`,
    [companyId],
  );
  const co = rows[0] || {};

  invoice.comp_msic_code = co.msic_code || "00000";
  invoice.comp_msic_description = co.business_description || "Not Applicable";
  invoice.comp_ttx = co.tourism_tax_registration_no || "NA";
  invoice.comp_certex = co.certex_no || null;
  // Profile → Invoice Templates → "Digital signature (v1.1)". When it is on
  // and a certificate is loaded, the document is signed and sent as v1.1.
  invoice.sign_requested = co.invoice_settings?.digitalSignature === true;
  invoice.client_ttx = invoice.client_ttx || "NA";
  // On a self-billed document the client is the supplier, and a supplier must
  // carry an MSIC code. Individuals and foreign sellers have none, which LHDN
  // expresses as 00000 "Not Applicable".
  invoice.client_msic_code = invoice.client_msic_code || "00000";

  return invoice;
};

/**
 * Records LHDN's "Invalid" verdict so the user can act on it.
 *
 * LHDN (IRB) rejecting a document is not the end of it: the reasons are
 * fetched from Get Document Details and stored on the invoice, and the invoice
 * is put in the `rejected` state — the same state an approver's rejection
 * uses — so the existing "Reopen for editing → fix → approve → submit" path
 * applies. A resubmission is a new document for LHDN (new UUID); the Invalid
 * one stays in MyInvois as a record and needs no cancellation.
 *
 * A consolidated document is owned by its batch, which has its own rejected
 * state and builds a fresh document on the next submit, so its invoice row is
 * left as it is and only the reasons are stored.
 *
 * @returns {Promise<{ message: string, reasons: string[] }>}
 */
export const recordLhdnInvalid = async (invoice, uuid, fallbackMessage = "") => {
  let reasons = [];
  try {
    if (uuid) reasons = describeValidationResults(await getDocumentDetails(uuid));
  } catch (err) {
    console.warn(`  Could not read LHDN's validation details for ${invoice.invoice_number}: ${err.message}`);
  }
  const usable = String(fallbackMessage || "").replace(/^LHDN validation failed:\s*/i, "").trim();
  if (!reasons.length && usable && !/^unknown error$/i.test(usable)) reasons = [usable];
  const message = reasons.length
    ? reasons.slice(0, 3).join("; ") + (reasons.length > 3 ? ` …and ${reasons.length - 3} more` : "")
    : "LHDN marked the document Invalid without giving a reason. Check it on the MyInvois portal.";

  const batchOwned = Boolean(invoice.consolidation_batch_id);
  await pool.query(
    `UPDATE invoices
        SET lhdn_status = 'Invalid',
            lhdn_uuid = COALESCE($2, lhdn_uuid),
            lhdn_validation_errors = $3,
            status = CASE WHEN $4 THEN status ELSE 'rejected' END,
            rejection_reason = CASE WHEN $4 THEN rejection_reason ELSE $5 END,
            updated_at = NOW()
      WHERE id = $1`,
    [invoice.id, uuid || null, JSON.stringify(reasons), batchOwned, `Rejected by LHDN: ${message}`.slice(0, 2000)],
  );
  await recordEvent({ invoiceId: invoice.id, companyId: invoice.company_id, event: EVENTS.LHDN_INVALID, note: message });
  // No actorId: this is LHDN's verdict, not a person's action, so even the
  // user who pressed Submit is told.
  notifyLhdnRejected(invoice, message);
  return { message, reasons };
};

/**
 * Records LHDN's "Valid" verdict (from the submit poll or the background sync).
 */
export const recordLhdnValid = async (invoice, { uuid, longId = null, validatedAt = null } = {}) => {
  await updateInvoiceLhdnStatusService(invoice.id, invoice.company_id, {
    lhdnUuid: uuid,
    lhdnStatus: "Valid",
    validationDatetime: validatedAt || new Date().toISOString(),
    lhdnLongId: longId,
  });
  await pool.query(
    `UPDATE invoices SET status = 'validated', lhdn_validation_errors = NULL,
            rejection_reason = NULL, updated_at = NOW() WHERE id = $1`,
    [invoice.id],
  );
  await recordEvent({ invoiceId: invoice.id, companyId: invoice.company_id, event: EVENTS.LHDN_VALIDATED,
    at: validatedAt || null });
  notifyLhdnValidated(invoice, uuid);
};

/**
 * Validates, submits and polls one approved invoice, and records the outcome.
 *
 * @returns {Promise<object>} one of
 *   { outcome: 'invalid_local', errors, warnings }   — failed our own checks
 *   { outcome: 'rejected', message, lhdnError }       — LHDN said Invalid
 *   { outcome: 'validated' | 'submitted', uuid, longId, submissionUid, dateTimeValidated }
 */
export const submitApprovedInvoice = async (invoice, { actor = null, note = null } = {}) => {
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

  const { submissionUid, uuid, signed } = await submitDocument(invoice);
  await recordEvent({
    invoiceId: invoice.id, companyId: invoice.company_id, event: EVENTS.SUBMITTED_TO_LHDN, actor,
    note: [note, signed ? "Digitally signed (version 1.1)" : null].filter(Boolean).join(". ") || null,
  });
  // A signed document went out as version 1.1 whatever the row said.
  if (signed && String(invoice.version) !== "1.1") {
    await pool.query(`UPDATE invoices SET version = '1.1' WHERE id = $1`, [invoice.id]);
  }

  let finalStatus = "submitted";
  let finalUuid = uuid;
  // longId is LHDN's public reference — it is what goes in the QR code on a
  // printed invoice, so it is worth surfacing rather than discarding.
  let finalLongId = null;
  let validatedAt = null;
  try {
    const result = await pollSubmission(submissionUid, SUBMIT_WAIT);
    finalStatus = "validated";
    finalUuid = result.uuid;
    finalLongId = result.longId || null;
    validatedAt = result.dateTimeValidated || null;
  } catch (pollErr) {
    console.warn("⚠ LHDN poll result:", pollErr.message);
    // pollErr.pending means "still validating" — the document IS lodged.
    // Only a real Invalid verdict (422) should mark the invoice rejected.
    if (pollErr.statusCode === 422 && !pollErr.pending) {
      const { message, reasons } = await recordLhdnInvalid(invoice, pollErr.uuid || uuid, pollErr.message);
      return { outcome: "rejected", message, reasons, lhdnError: pollErr.lhdnError, uuid, signed };
    }
    // Timed out — save as submitted, UUID still assigned. The background
    // sync (jobs/lhdnStatusSync.js) collects the verdict within minutes.
  }

  if (finalStatus === "validated") {
    await recordLhdnValid(invoice, { uuid: finalUuid, longId: finalLongId, validatedAt });
  } else {
    await updateInvoiceLhdnStatusService(invoice.id, invoice.company_id, {
      lhdnUuid: finalUuid,
      lhdnStatus: "Submitted",
      // Not validated yet: no validation time (the verdict sets it).
      validationDatetime: null,
      lhdnLongId: finalLongId,
    });
    await pool.query(
      `UPDATE invoices SET status = 'submitted', updated_at = NOW() WHERE id = $1`,
      [invoice.id],
    );
    notifyLhdnPending(invoice);
  }

  console.log(
    `✓ Invoice ${invoice.invoice_number} → LHDN status: ${finalStatus}, UUID: ${finalUuid}`,
  );

  return {
    outcome: finalStatus,
    uuid: finalUuid,
    longId: finalLongId,
    submissionUid,
    dateTimeValidated: validatedAt,
    signed,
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
export const cancelInLhdn = async (invoice, reason, actor = null) => {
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
  await recordEvent({ invoiceId: invoice.id, companyId: invoice.company_id, event: EVENTS.LHDN_CANCELLED,
    actor: actor ? { id: actor.id, name: actor.name || null } : null, note: text });
  notifyLhdnCancelled(invoice, text, actor?.id ?? null, actor?.name ?? null);
  return rows[0];
};
