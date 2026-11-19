// backend/src/controllers/receivedDocumentController.js
// Documents other businesses issued TO this company. The buyer may reject a
// document within 72 hours of validation (e-Invoice Guideline v4.8 §2.3.6);
// after that the supplier has to issue a credit, debit or refund note.

import pool from '../config/db.js';
import { rejectDocument } from '../services/lhdnService.js';
import { syncReceivedDocumentsFor } from '../jobs/lhdnStatusSync.js';
import { resolveCredentials } from '../services/lhdnCredentials.js';
import { LHDN_WINDOW_HOURS } from '../services/invoiceSubmission.js';

const handleResponse = (res, statusCode, message, data = null) =>
  res.status(statusCode).json({ statusCode, message, data });

// A manual refresh calls a rate-limited LHDN API, so it is throttled here.
const REFRESH_EVERY_MS = 5 * 60 * 1000;
// Per company: each company reads its own MyInvois inbox with its own credentials.
const lastRefresh = new Map();

const withWindow = (d, now = Date.now()) => {
  const closes = d.validated_at ? new Date(d.validated_at).getTime() + LHDN_WINDOW_HOURS * 36e5 : 0;
  return {
    ...d,
    reject_closes_at: closes ? new Date(closes).toISOString() : null,
    can_reject: d.status === 'Valid' && !d.reject_requested_at && closes > now,
  };
};

// ── GET /api/received-documents?refresh=true ──────────────────────────────────
export const listReceived = async (req, res, next) => {
  try {
    let refreshed = false;
    const companyId = req.user.company_id;
    // Connected = this company's owner saved its MyInvois credentials.
    const configured = Boolean(await resolveCredentials(companyId));
    if (req.query.refresh === 'true' && configured && Date.now() - (lastRefresh.get(companyId) || 0) > REFRESH_EVERY_MS) {
      lastRefresh.set(companyId, Date.now());
      await syncReceivedDocumentsFor(companyId);
      refreshed = true;
    }
    const { rows } = await pool.query(
      `SELECT id, uuid, long_id, internal_id, type_name, supplier_name, supplier_tin,
              total::float AS total, issued_at, validated_at, status,
              reject_requested_at, reject_reason, synced_at
         FROM received_documents WHERE company_id = $1
        ORDER BY validated_at DESC NULLS LAST, id DESC LIMIT 200`,
      [req.user.company_id],
    );
    handleResponse(res, 200, refreshed ? 'Refreshed from MyInvois' : 'Received documents', {
      documents: rows.map((d) => withWindow(d)),
      lhdnConfigured: configured,
    });
  } catch (err) {
    next(err);
  }
};

// ── POST /api/received-documents/:uuid/reject ─────────────────────────────────
// Body: { reason }
export const rejectReceived = async (req, res, next) => {
  try {
    const reason = String(req.body?.reason || '').trim();
    if (!reason) return handleResponse(res, 400, 'Say why you are rejecting it — the supplier sees this');
    const { rows } = await pool.query(
      `SELECT * FROM received_documents WHERE company_id = $1 AND uuid = $2`,
      [req.user.company_id, req.params.uuid],
    );
    const doc = rows[0];
    if (!doc) return handleResponse(res, 404, 'Document not found');
    const w = withWindow(doc);
    if (!w.can_reject) {
      return handleResponse(
        res,
        400,
        doc.reject_requested_at
          ? 'Rejection has already been requested for this document'
          : 'The 72-hour rejection window has closed. Ask the supplier for a credit, debit or refund note instead.',
      );
    }
    await rejectDocument(doc.uuid, reason);
    const upd = await pool.query(
      `UPDATE received_documents SET reject_requested_at = NOW(), reject_reason = $3
        WHERE company_id = $1 AND uuid = $2 RETURNING *`,
      [req.user.company_id, doc.uuid, reason.slice(0, 300)],
    );
    handleResponse(res, 200, 'Rejection requested. The document stays valid until the supplier cancels it.', withWindow(upd.rows[0]));
  } catch (err) {
    next(err);
  }
};
