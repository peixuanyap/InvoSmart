// backend/src/jobs/lhdnStatusSync.js
// ─────────────────────────────────────────────────────────────────────────────
// Picks up what happens in MyInvois after we stop polling:
//   1. a submission still "Submitted" when polling ended gets its verdict
//      (Valid / Invalid), and a consolidated batch follows it;
//   2. a buyer requests rejection of a document we issued (72-hour window) —
//      the supplier is told, so they can cancel it or keep it;
//   3. documents other businesses issued TO a company are cached, so the
//      buyer can review and reject them within 72 hours.
// Runs every 30 minutes. Get Recent Documents is rate-limited by LHDN, so it
// is called at most twice per run.
// ─────────────────────────────────────────────────────────────────────────────

import pool from '../config/db.js';
import { getDocumentDetails, getRecentDocuments } from '../services/lhdnService.js';
import { notify, NOTIFY, usersWithPermission } from '../services/notificationService.js';

const HOURS = 36e5;

/** 1. Verdicts for documents left in "submitted". */
export const syncPendingVerdicts = async () => {
  const { rows } = await pool.query(
    `SELECT id, company_id, invoice_number, lhdn_uuid, consolidation_batch_id
       FROM invoices
      WHERE status = 'submitted' AND lhdn_uuid IS NOT NULL
        AND updated_at > NOW() - INTERVAL '7 days'
      ORDER BY updated_at LIMIT 50`,
  );
  for (const inv of rows) {
    try {
      const d = await getDocumentDetails(inv.lhdn_uuid);
      const status = d?.status;
      if (status === 'Valid') {
        await pool.query(
          `UPDATE invoices SET status = 'validated', lhdn_status = 'Valid',
                  validation_datetime = COALESCE($2::timestamp, validation_datetime),
                  lhdn_long_id = COALESCE($3, lhdn_long_id), updated_at = NOW()
            WHERE id = $1`,
          [inv.id, d.dateTimeValidated || null, d.longId || null],
        );
        if (inv.consolidation_batch_id) {
          await pool.query(
            `UPDATE consolidation_batch SET status = 'validated', validated_at = NOW(), updated_at = NOW()
              WHERE id = $1 AND status = 'submitted'`,
            [inv.consolidation_batch_id],
          );
        }
      } else if (status === 'Invalid') {
        await pool.query(
          `UPDATE invoices SET lhdn_status = 'Invalid', status = 'approved', updated_at = NOW() WHERE id = $1`,
          [inv.id],
        );
        if (inv.consolidation_batch_id) {
          await pool.query(
            `UPDATE consolidation_batch SET status = 'rejected', rejection_reason = $2, updated_at = NOW()
              WHERE id = $1 AND status = 'submitted'`,
            [inv.consolidation_batch_id, 'LHDN marked the document Invalid — open the invoice for the validation errors'],
          );
        }
      }
    } catch (err) {
      console.warn(`lhdnStatusSync: ${inv.invoice_number}: ${err.message}`);
    }
  }
};

/** 2. Rejection requests from buyers on documents we sent. */
export const syncRejectionRequests = async () => {
  const now = Date.now();
  const data = await getRecentDocuments({
    direction: 'Sent',
    from: new Date(now - 96 * HOURS),
    to: new Date(now),
    status: 'Valid',
  });
  for (const doc of data?.result || []) {
    if (!doc.rejectRequestDateTime) continue;
    const { rows } = await pool.query(
      `UPDATE invoices SET lhdn_rejection_requested_at = $2::timestamp,
              lhdn_rejection_reason = $3, updated_at = NOW()
        WHERE lhdn_uuid = $1 AND lhdn_rejection_requested_at IS NULL
        RETURNING id, company_id, invoice_number`,
      [doc.uuid, doc.rejectRequestDateTime, doc.documentStatusReason || null],
    );
    const inv = rows[0];
    if (!inv) continue;
    notify({
      companyId: inv.company_id,
      userIds: await usersWithPermission(inv.company_id, 'can_approve_invoices'),
      type: NOTIFY.LHDN_REJECTION_REQUESTED,
      title: `Buyer asked to reject ${inv.invoice_number}`,
      body: `${doc.buyerName || 'The buyer'}: ${doc.documentStatusReason || 'no reason given'}. Cancel it within 72 hours of validation if you agree.`,
      link: `/invoices/${inv.id}`,
      invoiceId: inv.id,
    });
  }
};

/** 3. Documents received by our companies (matched on buyer TIN). */
export const syncReceivedDocuments = async () => {
  const now = Date.now();
  const data = await getRecentDocuments({
    direction: 'Received',
    from: new Date(now - 7 * 24 * HOURS),
    to: new Date(now),
  });
  const docs = data?.result || [];
  if (!docs.length) return 0;
  const { rows: companies } = await pool.query(`SELECT id, UPPER(tin) AS tin FROM companies`);
  const byTin = new Map(companies.map((c) => [c.tin, c.id]));
  let n = 0;
  for (const d of docs) {
    const companyId = byTin.get(String(d.buyerTin || d.receiverId || '').toUpperCase());
    if (!companyId) continue;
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

export const runLhdnStatusSync = async () => {
  if (!process.env.LHDN_BASE_URL) return; // not configured (local dev)
  for (const step of [syncPendingVerdicts, syncRejectionRequests, syncReceivedDocuments]) {
    try {
      await step();
    } catch (err) {
      console.warn(`lhdnStatusSync ${step.name}: ${err.message}`);
    }
  }
};
