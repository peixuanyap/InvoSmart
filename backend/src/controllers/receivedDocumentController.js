// backend/src/controllers/receivedDocumentController.js
// Documents other businesses issued TO this company. The buyer may reject a
// document within 72 hours of validation (e-Invoice Guideline v4.8 §2.3.6);
// after that the supplier has to issue a credit, debit or refund note.

import pool from '../config/db.js';
import { rejectDocument, getDocument } from '../services/lhdnService.js';
import { summarizeUblJson, documentFormat, validationLink } from '../services/receivedDocumentView.js';
import { syncReceivedDocumentsFor, recordBuyerRejection } from '../jobs/lhdnStatusSync.js';
import { jsonToXml } from '../services/ublBuilder.js';
import { resolveCredentials, environmentOf } from '../services/lhdnCredentials.js';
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
    let found = 0;
    let waitMinutes = 0;
    const companyId = req.user.company_id;
    // Connected = this company's owner saved its MyInvois credentials.
    const configured = Boolean(await resolveCredentials(companyId));
    if (req.query.refresh === 'true' && configured) {
      const since = Date.now() - (lastRefresh.get(companyId) || 0);
      if (since > REFRESH_EVERY_MS) {
        lastRefresh.set(companyId, Date.now());
        found = await syncReceivedDocumentsFor(companyId);
        refreshed = true;
      } else {
        waitMinutes = Math.ceil((REFRESH_EVERY_MS - since) / 60000);
      }
    }
    const { rows } = await pool.query(
      `SELECT id, uuid, long_id, internal_id, type_name, supplier_name, supplier_tin,
              total::float AS total, issued_at, validated_at, status,
              reject_requested_at, reject_reason, synced_at
         FROM received_documents WHERE company_id = $1
        ORDER BY validated_at DESC NULLS LAST, id DESC LIMIT 200`,
      [req.user.company_id],
    );
    handleResponse(res, 200,
      refreshed
        ? `Checked MyInvois: ${found} received document${found === 1 ? '' : 's'} in the last 7 days.`
        : waitMinutes
          ? `MyInvois was checked less than 5 minutes ago (LHDN limits this). Try Refresh again in ${waitMinutes} minute${waitMinutes === 1 ? '' : 's'}.`
          : 'Received documents',
      {
        documents: rows.map((d) => withWindow(d)),
        lhdnConfigured: configured,
        refreshed,
        waitMinutes,
      });
  } catch (err) {
    next(err);
  }
};

/** This company's received document, with the supplier's full document (fetched from LHDN once). */
const loadWithDocument = async (companyId, uuid) => {
  const { rows: [doc] } = await pool.query(
    `SELECT * FROM received_documents WHERE company_id = $1 AND uuid = $2`, [companyId, uuid]);
  if (!doc) return null;
  if (!doc.raw_document) {
    // Get Document (raw): the buyer may read it once it is Valid or Cancelled.
    const lhdn = await getDocument(doc.uuid);
    const raw = typeof lhdn?.document === 'string' ? lhdn.document : JSON.stringify(lhdn?.document ?? null);
    if (lhdn?.document) {
      const { rows: [upd] } = await pool.query(
        `UPDATE received_documents
            SET raw_document = $3, raw_fetched_at = NOW(),
                long_id = COALESCE(long_id, $4), status = COALESCE($5, status)
          WHERE company_id = $1 AND uuid = $2 RETURNING *`,
        [companyId, doc.uuid, raw, lhdn.longId || null, lhdn.status || null]);
      return upd;
    }
  }
  // While the supplier can still cancel it (72 hours from validation), ask
  // LHDN for the current status each time it is opened, so a cancellation
  // shows at once rather than at the next 10-minute check.
  const cancellable = doc.status === 'Valid' && doc.validated_at &&
    Date.now() - new Date(doc.validated_at).getTime() < LHDN_WINDOW_HOURS * 3600e3;
  if (cancellable) {
    try {
      const lhdn = await getDocument(doc.uuid);
      if (lhdn?.status && lhdn.status !== doc.status) {
        const { rows: [upd] } = await pool.query(
          `UPDATE received_documents SET status = $3, synced_at = NOW()
            WHERE company_id = $1 AND uuid = $2 RETURNING *`,
          [companyId, doc.uuid, lhdn.status]);
        return upd;
      }
    } catch { /* LHDN unreachable: show what is stored */ }
  }
  return doc;
};

// ── GET /api/received-documents/:uuid ─────────────────────────────────────────
// The supplier's document, laid out for the details page.
export const getReceived = async (req, res, next) => {
  try {
    const doc = await loadWithDocument(req.user.company_id, req.params.uuid);
    if (!doc) return handleResponse(res, 404, 'Document not found');
    const creds = await resolveCredentials(req.user.company_id);
    const format = doc.raw_document ? documentFormat(doc.raw_document) : null;
    const { raw_document, ...row } = doc;
    handleResponse(res, 200, 'Received document', {
      ...withWindow(row),
      format,
      details: format === 'json' ? summarizeUblJson(raw_document) : null,
      validation_link: validationLink(environmentOf(creds?.baseUrl), doc.uuid, doc.long_id),
    });
  } catch (err) {
    next(err);
  }
};

// ── GET /api/received-documents/:uuid/download?format=json|xml ───────────────
// The document as the supplier submitted it. A JSON document can also be
// downloaded as XML (same UBL, other syntax). The file name says when the
// document is no longer valid, so a cancelled copy is not mistaken for one
// that counts.
export const statusSuffix = (doc) =>
  doc.status === 'Cancelled' ? '_CANCELLED'
    : doc.status === 'Invalid' ? '_INVALID'
      : doc.reject_requested_at ? '_REJECTION-REQUESTED'
        : '';

export const downloadReceived = async (req, res, next) => {
  try {
    const doc = await loadWithDocument(req.user.company_id, req.params.uuid);
    if (!doc) return handleResponse(res, 404, 'Document not found');
    if (!doc.raw_document) return handleResponse(res, 404, 'LHDN has not made this document available yet');
    const original = documentFormat(doc.raw_document);
    const asked = String(req.query?.format || '');
    const wanted = ['json', 'xml'].includes(asked) ? asked : original;
    let body = doc.raw_document;
    if (wanted === 'json') {
      if (original === 'xml') return handleResponse(res, 409, 'The supplier sent this document as XML; download it as XML.');
      try { body = JSON.stringify(JSON.parse(body), null, 2); } catch { /* keep as received */ }
    } else if (original === 'json') {
      try { body = jsonToXml(JSON.parse(body)); }
      catch { return handleResponse(res, 422, 'This document could not be turned into XML; download it as JSON.'); }
    }
    const name = String(doc.internal_id || doc.uuid).replace(/[^\w.-]+/g, '_') + statusSuffix(doc);
    res.setHeader('Content-Type', wanted === 'xml' ? 'application/xml; charset=utf-8' : 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.${wanted}"`);
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
    res.send(body);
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
    // The supplier may be another company in this app: mark its invoice and
    // tell it now, instead of waiting for the next MyInvois check.
    try {
      const { rows: [me] } = await pool.query(`SELECT name FROM companies WHERE id = $1`, [req.user.company_id]);
      await recordBuyerRejection({ uuid: doc.uuid, at: null, reason: reason.slice(0, 300), buyerName: me?.name || null });
    } catch (err) {
      console.warn(`rejectReceived: could not update the supplier's invoice ${doc.uuid}: ${err.message}`);
    }
    const { raw_document, ...row } = upd.rows[0];
    handleResponse(res, 200, 'Rejection requested. The document stays valid until the supplier cancels it.', withWindow(row));
  } catch (err) {
    next(err);
  }
};
