import {
  checkConnection,
  signingMode,
  requestTokenWith,
  explainTokenError,
  clearTokenCache, connectionState, CONNECT_WHERE
} from "../services/lhdnService.js";
import {
  ENVIRONMENTS,
  canEncrypt,
  resolveCredentials,
  cleanCredentialInput,
  saveCredentials,
  deleteCredentials,
  environmentOf,
} from "../services/lhdnCredentials.js";
import { validationLink } from "../services/receivedDocumentView.js";
import { syncState, applyVerdict, recordBuyerRejection } from "../jobs/lhdnStatusSync.js";
import { VERDICT_SYNC_MINUTES, DOCUMENT_SYNC_MINUTES } from "../jobs/index.js";
import { dashboardRange } from "../services/dashboardRange.js";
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
import { EVENTS, recordEvent, listEvents, describeChanges } from "../services/documentEvents.js";

/** Who did it, for the document's history. */
const actorOf = (req) => ({ id: req.user.id, name: req.user.name || null });
import { buildUblFile, buildUblJson } from "../services/ublBuilder.js";
import {
  signDocument,
  verifySignedDocument,
  readCertificateInfo,
} from "../services/signatureService.js";
import {
  resolveSigningCredentials,
  describeCompanyCertificate,
  saveCompanyCertificate,
  deleteCompanyCertificate,
  MAX_CERT_BYTES,
} from "../services/signingCertificates.js";
import { validateInvoiceForSubmission, validateField } from "../services/lhdnValidation.js";
import {
  notifyInvoiceSubmittedForApproval,
  notifyInvoiceApproved,
  notifyInvoiceRejected,
} from "../services/notificationService.js";
import { getDocumentDetails } from "../services/lhdnService.js";
import {
  loadInvoiceForUbl,
  submitApprovedInvoice,
  lhdnWindow,
  cancelInLhdn,
} from "../services/invoiceSubmission.js";
import { SELF_BILLED_REASONS } from "../config/selfBilledRules.js";
import { recalcInvoiceBody } from "../services/invoiceCalc.js";
import { NUMBER_FORMATS, DEFAULT_FORMAT, cleanPrefix, periodStem, nextNumber } from "../services/documentNumber.js";
import { checkPostcode } from "../services/postcodes.js";
import {
  canSelfApprove,
  userCanApprove,
  checkDocument,
  describeIssues,
  SELF_APPROVAL_MESSAGE,
} from "../services/approvalRules.js";
import { checkAdjustmentAmount, remainingOnOriginal, notesOnOriginal } from "../services/adjustmentRules.js";

const handleResponse = (res, statusCode, message, data = null) =>
  res.status(statusCode).json({ statusCode, message, data });

/**
 * Moves a saved document from "draft" to the queue or to "approved", but only
 * when it passes the full MyInvois check. A document that fails stays a draft
 * and the caller reports the issues.
 *
 * Who decides the status: a document goes to "pending" for someone else to
 * approve, unless its author is the only person in the company who can
 * approve (then it is approved straight away).
 *
 * @returns {{ ok: boolean, status?: string, check: object }}
 */
const promoteIfValid = async (invoiceId, companyId, user) => {
  const check = await checkDocument(invoiceId, companyId);
  if (!check.valid) return { ok: false, check };
  const isApprover = await userCanApprove(user);
  const selfApprove = isApprover && (await canSelfApprove(companyId, user.id));
  const status = selfApprove ? "approved" : "pending";
  await pool.query(
    `UPDATE invoices SET status = $1, approved_by = $2, rejection_reason = NULL, updated_at = NOW()
      WHERE id = $3 AND company_id = $4`,
    [status, selfApprove ? user.id : null, invoiceId, companyId],
  );
  return { ok: true, status, check };
};

/** The 422 answer for a document saved as a draft because it failed the check. */
const savedAsDraftResponse = (res, invoice, check, verb = "sent for approval") =>
  handleResponse(
    res,
    422,
    `Saved as a draft. ${describeIssues(check.errors, `must be fixed before it can be ${verb}`)}`,
    { savedAsDraft: true, invoice, errors: check.errors, warnings: check.warnings },
  );

/**
 * Rules on WHICH document a request may create, independent of field formats.
 *
 * - Consolidated e-Invoices are built only by the monthly batch
 *   (/api/consolidations), which enforces LHDN's grouping and deadline rules.
 * - A self-billed invoice (11) needs one of the §8.3 reasons, and its supplier
 *   is the real seller — never the General Public placeholder, which is only
 *   for consolidated documents (Specific Guideline Table 3.4).
 *
 * @returns {string|null} error message, or null when allowed
 */
const checkScenario = (body, client) => {
  const typeCode = body.typeCode || "01";
  if (body.isConsolidated) {
    return "Consolidated e-Invoices are created from the Consolidated page, not the invoice form";
  }
  if (typeCode === "11") {
    if (!body.saveAsDraft && !SELF_BILLED_REASONS[body.selfBilledReason]) {
      return "Choose why this purchase is self-billed";
    }
    if (client.category === "general_public") {
      return "The supplier on a self-billed e-Invoice must be the actual seller, not General Public";
    }
  }
  return null;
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
												   
    // The settings page previews a format and prefix before they are saved:
    // ?format=…&prefix=… (invoices only); otherwise the saved settings.
    const preview = NUMBER_FORMATS.includes(req.query.format) ? req.query.format : null;
    const format = preview || (NUMBER_FORMATS.includes(settings.invoiceNumberFormat)
      ? settings.invoiceNumberFormat : DEFAULT_FORMAT);

    const { typeCode = "01" } = req.query;

    // Prefix is fixed per document type — only invoices (01/11) use the company setting
    let prefix;
    switch (typeCode) {
      case "02": case "12": prefix = "CN"; break;  // Credit Note
      case "03": case "13": prefix = "DN"; break;  // Debit Note
      case "04": case "14": prefix = "RN"; break;  // Refund Note
      default:
        prefix = (req.query.prefix !== undefined && cleanPrefix(req.query.prefix))
          || settings.invoicePrefix || "INV";
        break;
    }

    // The highest number already used in this period (year, month or day,
    // by the Malaysian date) for this company, plus one.
    const seqRes = await pool.query(
      `SELECT invoice_number FROM invoices
             WHERE company_id = $1 AND invoice_number LIKE $2`,
      [companyId, periodStem(format, prefix).replace(/[\\%_]/g, "\\$&") + "%"],
    );
    const { invoiceNumber, nextSeq } = nextNumber(format, prefix, seqRes.rows.map((r) => r.invoice_number));

    handleResponse(res, 200, "Next invoice number generated", {
      invoiceNumber,
      nextSeq,
      settings: {
        defaultCurrency: settings.defaultCurrency || "MYR",
        defaultTaxType: settings.defaultTaxType || "01",
        defaultTaxRate: Number(settings.defaultTaxRate ?? 10),
        defaultPaymentMode: settings.defaultPaymentMode || "03",
        defaultPaymentTerms: Number(settings.defaultPaymentTerms ?? 30),
        autoValidateLhdn: settings.autoValidateLhdn ?? true,
        digitalSignature: settings.digitalSignature ?? false,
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
      includeSelfBilled,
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
        includeSelfBilled: includeSelfBilled === "true",
      }),
      getInvoiceStatsService(companyId, createdByMe === "true" ? req.user.id : null),
    ]);

    handleResponse(res, 200, "Invoices retrieved", { ...result, stats });
  } catch (err) {
    next(err);
  }
};

// ── GET /api/invoices/:id/attachments/:attId ─────────────────────────────────
// The file itself. Who may open the document may open its attachments.
const VIEWABLE = /^(application\/pdf|image\/(png|jpe?g))$/i;
export const getInvoiceAttachment = async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT a.file_name, a.mime_type, a.file_data, i.created_by
         FROM invoice_attachments a
         JOIN invoices i ON i.id = a.invoice_id
        WHERE a.id = $1 AND a.invoice_id = $2 AND i.company_id = $3`,
      [Number(req.params.attId), Number(req.params.id), req.user.company_id],
    );
    const att = rows[0];
    if (!att) return handleResponse(res, 404, "Attachment not found");
    if (!req.permissions?.can_view_history && att.created_by !== req.user.id) {
      return handleResponse(res, 403, "You can only open documents you created");
    }
    const name = String(att.file_name || "attachment").replace(/["\\\r\n]/g, "_");
    const mime = att.mime_type || "application/octet-stream";
    res.setHeader("Content-Type", mime);
    res.setHeader(
      "Content-Disposition",
      `${VIEWABLE.test(mime) ? "inline" : "attachment"}; filename="${name.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    );
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(Buffer.from(att.file_data || "", "base64"));
  } catch (err) {
    next(err);
  }
};

// ── GET /api/invoices/:id ─────────────────────────────────────────────────────
export const getInvoiceById = async (req, res, next) => {
  try {
    let invoice = await getInvoiceByIdService(
      parseInt(req.params.id),
      req.user.company_id,
    );
    if (!invoice) return handleResponse(res, 404, "Invoice not found");
    if (!req.permissions?.can_view_history && invoice.created_by !== req.user.id) {
      return handleResponse(res, 403, "You can only open documents you created");
    }
    // Still "submitted" here: ask LHDN for its verdict now. The background
    // sync only follows the last 7 days and pauses while the server sleeps,
    // so a document could otherwise stay "submitted" long after LHDN decided.
    if (invoice.status === "submitted" && invoice.lhdn_uuid) {
      const changed = await Promise.race([
        getDocumentDetails(invoice.lhdn_uuid).then((d) => applyVerdict(
          { id: invoice.id, company_id: invoice.company_id, invoice_number: invoice.invoice_number,
            lhdn_uuid: invoice.lhdn_uuid, consolidation_batch_id: invoice.consolidation_batch_id,
            created_by: invoice.created_by, type_code: invoice.type_code },
          d,
        )),
        new Promise((resolve) => setTimeout(() => resolve(false), 5000)),   // never hold the page up for long
      ]).catch(() => false);
      if (changed) invoice = (await getInvoiceByIdService(invoice.id, req.user.company_id)) || invoice;
    }
    // Its history, for the Activity list on the details page.
    const events = await listEvents(invoice.id, req.user.company_id).catch(() => []);
    // The public MyInvois page for a validated document: the QR code on its PDF.
    let validation_link = null;
    if (invoice.lhdn_uuid && invoice.lhdn_long_id) {
      const creds = await resolveCredentials(req.user.company_id).catch(() => null);
      validation_link = validationLink(environmentOf(creds?.baseUrl) === "production" ? "production" : "sandbox",
        invoice.lhdn_uuid, invoice.lhdn_long_id);
    }
    // How much a credit or refund note can still take back from a validated
    // invoice, after the notes already issued against it.
    const adjustable_amount = invoice.status === "validated" && !invoice.original_invoice_id
      ? await remainingOnOriginal(invoice.id, req.user.company_id).catch(() => null)
      : null;
    // The author of a pending document cannot approve it while someone else
    // in the company can; the page says so instead of offering the button.
    const self_approval_blocked = invoice.status === "pending" && invoice.created_by === req.user.id &&
      !(await canSelfApprove(req.user.company_id, req.user.id).catch(() => true));
    // The credit, debit and refund notes issued against this invoice.
    const adjustment_notes = !invoice.original_invoice_id && ["01", "11"].includes(invoice.type_code)
      ? await notesOnOriginal(invoice.id, req.user.company_id).catch(() => null)
      : null;
    handleResponse(res, 200, "Invoice retrieved", {
      ...invoice, events, validation_link, adjustable_amount, self_approval_blocked, adjustment_notes,
    });
  } catch (err) {
    next(err);
  }
};

// ── POST /api/invoices ────────────────────────────────────────────────────────
/**
 * The shipping address is optional, but a postcode given for it must fit the
 * shipping country's format, as a client's postcode must.
 */
const shippingProblems = (body) => {
  const pc = String(body?.shipping?.postcode ?? "").trim();
  if (!pc) return [];
  const { valid, message } = checkPostcode(pc, body.shipping.countryCode || "MYS");
  return valid ? [] : [`Shipping address: ${message}`];
};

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

    // Validate quantities for both drafts and submissions
    for (const [i, it] of items.entries()) {
      const qty = Number(it.quantity);

      if (!Number.isFinite(qty) || qty <= 0) {
        return handleResponse(
          res,
          400,
          `Line ${i + 1}: Quantity must be greater than zero.`,
        );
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

    const scenarioError = checkScenario(req.body, client);
    if (scenarioError) return handleResponse(res, 400, scenarioError);

    // The server works out every amount itself; the form's totals are only a preview.
    const calc = recalcInvoiceBody(req.body);
    calc.problems.push(...shippingProblems(req.body));
    if (!saveAsDraft && calc.problems.length)
      return handleResponse(res, 400, calc.problems.join("; "), { problems: calc.problems });
    if (calc.differences.length)
      console.warn(`Invoice ${invoiceNumber}: totals recalculated by the server`, calc.differences);

    // A credit or refund note cannot take back more than the original has left.
    if (isAdjustment && !saveAsDraft) {
      const adj = await checkAdjustmentAmount(req.body, companyId);
      if (adj) return handleResponse(res, 400, adj);
    }

    // Every document is saved as a draft first. A document meant for approval
    // then has to pass the full MyInvois check before it moves on.
    const invoice = await createInvoiceService(
      { ...req.body, approvedBy: null },
      companyId,
      req.user.id,
      "draft",
    );

    console.log(
      `✓ Invoice ${invoice.invoice_number} created by user ${req.user.id}`,
    );
    await recordEvent({ invoiceId: invoice.id, companyId, event: EVENTS.CREATED, actor: actorOf(req),
      note: saveAsDraft ? "Saved as a draft" : null });

    if (saveAsDraft) return handleResponse(res, 201, "Invoice created", invoice);

    const moved = await promoteIfValid(invoice.id, companyId, req.user);
    if (!moved.ok) return savedAsDraftResponse(res, invoice, moved.check);

    const saved = await getInvoiceByIdService(invoice.id, companyId);
    if (moved.status === "pending") {
      await recordEvent({ invoiceId: invoice.id, companyId, event: EVENTS.SENT_FOR_APPROVAL, actor: actorOf(req) });
      // The approvers must hear about it, exactly as with Submit for approval.
      notifyInvoiceSubmittedForApproval(saved, req.user.id, req.user.name);
    } else {
      await recordEvent({ invoiceId: invoice.id, companyId, event: EVENTS.APPROVED, actor: actorOf(req),
        note: "Approved by its author: nobody else in the company can approve" });
    }
    handleResponse(res, 201, "Invoice created", { ...saved, warnings: moved.check.warnings });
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

    // Validate quantities for both drafts and submissions
    for (const [i, it] of items.entries()) {
      const qty = Number(it.quantity);

      if (!Number.isFinite(qty) || qty <= 0) {
        return handleResponse(
          res,
          400,
          `Line ${i + 1}: Quantity must be greater than zero.`,
        );
      }
    }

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

    // The server works out every amount itself; the form's totals are only a preview.
    const calc = recalcInvoiceBody(req.body);
    calc.problems.push(...shippingProblems(req.body));
    if (!saveAsDraft && calc.problems.length)
      return handleResponse(res, 400, calc.problems.join("; "), { problems: calc.problems });
    if (calc.differences.length)
      console.warn(`Invoice ${invoiceNumber}: totals recalculated by the server`, calc.differences);

    const typeCode = req.body.typeCode;
    if (["02", "03", "04", "12", "13", "14"].includes(typeCode) && !saveAsDraft) {
      const adj = await checkAdjustmentAmount(req.body, companyId, invoiceId);
      if (adj) return handleResponse(res, 400, adj);
    }

    const before = await pool.query(
      `SELECT status FROM invoices WHERE id = $1 AND company_id = $2`,
      [invoiceId, companyId],
    );
    // The document as it was, to record what this edit changed.
    const beforeDoc = await getInvoiceByIdService(invoiceId, companyId).catch(() => null);
    // Saved as a draft first; a document meant for approval moves on only
    // after it passes the full MyInvois check (promoteIfValid).
    let updated = await updateInvoiceService(
      invoiceId,
      companyId,
      { ...req.body, saveAsDraft: true, userRole: req.user.role },
      req.user.id,
    );
    const afterDoc = await getInvoiceByIdService(invoiceId, companyId).catch(() => null);
    const changes = describeChanges(beforeDoc, afterDoc);
    // Sending a draft exactly as it was saved (Create Invoice after the
    // pre-submission check) is not an edit; the history shows only "Sent".
    if (changes || saveAsDraft) {
      await recordEvent({ invoiceId, companyId, event: EVENTS.EDITED, actor: actorOf(req), changes });
    }

    if (saveAsDraft) return handleResponse(res, 200, "Invoice updated", updated);

    const moved = await promoteIfValid(invoiceId, companyId, req.user);
    if (!moved.ok) return savedAsDraftResponse(res, updated, moved.check);
    updated = await getInvoiceByIdService(invoiceId, companyId);

    const wasStatus = before.rows[0]?.status;
    if (moved.status === "pending" && wasStatus !== "pending") {
      await recordEvent({ invoiceId, companyId, event: EVENTS.SENT_FOR_APPROVAL, actor: actorOf(req),
        note: ["approved", "rejected"].includes(wasStatus) ? "Edited, so it needs approval again" : null });
      // An edit that puts the document (back) into the approval queue tells the
      // approvers; editing one that is already waiting does not repeat it.
      notifyInvoiceSubmittedForApproval(updated, req.user.id, req.user.name);
    } else if (moved.status === "approved") {
      await recordEvent({ invoiceId, companyId, event: EVENTS.APPROVED, actor: actorOf(req),
        note: "Approved by its author: nobody else in the company can approve" });
    }

    handleResponse(res, 200, "Invoice updated", { ...updated, warnings: moved.check.warnings });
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
    await recordEvent({ invoiceId: cancelled.id, companyId: req.user.company_id, event: EVENTS.CANCELLED, actor: actorOf(req) });
    handleResponse(res, 200, "Invoice cancelled", cancelled);
  } catch (err) {
    next(err);
  }
};

// ── PATCH /api/invoices/:id/submit ────────────────────────────────────────────
export const submitForApproval = async (req, res, next) => {
  try {
    const check = await checkDocument(parseInt(req.params.id), req.user.company_id);
    if (!check.valid)
      return handleResponse(
        res,
        422,
        describeIssues(check.errors, "must be fixed before it can be sent for approval"),
        { errors: check.errors, warnings: check.warnings },
      );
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
    await recordEvent({ invoiceId: submitted.id, companyId: req.user.company_id, event: EVENTS.SENT_FOR_APPROVAL, actor: actorOf(req) });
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
    const invoiceId = parseInt(req.params.id);
    const { rows: own } = await pool.query(
      `SELECT created_by FROM invoices WHERE id = $1 AND company_id = $2`,
      [invoiceId, req.user.company_id],
    );
    if (own[0] && own[0].created_by === req.user.id &&
        !(await canSelfApprove(req.user.company_id, req.user.id)))
      return handleResponse(res, 403, SELF_APPROVAL_MESSAGE);

    const check = await checkDocument(invoiceId, req.user.company_id);
    if (!check.valid)
      return handleResponse(
        res,
        422,
        describeIssues(check.errors, "must be fixed before it can be approved. Reject it with these reasons so the author can correct it"),
        { errors: check.errors, warnings: check.warnings },
      );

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
    await recordEvent({ invoiceId: approved.id, companyId: req.user.company_id, event: EVENTS.APPROVED, actor: actorOf(req) });
    notifyInvoiceApproved(approved, req.user.id, req.user.name);

    // Invoice Defaults → "Auto-validate upon approval": send it to LHDN now.
    const lhdn = await autoSubmitAfterApproval(approved.id, req.user.company_id, actorOf(req));
    handleResponse(
      res,
      200,
      lhdn?.message || "Invoice approved for LHDN submission",
      { ...approved, lhdn },
    );
  } catch (err) {
    next(err);
  }
};

/**
 * After an approval: when the company has "Auto-validate upon approval" on
 * (the default, as the setting shows) and is connected to MyInvois, submit
 * the document straight away. Returns what happened, or null when it was not
 * sent (the switch is off). The approval itself always stands: a failed
 * submission leaves the document approved, or "rejected" with LHDN's reasons,
 * exactly as pressing Submit to LHDN would.
 */
export const autoSubmitAfterApproval = async (invoiceId, companyId, actor = null) => {
  const { rows } = await pool.query(`SELECT invoice_settings FROM companies WHERE id = $1`, [companyId]);
  if (rows[0]?.invoice_settings?.autoValidateLhdn === false) return null;
  if (!(await resolveCredentials(companyId).catch(() => null))) {
    return {
      outcome: "not_connected",
      message: "Approved. It was not sent to LHDN because this company is not connected to MyInvois yet; " +
        "use Submit to LHDN once the MyInvois API credentials are added.",
    };
  }
  try {
    const invoice = await loadInvoiceForUbl(invoiceId, companyId);
    const r = await submitApprovedInvoice(invoice, { actor, note: "Sent automatically on approval" });
    if (r.outcome === "invalid_local") {
      return { outcome: "invalid_local", errors: r.errors,
        message: `Approved, but not sent to LHDN: fix ${r.errors.length} issue${r.errors.length === 1 ? "" : "s"} first.` };
    }
    if (r.outcome === "rejected") {
      return { outcome: "rejected", reasons: r.reasons || [], uuid: r.uuid || null,
        message: `Approved and sent, but LHDN rejected it: ${r.message}` };
    }
    const validated = r.outcome === "validated";
    return {
      outcome: r.outcome, uuid: r.uuid, longId: r.longId || null, signed: !!r.signed, pending: !validated,
      message: validated
        ? `Approved and validated by LHDN (${invoice.invoice_number}).`
        : `Approved and sent to LHDN; ${invoice.invoice_number} is still being validated.`,
    };
  } catch (err) {
    console.error("Auto-submit after approval failed:", err.response?.data || err.message);
    return { outcome: "error",
      message: "Approved, but it could not be sent to LHDN just now. Use Submit to LHDN to try again." };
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
    await recordEvent({ invoiceId: rejected.id, companyId: req.user.company_id, event: EVENTS.REJECTED, actor: actorOf(req),
      note: reason || null });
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
    await recordEvent({ invoiceId: resubmitted.id, companyId: req.user.company_id, event: EVENTS.REOPENED, actor: actorOf(req) });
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
    const result = await submitApprovedInvoice(invoice, { actor: actorOf(req) });

    if (result.outcome === "invalid_local") {
      return handleResponse(
        res,
        422,
        `Invoice failed validation — fix ${result.errors.length} issue${result.errors.length === 1 ? "" : "s"} before submitting`,
        { errors: result.errors, warnings: result.warnings },
      );
    }
    if (result.outcome === "rejected") {
      // The document is now "rejected" with LHDN's reasons stored on it:
      // the author reopens it for editing, fixes it and submits again.
      return handleResponse(res, 422, `LHDN rejected: ${result.message}`, {
        lhdnError: result.lhdnError,
        reasons: result.reasons || [],
        uuid: result.uuid || null,
      });
    }

    const validated = result.outcome === "validated";
    handleResponse(
      res,
      200,
      validated
        ? `Invoice ${invoice.invoice_number} was validated by LHDN`
        : `Invoice ${invoice.invoice_number} was accepted by LHDN and is still being validated`,
      {
        uuid: result.uuid,
        longId: result.longId || null,
        submissionUid: result.submissionUid,
        status: result.outcome,
        invoiceNumber: invoice.invoice_number,
        // Version 1.1 documents carry a digital signature; 1.0 do not. The UI
        // shows this so the user can tell which path the document took.
        signed: !!result.signed,
        // Accepted but not yet Valid — not an error, just not finished.
        pending: !validated,
        dateTimeValidated: result.dateTimeValidated || null,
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
    // Still "submitted" here but LHDN has decided (the background sync only
    // follows the last 7 days): record LHDN's verdict now.
    let recorded = false;
    if (invoice.status === "submitted") {
      recorded = await applyVerdict(
        { id: invoice.id, company_id: invoice.company_id, invoice_number: invoice.invoice_number,
          lhdn_uuid: invoice.lhdn_uuid, consolidation_batch_id: invoice.consolidation_batch_id,
          created_by: invoice.created_by, type_code: invoice.type_code },
        details,
      );
    }
    // A buyer's rejection request the background check has not picked up yet.
    if (details?.rejectRequestDateTime && !invoice.lhdn_rejection_requested_at) {
      recorded = (await recordBuyerRejection({
        uuid: invoice.lhdn_uuid, at: details.rejectRequestDateTime,
        reason: details.documentStatusReason, buyerName: details.buyerName,
      })) || recorded;
    }
    handleResponse(res, 200, "LHDN document details retrieved", { ...details, recorded });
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
    // ?period=year|month|week&date=YYYY-MM-DD picks the calendar year, month or
    // Monday-to-Sunday week containing `date` (default: today in Malaysia).
    const range = dashboardRange(req.query.period, req.query.date);
    if (req.query.period && !range) return handleResponse(res, 400, "period must be year, month or week, and date YYYY-MM-DD");
    const data = await getDashboardDataService(companyId, { months, range });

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
      "01": "#2C3237", "02": "#B31919", "03": "#C98A1B", "04": "#8F959A",
      "11": "#4F6D7A", "12": "#D98C8C", "13": "#5E7D63", "14": "#C8C7C0",
    };
    const PALETTE = [
      "#2C3237", "#B31919", "#8F959A", "#C98A1B",
      "#4F6D7A", "#D98C8C", "#5E7D63",
    ];
    const AVATAR = ["#2C3237", "#B31919", "#4F6D7A", "#8F959A", "#5E7D63"];

    const typeTotal = data.types.reduce((s, x) => s + n(x.count), 0);
    const classTotal = data.classes.reduce((s, x) => s + n(x.count), 0);
    const topCount = Math.max(...data.topClients.map((c) => n(c.count)), 1);

    return handleResponse(res, 200, "Dashboard data retrieved", {
      period: range
        ? { type: range.type, from: range.from, to: range.lastDay, label: range.label }
        : { type: "all", from: null, to: null, label: "All time" },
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
        { label: "Invalid", value: n(t.invalid), color: "#B31919" },
        { label: "Cancelled", value: n(t.cancelled), color: "#A8A59C" },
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
    const creds = await resolveSigningCredentials(req.user.company_id);
    if (!creds) {
      return handleResponse(res, 200, "No signing certificate configured", {
        configured: false,
        valid: false,
        message:
          "Documents will be submitted as unsigned version 1.0. Configure a " +
          "certificate to submit signed version 1.1 documents.",
      });
    }

    const info = readCertificateInfo(creds.certPem);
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

    const creds = await resolveSigningCredentials(req.user.company_id);
    if (!creds) {
      return handleResponse(res, 400, "This company has no signing certificate. Upload one on Profile → MyInvois API.", {
        configured: false,
      });
    }

    const doc = buildUblJson(invoice);
    const result = signDocument(doc, creds);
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

// ── GET /api/invoices/:id/lhdn-window ─────────────────────────────────────────
// Whether the 72-hour cancellation window (e-Invoice Guideline §2.3.6) is open.
export const getLhdnWindow = async (req, res, next) => {
  try {
    const invoice = await getInvoiceByIdService(parseInt(req.params.id), req.user.company_id);
    if (!invoice) return handleResponse(res, 404, "Invoice not found");
    handleResponse(res, 200, "LHDN window", {
      ...lhdnWindow(invoice),
      rejectionRequestedAt: invoice.lhdn_rejection_requested_at || null,
      rejectionReason: invoice.lhdn_rejection_reason || null,
    });
  } catch (err) {
    next(err);
  }
};

// ── GET /api/invoices/lhdn-connection[?test=1] ────────────────────────────────
// Admin only. Everything an admin needs to know about the link to MyInvois in
// one place: which environment, whether the Client ID / Secret are set (never
// the values), whether a token can be obtained right now (?test=1), the
// signing certificate, and when the background status check last ran.
export const getLhdnConnection = async (req, res, next) => {
  try {
    const connection = await checkConnection({ test: req.query.test === "1" });
    // This company's own certificate (uploaded on this tab), or the server's
    // .env certificate when it was issued to this company.
    let certificate = { configured: false };
    try {
      certificate = await describeCompanyCertificate(req.user.company_id);
      if (!certificate.configured) {
        const creds = await resolveSigningCredentials(req.user.company_id);
        if (creds) {
          const info = readCertificateInfo(creds.certPem);
          certificate = {
            configured: true, source: "server", valid: !info.isExpired,
            subject: info.subjectName, issuer: info.issuerName, tin: info.tin || null, brn: info.brn || null,
            validTo: info.validTo, daysLeft: Math.floor((new Date(info.validTo) - Date.now()) / 86_400_000),
            problems: [],
          };
        }
      }
    } catch (err) {
      certificate = { configured: true, valid: false, error: err.message };
    }
    const mode = signingMode();
    const { rows } = await pool.query(
      `SELECT invoice_settings FROM companies WHERE id = $1`,
      [req.user.company_id],
    );
    const requested = rows[0]?.invoice_settings?.digitalSignature === true;
    handleResponse(res, 200, "LHDN connection status", {
      ...connection,
      // Only the company owner (who registered the company) may change the
      // credentials; other admins see this panel read-only.
      canEdit: await isCompanyOwner(req.user.id),
      signing: {
        mode,
        // The company's "Digital signature (v1.1)" switch in Invoice Templates.
        requested,
        certificate,
        // What the next submission will be sent as.
        documentVersion:
          mode !== "off" && requested && certificate.configured && certificate.valid !== false &&
          !(certificate.problems || []).length ? "1.1" : "1.0",
      },
      sync: {
        verdictMinutes: VERDICT_SYNC_MINUTES,
        documentMinutes: DOCUMENT_SYNC_MINUTES,
        ...syncState,
      },
    });
  } catch (err) {
    next(err);
  }
};

// ── GET /api/invoices/lhdn-status ─────────────────────────────────────────────
// For every signed-in user (not only admins): is the company connected to
// MyInvois, and who can connect it. Read from the database; MyInvois is not
// asked. Drives the reminder banner and the notes on forms that need LHDN.
export const getLhdnStatus = async (req, res, next) => {
  try {
    const companyId = req.user.company_id;
    if (!companyId) return handleResponse(res, 400, "Account not linked to a company");
    const status = await connectionState(companyId);
    const { rows } = await pool.query(
      `SELECT id, name FROM users WHERE company_id = $1 AND role = 'super_admin' AND is_active = true
        ORDER BY id LIMIT 1`,
      [companyId],
    );
    handleResponse(res, 200, "LHDN connection state", {
      ...status,
      isOwner: rows[0]?.id === req.user.id,
      ownerName: rows[0]?.name ?? null,
      where: CONNECT_WHERE,
    });
  } catch (err) {
    next(err);
  }
};

const isCompanyOwner = async (userId) => {
  const { rows } = await pool.query(`SELECT role FROM users WHERE id = $1`, [userId]);
  return rows[0]?.role === "super_admin";
};

// ── PUT /api/invoices/lhdn-credentials ────────────────────────────────────────
// Company owner only. Body: { clientId, clientSecret1, clientSecret2? }.
// They are saved for the server's environment (LHDN_ENVIRONMENT in .env).
// The values are tried against MyInvois first: credentials MyInvois refuses
// are not saved, so a typing mistake cannot break a working connection.
export const saveLhdnCredentials = async (req, res, next) => {
  try {
    const companyId = req.user.company_id;
    if (!companyId) return handleResponse(res, 400, "Account not linked to a company");
    if (!canEncrypt())
      return handleResponse(res, 500, "Set CREDENTIALS_KEY in backend/.env before saving LHDN credentials.");

    const input = cleanCredentialInput(req.body);
    let checked = true;
    try {
      await requestTokenWith({
        baseUrl: ENVIRONMENTS[input.environment],
        clientId: input.clientId,
        secret1: input.secret1,
        secret2: input.secret2,
      });
    } catch (e) {
      if ([400, 401].includes(e.response?.status)) {
        return handleResponse(res, 422, explainTokenError(e) + " Nothing was saved.");
      }
      // MyInvois could not be reached: save anyway, and say it is unverified.
      checked = false;
    }

    // Store what MyInvois just said, so the panel shows "Connected" at once.
    await saveCredentials(companyId, req.user.id, input,
      checked ? { ok: true, message: "MyInvois accepted the Client ID and Secret." } : null);
    clearTokenCache(companyId);
    console.log(`LHDN credentials saved for company ${companyId} by user ${req.user.id} (${input.environment})`);
    handleResponse(
      res,
      200,
      checked
        ? "Saved. MyInvois accepted the Client ID and Secret."
        : "Saved, but MyInvois could not be reached to check them. Press Test connection later.",
      { verified: checked },
    );
  } catch (err) {
    if (err.statusCode === 400) return handleResponse(res, 400, err.message);
    next(err);
  }
};

// ── DELETE /api/invoices/lhdn-credentials ─────────────────────────────────────
// Company owner only. Removes the company's own credentials.
export const removeLhdnCredentials = async (req, res, next) => {
  try {
    const companyId = req.user.company_id;
    const removed = await deleteCredentials(companyId);
    clearTokenCache(companyId);
    if (removed) console.log(`LHDN credentials removed for company ${companyId} by user ${req.user.id}`);
    handleResponse(res, 200, removed ? "This company's LHDN credentials were removed." : "There were no saved credentials.");
  } catch (err) {
    next(err);
  }
};

// ── PUT /api/invoices/lhdn-certificate ────────────────────────────────────────
// Company owner only. Body: { file: <base64 of the .p12 / .pfx / .pem>, password }.
// The certificate is checked (password, key, dates, TIN and BRN) before it is
// kept; the private key is stored encrypted and the password is not stored.
export const uploadSigningCertificate = async (req, res, next) => {
  try {
    const companyId = req.user.company_id;
    if (!companyId) return handleResponse(res, 400, "Account not linked to a company");
    const b64 = String(req.body?.file || "").replace(/^data:[^,]*,/, "");
    if (b64.length > MAX_CERT_BYTES * 1.4) return handleResponse(res, 400, "This file is too large to be a certificate.");
    const file = Buffer.from(b64, "base64");
    const saved = await saveCompanyCertificate(companyId, req.user.id, file, req.body?.password);
    console.log(`Signing certificate uploaded for company ${companyId} by user ${req.user.id} (valid to ${saved.validTo})`);
    handleResponse(res, 200, "Certificate saved. Documents can now be signed and sent as version 1.1.", saved);
  } catch (err) {
    if (err.statusCode === 400) return handleResponse(res, 400, err.message, err.problems ? { problems: err.problems } : null);
    if (err.statusCode === 500) return handleResponse(res, 500, err.message);
    next(err);
  }
};

// ── DELETE /api/invoices/lhdn-certificate ─────────────────────────────────────
export const removeSigningCertificate = async (req, res, next) => {
  try {
    const removed = await deleteCompanyCertificate(req.user.company_id);
    if (removed) console.log(`Signing certificate removed for company ${req.user.company_id} by user ${req.user.id}`);
    handleResponse(res, 200, removed
      ? "Certificate removed. Documents will be sent unsigned, as version 1.0."
      : "There was no certificate to remove.");
  } catch (err) {
    next(err);
  }
};

// ── POST /api/invoices/:id/lhdn-cancel ────────────────────────────────────────
// Body: { reason }. Cancels a validated document in MyInvois within 72 hours.
// After that LHDN refuses, and the user must issue a credit/debit/refund note.
export const cancelInvoiceInLhdn = async (req, res, next) => {
  try {
    const invoice = await getInvoiceByIdService(parseInt(req.params.id), req.user.company_id);
    if (!invoice) return handleResponse(res, 404, "Invoice not found");
    const cancelled = await cancelInLhdn(invoice, req.body?.reason, req.user);
    handleResponse(res, 200, `Invoice ${invoice.invoice_number} was cancelled in MyInvois`, cancelled);
  } catch (err) {
    if (err.statusCode === 400) return handleResponse(res, 400, err.message);
    next(err);
  }
};
