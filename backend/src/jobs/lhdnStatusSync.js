// backend/src/jobs/lhdnStatusSync.js
// ─────────────────────────────────────────────────────────────────────────────
// Picks up what happens in MyInvois after we stop polling:
//   1. a submission still "Submitted" when polling ended gets its verdict
//      (Valid / Invalid), and a consolidated batch follows it;
//   2. documents we issued change state in MyInvois: a buyer requests
//      rejection (72-hour window), or the document is cancelled outside this
//      app, on the MyInvois portal;
//   3. documents other businesses issued TO a company are cached, so the
//      buyer can review and reject them within 72 hours.
//
// Two speeds (see jobs/index.js):
//   - step 1 every 2 minutes: it only looks at our own pending documents
//     (Get Document Details, one call each), so a late verdict reaches the
//     user within minutes;
//   - steps 2 and 3 every 15 minutes: they use Get Recent Documents, which
//     LHDN asks to be called sparingly (12 requests a minute).
// Every change found here raises the same notifications as a change made in
// the app: all admins, plus the document's author.
// ─────────────────────────────────────────────────────────────────────────────

import pool from '../config/db.js';
import { getDocumentDetails, getAllRecentDocuments, runAsCompany } from '../services/lhdnService.js';
import { companiesWithOwnCredentials } from '../services/lhdnCredentials.js';
import { notifyLhdnCancelled, notifyLhdnRejectionRequested } from '../services/notificationService.js';
import { recordLhdnValid, recordLhdnInvalid } from '../services/invoiceSubmission.js';

const HOURS = 36e5;

/** 1. Verdicts for documents left in "submitted". */
export const syncPendingVerdicts = async () => {
  const { rows } = await pool.query(
    `SELECT id, company_id, invoice_number, lhdn_uuid, consolidation_batch_id,
            created_by, type_code
       FROM invoices
      WHERE status = 'submitted' AND lhdn_uuid IS NOT NULL
        AND updated_at > NOW() - INTERVAL '7 days'
      ORDER BY updated_at LIMIT 50`,
  );
  let changed = 0;
  for (const inv of rows) {
    try {
      // Asked with the credentials of the company that issued the document.
      const d = await runAsCompany(inv.company_id, () => getDocumentDetails(inv.lhdn_uuid));
      const status = d?.status;
      if (status === 'Valid') {
        await recordLhdnValid(inv, {
          uuid: inv.lhdn_uuid,
          longId: d.longId || null,
          validatedAt: d.dateTimeValidated || null,
        });
        if (inv.consolidation_batch_id) {
          await pool.query(
            `UPDATE consolidation_batch SET status = 'validated', validated_at = NOW(), updated_at = NOW()
              WHERE id = $1 AND status = 'submitted'`,
            [inv.consolidation_batch_id],
          );
        }
        changed++;
      } else if (status === 'Invalid') {
        const { message } = await runAsCompany(inv.company_id, () => recordLhdnInvalid(inv, inv.lhdn_uuid));
        if (inv.consolidation_batch_id) {
          // A batch-owned document keeps its row as it is; the batch reopens.
          await pool.query(`UPDATE invoices SET status = 'approved' WHERE id = $1 AND status = 'submitted'`, [inv.id]);
          await pool.query(
            `UPDATE consolidation_batch SET status = 'rejected', rejection_reason = $2, updated_at = NOW()
              WHERE id = $1 AND status = 'submitted'`,
            [inv.consolidation_batch_id, `Rejected by LHDN: ${message}`.slice(0, 1000)],
          );
        }
        changed++;
      }
    } catch (err) {
      console.warn(`lhdnStatusSync: ${inv.invoice_number}: ${err.message}`);
    }
  }
  return changed;
};

/**
 * 2. What happened in MyInvois to documents we sent in the last four days
 * (the 72-hour window plus a margin): rejection requests from buyers, and
 * cancellations made outside this app.
 */
/** The MyInvois accounts to read: each company that saved its own credentials. */
export const lhdnAccounts = () => companiesWithOwnCredentials();

/** Runs one step for every account; one account failing does not stop the rest. */
const forEachAccount = async (step) => {
  let total = 0;
  let firstError = null;
  for (const companyId of await lhdnAccounts()) {
    try {
      total += await runAsCompany(companyId, () => step(companyId));
    } catch (err) {
      firstError = firstError || err;
      console.warn(`lhdnStatusSync ${step.name} (company ${companyId}): ${err.message}`);
    }
  }
  if (firstError && total === 0) throw firstError;
  return total;
};

export const syncSentDocuments = () => forEachAccount(syncSentDocumentsFor);

const syncSentDocumentsFor = async () => {
  const now = Date.now();
  const docs = await getAllRecentDocuments({
    direction: 'Sent',
    from: new Date(now - 96 * HOURS),
    to: new Date(now),
  });
  let changed = 0;
  for (const doc of docs) {
    // Cancelled in MyInvois but still validated here → follow it.
    if (String(doc.status).toLowerCase() === 'cancelled') {
      const { rows } = await pool.query(
        `UPDATE invoices SET status = 'cancelled', lhdn_status = 'Cancelled',
                lhdn_cancelled_at = COALESCE($2::timestamp, NOW()),
                lhdn_cancel_reason = COALESCE(lhdn_cancel_reason, $3), updated_at = NOW()
          WHERE lhdn_uuid = $1 AND status IN ('validated', 'submitted')
          RETURNING id, company_id, invoice_number, created_by, type_code, consolidation_batch_id`,
        [doc.uuid, doc.cancelDateTime || null, doc.documentStatusReason || null],
      );
      const inv = rows[0];
      if (!inv) continue;
      if (inv.consolidation_batch_id) {
        await pool.query(
          `UPDATE consolidation_batch
              SET status = 'open', invoice_id = NULL, lhdn_uuid = NULL, submitted_at = NULL,
                  validated_at = NULL, rejection_reason = $2, updated_at = NOW()
            WHERE id = $1`,
          [inv.consolidation_batch_id, `Cancelled in MyInvois: ${String(doc.documentStatusReason || '').slice(0, 250)}`],
        );
      }
      notifyLhdnCancelled(inv, doc.documentStatusReason || null);
      changed++;
      continue;
    }

    // The buyer asked for rejection: the supplier decides whether to cancel.
    if (!doc.rejectRequestDateTime) continue;
    const { rows } = await pool.query(
      `UPDATE invoices SET lhdn_rejection_requested_at = $2::timestamp,
              lhdn_rejection_reason = $3, updated_at = NOW()
        WHERE lhdn_uuid = $1 AND lhdn_rejection_requested_at IS NULL
        RETURNING id, company_id, invoice_number, created_by, type_code`,
      [doc.uuid, doc.rejectRequestDateTime, doc.documentStatusReason || null],
    );
    const inv = rows[0];
    if (!inv) continue;
    notifyLhdnRejectionRequested(inv, doc.buyerName, doc.documentStatusReason);
    changed++;
  }
  return changed;
};

/** 3. Documents received by our companies (matched on buyer TIN). */
export const syncReceivedDocuments = () => forEachAccount(syncReceivedDocumentsFor);

/**
 * One account's received documents. Called with a company id from a logged-in
 * request (the Received page's Refresh), which already runs as that company.
 */
export const syncReceivedDocumentsFor = async (accountCompanyId) => {
  const now = Date.now();
  const docs = await getAllRecentDocuments({
    direction: 'Received',
    from: new Date(now - 7 * 24 * HOURS),
    to: new Date(now),
  });
  if (!docs.length) return 0;
  const { rows: companies } = await pool.query(`SELECT id, UPPER(tin) AS tin FROM companies`);
  const byTin = new Map(companies.map((c) => [c.tin, c.id]));
  let n = 0;
  for (const d of docs) {
    const companyId = byTin.get(String(d.buyerTin || d.receiverId || '').toUpperCase());
    if (!companyId) continue;
    // A company's own account only fills that company's inbox.
    if (accountCompanyId && Number(companyId) !== Number(accountCompanyId)) continue;
    await pool.query(
      `INSERT INTO received_documents
         (company_id, uuid, long_id, internal_id, type_name, supplier_name, supplier_tin, total,
          issued_at, validated_at, status, reject_requested_at, reject_reason, synced_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NOW())
       ON CONFLICT (company_id, uuid) DO UPDATE SET
         status = EXCLUDED.status,
         reject_requested_at = COALESCE(received_documents.reject_requested_at, EXCLUDED.reject_requested_at),
         reject_reason = COALESCE(received_documents.reject_reason, EXCLUDED.reject_reason),
         synced_at = NOW()`,
      [
        companyId, d.uuid, d.longId || null, d.internalId || null, d.typeName || null,
        d.supplierName || null, d.supplierTin || d.issuerTin || null, d.total ?? null,
        d.dateTimeIssued || null, d.dateTimeValidated || null, d.status || null,
        d.rejectRequestDateTime || null, d.documentStatusReason || null,
      ],
    );
    n++;
  }
  return n;
};

/** When each part last ran, for the admin "LHDN connection" panel. */
export const syncState = { verdictsAt: null, documentsAt: null, lastError: null };

const run = async (steps) => {
  if (!(await lhdnAccounts()).length) return; // no credentials anywhere (local dev)
  for (const step of steps) {
    try {
      await step();
      syncState.lastError = null;
    } catch (err) {
      syncState.lastError = `${step.name}: ${err.message}`;
      console.warn(`lhdnStatusSync ${step.name}: ${err.message}`);
    }
  }
};

/** Fast part: verdicts for documents still being validated. */
export const runVerdictSync = async () => {
  await run([syncPendingVerdicts]);
  syncState.verdictsAt = new Date().toISOString();
};

/** Slow part: rejection requests, outside cancellations, received documents. */
export const runDocumentSync = async () => {
  await run([syncSentDocuments, syncReceivedDocuments]);
  syncState.documentsAt = new Date().toISOString();
};

/** Everything, once (used at start-up and by "Sync now"). */
export const runLhdnStatusSync = async () => {
  await runVerdictSync();
  await runDocumentSync();
};
