import {
  getInvoiceByIdService,
  getInvoicesByCompanyService,
  createInvoiceService,
  updateInvoiceService,
  updateInvoiceLhdnStatusService,
  cancelInvoiceService,
  submitForApprovalService,
  approveInvoiceService,
  rejectInvoiceService,
  resubmitInvoiceService,
  getInvoiceStatsService,
  getDashboardDataService,
  searchInvoicesService,
} from "../models/invoiceModel.js";

import { getClientByIdService } from "../models/clientModel.js";
import pool from "../config/db.js";
import { buildUblFile, buildUblJson } from "../services/ublBuilder.js";
import {
  signDocument,
  verifySignedDocument,
  isSigningConfigured,
  loadSigningCredentials,
  readCertificateInfo,
} from "../services/signatureService.js";
import { validateInvoiceForSubmission, validateField } from "../services/lhdnValidation.js";
import {
  notifyInvoiceSubmittedForApproval,
  notifyInvoiceApproved,
  notifyInvoiceRejected,
  notifyLhdnValidated,
  notifyLhdnRejected,
  notifyLhdnPending,
} from "../services/notificationService.js";
import {
  submitDocument,
  pollSubmission,
  getDocumentDetails,
} from "../services/lhdnService.js";

const handleResponse = (res, statusCode, message, data = null) =>
  res.status(statusCode).json({ statusCode, message, data });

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
const loadInvoiceForUbl = async (invoiceId, companyId) => {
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

  return invoice;
};

// ── GET /api/invoices/next-number ─────────────────────────────────────────────
export const getNextInvoiceNumber = async (req, res, next) => {
  try {
    const companyId = req.user.company_id;
    if (!companyId)
      return handleResponse(res, 400, "Account not linked to a company");

    // Fetch company invoice settings
    const companyRes = await pool.query(
      `SELECT invoice_settings FROM companies WHERE id = $1`,
      [companyId],
    );
    const settings = companyRes.rows[0]?.invoice_settings || {};
												   
    const format = settings.invoiceNumberFormat || "PREFIX-YYYY-NNNN";

    const { typeCode = "01" } = req.query;

    // Prefix is fixed per document type — only invoices (01/11) use the company setting
    let prefix;
    switch (typeCode) {
      case "02": case "12": prefix = "CN"; break;  // Credit Note
      case "03": case "13": prefix = "DN"; break;  // Debit Note
      case "04": case "14": prefix = "RN"; break;  // Refund Note
      default:              prefix = settings.invoicePrefix || "INV"; break;
    }

    // Build the pattern to search existing invoice numbers for THIS period
    const now = new Date();
    const yyyy = now.getFullYear().toString();
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const yyyymm = `${yyyy}${mm}`;
    const yyyymmdd = `${yyyy}${mm}${String(now.getDate()).padStart(2, "0")}`;

    // Get the highest sequence number already used this period for this company
    let likePattern;
    switch (format) {
      case "PREFIX-YYYY-NNNN":
        likePattern = `${prefix}-${yyyy}-%`;
        break;
      case "PREFIX-YYYYMM-NNNN":
        likePattern = `${prefix}-${yyyymm}-%`;
        break;
      case "PREFIX-NNNN":
        likePattern = `${prefix}-%`;
        break;
      case "YYYYMMDD-NNNN":
        likePattern = `${yyyymmdd}-%`;
        break;
      default:
        likePattern = `${prefix}-${yyyy}-%`;
    }

    const seqRes = await pool.query(
      `SELECT invoice_number FROM invoices
             WHERE company_id = $1 AND invoice_number LIKE $2
             ORDER BY created_at DESC`,
      [companyId, likePattern],
    );

    // Extract the numeric suffix from existing numbers and find the max
    let maxSeq = 0;
    for (const row of seqRes.rows) {
      const parts = row.invoice_number.split("-");
      const num = parseInt(parts[parts.length - 1], 10);
      if (!isNaN(num) && num > maxSeq) maxSeq = num;
    }
    const nextSeq = maxSeq + 1;
    const seqStr = String(nextSeq).padStart(4, "0");

    // Build the formatted number
    let invoiceNumber;
    switch (format) {
      case "PREFIX-YYYY-NNNN":
        invoiceNumber = `${prefix}-${yyyy}-${seqStr}`;
        break;
      case "PREFIX-YYYYMM-NNNN":
        invoiceNumber = `${prefix}-${yyyymm}-${seqStr}`;
        break;
      case "PREFIX-NNNN":
        invoiceNumber = `${prefix}-${seqStr}`;
        break;
      case "YYYYMMDD-NNNN":
        invoiceNumber = `${yyyymmdd}-${seqStr}`;
        break;
      default:
        invoiceNumber = `${prefix}-${yyyy}-${seqStr}`;
    }

    handleResponse(res, 200, "Next invoice number generated", {
      invoiceNumber,
      nextSeq,
      settings: {
        defaultCurrency: settings.defaultCurrency || "MYR",
        defaultTaxType: settings.defaultTaxType || "01",
        defaultTaxRate: Number(settings.defaultTaxRate ?? 6),
        defaultPaymentMode: settings.defaultPaymentMode || "03",
        defaultPaymentTerms: Number(settings.defaultPaymentTerms ?? 30),
        autoValidateLhdn: settings.autoValidateLhdn ?? true,
        digitalSignature: settings.digitalSignature ?? false,
        consolidatedInvoice: settings.consolidatedInvoice ?? false,
      },
    });
  } catch (err) {
    next(err);
  }
};

// ── GET /api/invoices ─────────────────────────────────────────────────────────
export const getInvoices = async (req, res, next) => {
  try {
    const companyId = req.user.company_id;
    if (!companyId)
      return handleResponse(res, 400, "Account not linked to a company");

    const {
      search,
      status,
      typeCode,
      page,
      limit,
      unapprovedOnly,
      createdByMe,
    } = req.query;
    const [result, stats] = await Promise.all([
      getInvoicesByCompanyService(companyId, {
        search,
        status,
        typeCode,
        page: parseInt(page) || 1,
        limit: parseInt(limit) || 20,
        unapprovedOnly: unapprovedOnly === "true",
        createdByMe: createdByMe === "true" ? req.user.id : null,
      }),
      getInvoiceStatsService(companyId),
    ]);

    handleResponse(res, 200, "Invoices retrieved", { ...result, stats });
  } catch (err) {
    next(err);
  }
};

// ── GET /api/invoices/:id ─────────────────────────────────────────────────────
export const getInvoiceById = async (req, res, next) => {
  try {
    const invoice = await getInvoiceByIdService(
      parseInt(req.params.id),
      req.user.company_id,
    );
    if (!invoice) return handleResponse(res, 404, "Invoice not found");
    handleResponse(res, 200, "Invoice retrieved", invoice);
  } catch (err) {
    next(err);
  }
};

// ── POST /api/invoices ────────────────────────────────────────────────────────
export const createInvoice = async (req, res, next) => {
  try {
    const companyId = req.user.company_id;
    if (!companyId)
      return handleResponse(res, 400, "Account not linked to a company");

    const { typeCode = "01" } = req.body;
    const isAdjustment = ["02", "03", "04", "12", "13", "14"].includes(
      typeCode,
    );

    // Adjustments (CN/DN/RN) send docNumber; normalise to invoiceNumber
    if (isAdjustment && req.body.docNumber && !req.body.invoiceNumber)
      req.body.invoiceNumber = req.body.docNumber;

    const { invoiceNumber, issueDate, items = [] } = req.body;
    let { clientId } = req.body;
    const { saveAsDraft = false } = req.body;

    const isAdjTypeCheck = ['02','03','04','12','13','14'].includes(typeCode);
    if (isAdjTypeCheck && !clientId && req.body.originalInvoiceId) {
      const origInvoice = await getInvoiceByIdService(
        parseInt(req.body.originalInvoiceId), companyId
      );
      if (origInvoice) {
        clientId = origInvoice.client_id;
        req.body.clientId = clientId;
      }
    }

    // ── Draft validation: only invoice number required ────────────────
    // Drafts are works-in-progress — empty items, missing dates and
    // client are all acceptable. Full validation runs on submit only.
    if (saveAsDraft) {
      if (!invoiceNumber)
        return handleResponse(res, 400, "Invoice number is required");
      if (!clientId && !isAdjTypeCheck) return handleResponse(res, 400, "Client is required");
      // Ensure at least one item row exists (can be empty/placeholder)
      if (!items.length)
        req.body.items = [
          { itemName: "Draft item", quantity: 1, unitPrice: 0 },
        ];
    } else {
      // ── Full validation for submit/create ─────────────────────────
      if (!invoiceNumber)
        return handleResponse(res, 400, "Invoice number is required");
      if (!issueDate) return handleResponse(res, 400, "Issue date is required");
      if (!items.length)
        return handleResponse(res, 400, "At least one line item is required");

      for (const [i, it] of items.entries()) {
        if (!it.itemName)
          return handleResponse(
            res,
            400,
            `Line ${i + 1}: item name is required`,
          );
        if (it.quantity <= 0)
          return handleResponse(
            res,
            400,
            `Line ${i + 1}: quantity must be > 0`,
          );
        if (it.unitPrice < 0)
          return handleResponse(
            res,
            400,
            `Line ${i + 1}: unit price cannot be negative`,
          );
      }

      if (!clientId) return handleResponse(res, 400, "Client is required");
    }

    // Adjustments must reference an original invoice
    if (isAdjustment) {
      if (!req.body.originalInvoiceId && !req.body.originalInvoiceUuid)
        return handleResponse(
          res,
          400,
          "Credit/debit/refund notes must reference an original invoice",
        );

      // Derive clientId from original invoice if not provided
      if (!clientId && req.body.originalInvoiceId) {
        const origInvoice = await getInvoiceByIdService(
          parseInt(req.body.originalInvoiceId),
          companyId,
        );
        if (!origInvoice)
          return handleResponse(res, 404, "Original invoice not found");
        clientId = origInvoice.client_id;
        req.body.clientId = clientId;
      }
    }

    if (!isAdjustment && !clientId)
      return handleResponse(res, 400, "Client is required");

    const client = await getClientByIdService(clientId, companyId);
    if (!client) return handleResponse(res, 404, "Client not found");

    // Determine initial status based on role and saveAsDraft flag
    const isAdminRole = ["super_admin", "admin"].includes(req.user.role);

    let initialStatus;
    let preApprovedBy = null;

    if (saveAsDraft) {
      initialStatus = "draft";
    } else if (isAdminRole) {
      initialStatus = "approved"; // admin self-approves — ready for LHDN submission
      preApprovedBy = req.user.id;
    } else {
      initialStatus = "pending"; // staff — enters approval queue unapproved
    }

    const invoice = await createInvoiceService(
      { ...req.body, approvedBy: preApprovedBy },
      companyId,
      req.user.id,
      initialStatus,
    );

    console.log(
      `✓ Invoice ${invoice.invoice_number} created by user ${req.user.id}`,
    );
    handleResponse(res, 201, "Invoice created", invoice);
  } catch (err) {
    if (err.code === "23505")
      return handleResponse(
        res,
        409,
        "Invoice number already exists for this company",
      );
    next(err);
  }
};

// ── PUT /api/invoices/:id ─────────────────────────────────────────────────────
export const updateInvoice = async (req, res, next) => {
  try {
    const companyId = req.user.company_id;
    const invoiceId = parseInt(req.params.id);

    if (!companyId)
      return handleResponse(res, 400, "Account not linked to a company");

    // Adjustments send docNumber — normalise to invoiceNumber
    if (req.body.docNumber && !req.body.invoiceNumber)
      req.body.invoiceNumber = req.body.docNumber;

    const {
      items = [],
      invoiceNumber,
      issueDate,
      saveAsDraft = false,
    } = req.body;

    if (!invoiceNumber)
      return handleResponse(res, 400, "Invoice number is required");

    if (!saveAsDraft) {
      // Full validation only when not saving as draft
      if (!issueDate) return handleResponse(res, 400, "Issue date is required");
      if (!items.length)
        return handleResponse(res, 400, "At least one line item is required");

      for (const [i, it] of items.entries()) {
        if (!it.itemName)
          return handleResponse(
            res,
            400,
            `Line ${i + 1}: item name is required`,
          );
        if (it.quantity <= 0)
          return handleResponse(
            res,
            400,
            `Line ${i + 1}: quantity must be > 0`,
          );
        if (it.unitPrice < 0)
          return handleResponse(
            res,
            400,
            `Line ${i + 1}: unit price cannot be negative`,
          );
      }
    }

    const updated = await updateInvoiceService(
      invoiceId,
      companyId,
      { ...req.body, userRole: req.user.role },
      req.user.id,
    );

    handleResponse(res, 200, "Invoice updated", updated);
  } catch (err) {
    if (err.statusCode === 404) return handleResponse(res, 404, err.message);
    if (err.statusCode === 400) return handleResponse(res, 400, err.message);
    if (err.code === "23505")
      return handleResponse(
        res,
        409,
        "Invoice number already exists for this company",
      );
    next(err);
  }
};

// ── PATCH /api/invoices/:id/lhdn ──────────────────────────────────────────────
export const updateLhdnStatus = async (req, res, next) => {
  try {
    const updated = await updateInvoiceLhdnStatusService(
      parseInt(req.params.id),
      req.user.company_id,
      req.body,
    );
    if (!updated) return handleResponse(res, 404, "Invoice not found");
    handleResponse(res, 200, "LHDN status updated", updated);
  } catch (err) {
    next(err);
  }
};

// ── PATCH /api/invoices/:id/cancel ────────────────────────────────────────────
export const cancelInvoice = async (req, res, next) => {
  try {
    const cancelled = await cancelInvoiceService(
      parseInt(req.params.id),
      req.user.company_id,
    );
    if (!cancelled)
      return handleResponse(
        res,
        400,
        "Invoice cannot be cancelled (already submitted, validated, or not found)",
      );
    handleResponse(res, 200, "Invoice cancelled", cancelled);
  } catch (err) {
    next(err);
  }
};

// ── PATCH /api/invoices/:id/submit ────────────────────────────────────────────
export const submitForApproval = async (req, res, next) => {
  try {
    const submitted = await submitForApprovalService(
      parseInt(req.params.id),
      req.user.company_id,
    );
    if (!submitted)
      return handleResponse(
        res,
        400,
        "Invoice cannot be submitted (not in draft state, or not found)",
      );
    // Fire-and-forget: a notification failure must not undo the submission.
    notifyInvoiceSubmittedForApproval(submitted, req.user.id, req.user.name);

    handleResponse(res, 200, "Invoice submitted for approval", submitted);
  } catch (err) {
    next(err);
  }
};

// ── PATCH /api/invoices/:id/approve ───────────────────────────────────────────
export const approveInvoice = async (req, res, next) => {
  try {
    const approved = await approveInvoiceService(
      parseInt(req.params.id),
      req.user.company_id,
      req.user.id,
    );
    if (!approved)
      return handleResponse(
        res,
        400,
        "Invoice cannot be approved (not pending approval, already approved, or not found)",
      );
    notifyInvoiceApproved(approved, req.user.id, req.user.name);

    handleResponse(res, 200, "Invoice approved for LHDN submission", approved);
  } catch (err) {
    next(err);
  }
};

// ── PATCH /api/invoices/:id/reject ────────────────────────────────────────────
export const rejectInvoice = async (req, res, next) => {
  try {
    const { reason } = req.body;
    const rejected = await rejectInvoiceService(
      parseInt(req.params.id),
      req.user.company_id,
      req.user.id,
      reason,
    );
    if (!rejected)
      return handleResponse(
        res,
        400,
        "Invoice not found or is not in pending state",
      );
    notifyInvoiceRejected(rejected, reason, req.user.id, req.user.name);

    handleResponse(res, 200, "Invoice rejected", rejected);
  } catch (err) {
    next(err);
  }
};

// ── PATCH /api/invoices/:id/resubmit ─────────────────────────────────────────
export const resubmitInvoice = async (req, res, next) => {
  try {
    const resubmitted = await resubmitInvoiceService(
      parseInt(req.params.id),
      req.user.company_id,
    );
    if (!resubmitted)
      return handleResponse(
        res,
        400,
        "Invoice cannot be resubmitted (not in rejected state, or not found)",
      );
    handleResponse(res, 200, "Invoice reset to draft for editing", resubmitted);
  } catch (err) {
    next(err);
  }
};

// ── POST /api/invoices/:id/submit-lhdn ────────────────────────────────────────
// Submits an approved invoice to LHDN, polls for validation, and stores the UUID.
export const submitInvoiceToLhdn = async (req, res, next) => {
  try {
    const companyId = req.user.company_id;
    const invoiceId = parseInt(req.params.id);

    // Load full invoice with all joined fields (comp_*, client_*, lines, etc.)
    const invoice = await loadInvoiceForUbl(invoiceId, companyId);
    if (!invoice) return handleResponse(res, 404, "Invoice not found");
    if (invoice.status !== "approved")
      return handleResponse(
        res,
        400,
        `Invoice must be in 'approved' status to submit to LHDN (current: ${invoice.status})`,
      );
    // Step 1 — Validate locally before spending an LHDN submission slot.
    // A rejected document still occupies a slot and appears in the taxpayer's
    // audit trail, so format errors are caught here rather than round-tripped.
    const check = validateInvoiceForSubmission(invoice);
    if (!check.valid) {
      return handleResponse(
        res,
        422,
        `Invoice failed validation — fix ${check.errors.length} issue${check.errors.length === 1 ? "" : "s"} before submitting`,
        { errors: check.errors, warnings: check.warnings },
      );
    }
    if (check.warnings.length) {
      console.warn(
        `⚠ ${invoice.invoice_number} submitted with ${check.warnings.length} warning(s)`,
      );
    }

    // Step 2 — Submit
    const { submissionUid, uuid } = await submitDocument(invoice);

    // Step 3 — Poll for the asynchronous validation verdict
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
      // Polling timed out or LHDN returned Invalid — still save what we have
      console.warn("⚠ LHDN poll result:", pollErr.message);
      // pollErr.pending means "still validating" — the document IS lodged.
      // Only a real Invalid verdict (422) should mark the invoice rejected.
      if (pollErr.statusCode === 422 && !pollErr.pending) {
        // Mark as invalid in DB and return error
        await pool.query(
          `UPDATE invoices SET lhdn_status = 'Invalid', updated_at = NOW() WHERE id = $1`,
          [invoiceId],
        );
        // No actorId: this is LHDN's verdict, not a person's action, so even
        // the user who pressed Submit should be told.
        notifyLhdnRejected(invoice, pollErr.message);

        return handleResponse(res, 422, `LHDN rejected: ${pollErr.message}`, {
          lhdnError: pollErr.lhdnError,
        });
      }
      // Timed out — save as submitted, UUID still assigned
    }

    // Step 4 — Save UUID and status back to DB
    await updateInvoiceLhdnStatusService(invoiceId, companyId, {
      lhdnUuid: finalUuid,
      lhdnStatus: finalStatus === "validated" ? "Valid" : "Submitted",
      validationDatetime: validatedAt || new Date().toISOString(),
      lhdnLongId: finalLongId,
    });
    await pool.query(
      `UPDATE invoices SET status = $1, updated_at = NOW() WHERE id = $2`,
      [finalStatus, invoiceId],
    );

    console.log(
      `✓ Invoice ${invoice.invoice_number} → LHDN status: ${finalStatus}, UUID: ${finalUuid}`,
    );

    if (finalStatus === "validated") {
      notifyLhdnValidated(invoice, finalUuid);
    } else {
      // Accepted but still validating when the polling window closed.
      notifyLhdnPending(invoice);
    }
    handleResponse(
      res,
      200,
      finalStatus === "validated"
        ? `Invoice ${invoice.invoice_number} was validated by LHDN`
        : `Invoice ${invoice.invoice_number} was accepted by LHDN and is still being validated`,
      {
        uuid: finalUuid,
        longId: finalLongId || null,
        submissionUid,
        status: finalStatus,
        invoiceNumber: invoice.invoice_number,
        // Version 1.1 documents carry a digital signature; 1.0 do not. The UI
        // shows this so the user can tell which path the document took.
        signed: String(invoice.version || "1.0") === "1.1" && isSigningConfigured(),
        // Accepted but not yet Valid — not an error, just not finished.
        pending: finalStatus !== "validated",
        dateTimeValidated: validatedAt || null,
      },
    );
  } catch (err) {
    console.error("LHDN submission error:", err.response?.data || err.message);
    next(err);
  }
};

// ── GET /api/invoices/:id/lhdn-details ────────────────────────────────────────
// Fetch latest validation details from LHDN for a submitted/validated invoice.
export const getLhdnDocumentDetails = async (req, res, next) => {
  try {
    const invoice = await getInvoiceByIdService(
      parseInt(req.params.id),
      req.user.company_id,
    );
    if (!invoice) return handleResponse(res, 404, "Invoice not found");
    if (!invoice.lhdn_uuid)
      return handleResponse(
        res,
        400,
        "Invoice has not been submitted to LHDN yet (no UUID)",
      );

    const details = await getDocumentDetails(invoice.lhdn_uuid);
    handleResponse(res, 200, "LHDN document details retrieved", details);
  } catch (err) {
    next(err);
  }
};

// ── GET /api/invoices/:id/preview-ubl?format=json|xml ─────────────────────────
// Returns the exact document that would be sent to LHDN, rendered inline.
// Used by the "Preview" pane — no Content-Disposition, so it displays in-browser.
export const previewUbl = async (req, res, next) => {
  try {
    const format = String(req.query.format || "json").toLowerCase();
    const invoice = await loadInvoiceForUbl(
      parseInt(req.params.id),
      req.user.company_id,
    );
    if (!invoice) return handleResponse(res, 404, "Invoice not found");

    const { content, mimeType } = buildUblFile(invoice, format);
    res.type(mimeType).send(content);
  } catch (err) {
    if (err.status === 400) return handleResponse(res, 400, err.message);
    next(err);
  }
};

// ── GET /api/invoices/:id/download/:format ────────────────────────────────────
// Streams the UBL 2.1 document as a file attachment (format = json | xml).
//
// The same builder backs this and submitInvoiceToLhdn, so what the user
// downloads is byte-for-byte what LHDN receives.
export const downloadUbl = async (req, res, next) => {
  try {
    const { format } = req.params;
    const invoice = await loadInvoiceForUbl(
      parseInt(req.params.id),
      req.user.company_id,
    );
    if (!invoice) return handleResponse(res, 404, "Invoice not found");

    const { content, mimeType, fileName } = buildUblFile(invoice, format);

    res.setHeader("Content-Type", `${mimeType}; charset=utf-8`);
    res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
    // Lets the browser read the filename on a fetch/blob download.
    res.setHeader("Access-Control-Expose-Headers", "Content-Disposition");
    res.send(content);
  } catch (err) {
    if (err.status === 400) return handleResponse(res, 400, err.message);
    next(err);
  }
};
// ── GET /api/invoices/:id/validate ────────────────────────────────────────────
// Dry-run the full LHDN pre-submission check without submitting anything.
// Powers the "Check before submitting" panel on the invoice detail page.
export const validateInvoice = async (req, res, next) => {
  try {
    const invoice = await loadInvoiceForUbl(
      parseInt(req.params.id),
      req.user.company_id,
    );
    if (!invoice) return handleResponse(res, 404, "Invoice not found");

    const result = validateInvoiceForSubmission(invoice);
    return handleResponse(
      res,
      200,
      result.valid
        ? "Invoice is ready to submit"
        : `${result.errors.length} issue${result.errors.length === 1 ? "" : "s"} must be fixed before submitting`,
      result,
    );
  } catch (err) {
    next(err);
  }
};

// ── POST /api/invoices/validate-field ─────────────────────────────────────────
// Single-field format check, used for inline validation in the invoice and
// client forms. Body: { field, value }. No database access, so it is cheap
// enough to call on blur.
export const validateSingleField = async (req, res, next) => {
  try {
    const { field, value } = req.body || {};
    if (!field) return handleResponse(res, 400, "A field name is required");

    const result = validateField(field, value);
    return handleResponse(res, 200, result.valid ? "Valid" : result.message, result);
  } catch (err) {
    next(err);
  }
};

// ── GET /api/invoices/dashboard ───────────────────────────────────────────────
// Every figure the dashboard renders, in one round trip. Shapes the raw
// aggregate into exactly what the Angular component binds to, so presentation
// concerns (colours, labels, percentages) live in one place rather than being
// recomputed in the template.
export const getDashboard = async (req, res, next) => {
  try {
    const companyId = req.user.company_id;
    const months = Math.min(Math.max(parseInt(req.query.months) || 12, 1), 24);
    const data = await getDashboardDataService(companyId, { months });

    const t = data.totals || {};
    const n = (v) => Number(v || 0);

    const submitted = n(t.submitted);
    const valid = n(t.valid);
    // Pass rate is only meaningful once something has actually been submitted.
    const passRate = submitted > 0 ? Number(((valid / submitted) * 100).toFixed(1)) : 0;

    const TYPE_LABELS = {
      "01": "Standard Invoice", "02": "Credit Note", "03": "Debit Note",
      "04": "Refund Note", "11": "Self-Billed Invoice", "12": "Self-Billed CN",
      "13": "Self-Billed DN", "14": "Self-Billed RN",
    };
    const TYPE_COLORS = {
      "01": "#6366F1", "02": "#EC4899", "03": "#F59E0B", "04": "#3B82F6",
      "11": "#A855F7", "12": "#14B8A6", "13": "#F97316", "14": "#64748B",
    };
    const PALETTE = [
      "#6366F1", "#A855F7", "#EC4899", "#F59E0B",
      "#22C55E", "#3B82F6", "#F97316",
    ];
    const AVATAR = ["#6366F1", "#8B5CF6", "#EC4899", "#F59E0B", "#22C55E"];

    const typeTotal = data.types.reduce((s, x) => s + n(x.count), 0);
    const classTotal = data.classes.reduce((s, x) => s + n(x.count), 0);
    const topCount = Math.max(...data.topClients.map((c) => n(c.count)), 1);

    return handleResponse(res, 200, "Dashboard data retrieved", {
      totals: {
        total: n(t.total),
        submitted,
        valid,
        pending: n(t.pending),
        invalid: n(t.invalid),
        cancelled: n(t.cancelled),
        drafts: n(t.drafts),
        pendingApproval: n(t.pending_approval),
        approved: n(t.approved),
        thisMonth: n(t.this_month),
        totalValue: n(t.total_value),
        totalTax: n(t.total_tax),
        passRate,
      },

      monthly: {
        labels: data.monthly.map((m) => m.label),
        submitted: data.monthly.map((m) => n(m.submitted)),
        valid: data.monthly.map((m) => n(m.valid)),
      },

      statusBreakdown: [
        { label: "Valid", value: valid, color: "#22C55E" },
        { label: "Pending", value: n(t.pending), color: "#EAB308" },
        { label: "Invalid", value: n(t.invalid), color: "#EF4444" },
        { label: "Cancelled", value: n(t.cancelled), color: "#9CA3AF" },
      ].filter((s) => s.value > 0),

      typeBreakdown: data.types.map((x) => ({
        code: x.type_code,
        label: TYPE_LABELS[x.type_code] || x.type_code,
        count: n(x.count),
        pct: typeTotal ? Math.round((n(x.count) / typeTotal) * 100) : 0,
        color: TYPE_COLORS[x.type_code] || "#94A3B8",
      })),

      // classification_code is resolved to a human label on the frontend, which
      // already ships the LHDN code tables.
      classBreakdown: data.classes.map((x, i) => ({
        code: x.code,
        count: n(x.count),
        value: classTotal ? Math.round((n(x.count) / classTotal) * 100) : 0,
        color: PALETTE[i % PALETTE.length],
      })),

      topClients: data.topClients.map((c, i) => ({
        name: c.name,
        init: String(c.name || "?").charAt(0).toUpperCase(),
        clr: AVATAR[i % AVATAR.length],
        count: n(c.count),
        value: n(c.value),
        pct: Math.round((n(c.count) / topCount) * 100),
      })),

      attention: data.attention.map((a) => ({
        id: a.id,
        number: a.invoice_number,
        client: a.client,
        status: a.status,
        reason: a.reason || "—",
        date: a.updated_at,
      })),

      recent: data.recent.map((r, i) => ({
        id: r.id,
        number: r.invoice_number,
        client: r.client,
        init: String(r.client || "?").charAt(0).toUpperCase(),
        clr: AVATAR[i % AVATAR.length],
        amount: n(r.amount),
        currency: r.currency_code || "MYR",
        status: r.status,
        typeCode: r.type_code,
        date: r.created_at,
      })),
    });
  } catch (err) {
    next(err);
  }
};

// ── GET /api/invoices/search?q=... ────────────────────────────────────────────
// Global search across every meaningful field on an invoice, its client, its
// line items and the people who touched it. Powers the topbar search box.
export const searchInvoices = async (req, res, next) => {
  try {
    const q = String(req.query.q || "").trim();
    if (q.length < 2) {
      return handleResponse(res, 200, "Enter at least 2 characters", {
        query: q,
        results: [],
      });
    }

    const results = await searchInvoicesService(req.user.company_id, q, {
      limit: Math.min(parseInt(req.query.limit) || 30, 50),
    });

    return handleResponse(
      res,
      200,
      results.length
        ? `${results.length} result${results.length === 1 ? "" : "s"}`
        : "No matches found",
      { query: q, results },
    );
  } catch (err) {
    next(err);
  }
};

// ── GET /api/invoices/signing-status ──────────────────────────────────────────
// Reports whether a signing certificate is configured and still valid.
//
// Surfaced in the UI so the gap is visible BEFORE someone tries to submit a
// v1.1 document — discovering "no certificate" at submission time is worse than
// seeing it on the settings page.
export const getSigningStatus = async (req, res, next) => {
  try {
    if (!isSigningConfigured()) {
      return handleResponse(res, 200, "No signing certificate configured", {
        configured: false,
        valid: false,
        message:
          "Documents will be submitted as unsigned version 1.0. Configure a " +
          "certificate to submit signed version 1.1 documents.",
      });
    }

    const { certPem } = loadSigningCredentials();
    const info = readCertificateInfo(certPem);
    const daysLeft = Math.floor(
      (new Date(info.validTo) - Date.now()) / 86_400_000,
    );

    return handleResponse(res, 200, "Signing certificate loaded", {
      configured: true,
      valid: !info.isExpired,
      subject: info.subjectName,
      issuer: info.issuerName,
      serialNumber: info.serialNumber,
      validTo: info.validTo,
      daysRemaining: daysLeft,
      // LHDN rejects documents signed with an expired certificate, so warn well
      // before it lapses rather than at the moment it breaks.
      message: info.isExpired
        ? `Certificate expired on ${info.validTo}. Signed submissions will fail.`
        : daysLeft <= 30
          ? `Certificate expires in ${daysLeft} day${daysLeft === 1 ? "" : "s"} — renew it soon.`
          : "Ready to sign version 1.1 documents.",
    });
  } catch (err) {
    return handleResponse(res, 200, "Signing certificate could not be read", {
      configured: false,
      valid: false,
      message: err.message,
    });
  }
};

// ── GET /api/invoices/:id/signature ───────────────────────────────────────────
// Signs the invoice and verifies the result, without submitting anything.
// Lets the user confirm the signature chain works before a real submission.
export const previewSignature = async (req, res, next) => {
  try {
    const invoice = await loadInvoiceForUbl(
      parseInt(req.params.id),
      req.user.company_id,
    );
    if (!invoice) return handleResponse(res, 404, "Invoice not found");

    if (!isSigningConfigured()) {
      return handleResponse(res, 400, "No signing certificate configured", {
        configured: false,
      });
    }

    const doc = buildUblJson(invoice);
    const result = signDocument(doc);
    const check = verifySignedDocument(result.document);

    return handleResponse(
      res,
      200,
      check.valid ? "Signature generated and verified" : "Signature failed verification",
      {
        configured: true,
        verified: check.valid,
        checks: check.checks,
        errors: check.errors,
        docDigest: result.docDigest,
        propsDigest: result.propsDigest,
        signingTime: result.signingTime,
        certificate: result.certificate,
        // The signature itself is long; the prefix is enough to eyeball.
        signaturePreview: `${result.signature.slice(0, 64)}…`,
      },
    );
  } catch (err) {
    if (err.code === "CERT_EXPIRED") {
      return handleResponse(res, 400, err.message, { configured: true, valid: false });
    }
    next(err);
  }
};