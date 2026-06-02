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
} from "../models/invoiceModel.js";

import { getClientByIdService } from "../models/clientModel.js";
import pool from "../config/db.js";

const handleResponse = (res, statusCode, message, data = null) =>
  res.status(statusCode).json({ statusCode, message, data });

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