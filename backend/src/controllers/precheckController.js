// backend/src/controllers/precheckController.js
// The pre-submission check and the explanations of LHDN rejections.
//
//   GET  /api/invoices/:id/precheck            findings with suggested fixes
//   POST /api/invoices/:id/precheck/feedback   { findingId, source, action }
//   GET  /api/invoices/precheck/stats          applied / dismissed per kind (admins)
//   GET  /api/invoices/:id/lhdn-help           plain-language help for LHDN's reasons

import pool from "../config/db.js";
import { runPrecheck, recordFeedback, feedbackStats } from "../services/precheck.js";
import { explainRejection } from "../services/lhdnErrorGuide.js";
import { getInvoiceByIdService } from "../models/invoiceModel.js";

const handleResponse = (res, statusCode, message, data = null) =>
  res.status(statusCode).json({ status: statusCode, message, data });

const idOf = (req) => Number.parseInt(req.params.id, 10);

/** A creator may always check their own document; anything else needs history. */
const mayOpen = (req, invoice) =>
  invoice.created_by === req.user.id || req.permissions?.can_view_history ||
  ["admin", "super_admin"].includes(req.user.role);

export const getPrecheck = async (req, res, next) => {
  try {
    const id = idOf(req);
    const { rows } = await pool.query(`SELECT created_by FROM invoices WHERE id = $1 AND company_id = $2`, [id, req.user.company_id]);
    if (!rows[0]) return handleResponse(res, 404, "Invoice not found");
    if (!mayOpen(req, rows[0])) return handleResponse(res, 403, "You can only check documents you created");
    const result = await runPrecheck(id, req.user.company_id);
    const { errors, warnings, tips } = result.summary;
    const message = errors
      ? `${errors} problem${errors === 1 ? "" : "s"} must be fixed before sending`
      : warnings || tips ? "Ready to send; some things are worth a look" : "No problems found";
    handleResponse(res, 200, message, result);
  } catch (err) {
    next(err);
  }
};

export const postPrecheckFeedback = async (req, res, next) => {
  try {
    const { findingId, source, action } = req.body || {};
    if (!findingId || !["applied", "dismissed"].includes(action)) {
      return handleResponse(res, 400, "findingId and action (applied or dismissed) are required");
    }
    const id = idOf(req);
    const { rows } = await pool.query(`SELECT id FROM invoices WHERE id = $1 AND company_id = $2`, [id, req.user.company_id]);
    if (!rows[0]) return handleResponse(res, 404, "Invoice not found");
    await recordFeedback({ companyId: req.user.company_id, userId: req.user.id, invoiceId: id, findingId, source, action });
    handleResponse(res, 201, "Recorded");
  } catch (err) {
    next(err);
  }
};

export const getPrecheckStats = async (req, res, next) => {
  try {
    handleResponse(res, 200, "Pre-submission check feedback", await feedbackStats(req.user.company_id));
  } catch (err) {
    next(err);
  }
};

export const getLhdnHelp = async (req, res, next) => {
  try {
    const invoice = await getInvoiceByIdService(idOf(req), req.user.company_id);
    if (!invoice) return handleResponse(res, 404, "Invoice not found");
    let reasons = invoice.lhdn_validation_errors;
    if (typeof reasons === "string") {
      try { reasons = JSON.parse(reasons); } catch { reasons = [reasons]; }
    }
    if (!Array.isArray(reasons)) reasons = [];
    const explanations = await explainRejection(invoice, reasons.map(String));
    handleResponse(res, 200, explanations.length ? "Explanations" : "Nothing to explain", { explanations });
  } catch (err) {
    next(err);
  }
};
