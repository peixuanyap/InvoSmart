// backend/src/jobs/complianceAlerts.js
// ─────────────────────────────────────────────────────────────────────────────
// Proactive compliance alerts: tells people about an LHDN deadline before it
// passes, through the in-app notifications. Runs hourly; each alert is sent
// once per document, kind and deadline (compliance_alerts), so a document
// whose issue date is changed can be alerted again for its new deadline.
//
//   issue_deadline   not yet sent to LHDN, issue date 48–72 hours old:
//                    LHDN only accepts a document within 72 hours of issue.
//   issue_expired    not yet sent, issue date more than 72 hours old: the date
//                    must be changed before it can be submitted.
//   cancel_window    the buyer asked LHDN to reject a validated document and
//                    the 72-hour window to cancel it closes within 24 hours.
//   certificate      the company's digital-signature certificate expires
//                    within 30 days (or has expired).
//
// The consolidated e-Invoice deadline has its own reminders
// (consolidationReminders.js).
// ─────────────────────────────────────────────────────────────────────────────

import pool from "../config/db.js";
import { notify, NOTIFY, usersWithPermission, companyAdmins, documentLink } from "../services/notificationService.js";
import { issuedAt } from "../services/malaysiaTime.js";
import { LHDN_WINDOW_HOURS } from "../services/invoiceSubmission.js";

const HOUR = 36e5;
const NOT_SENT = ["draft", "pending", "approved"];
const DOC = { "01": "Invoice", "02": "Credit note", "03": "Debit note", "04": "Refund note",
  "11": "Self-billed invoice", "12": "Self-billed credit note", "13": "Self-billed debit note", "14": "Self-billed refund note" };
const docName = (d) => `${DOC[String(d.type_code)] || "Document"} ${d.invoice_number}`;

/** Records the alert; false when it was already sent. */
const claim = async (companyId, invoiceId, kind, ref) => {
  const { rowCount } = await pool.query(
    `INSERT INTO compliance_alerts (company_id, invoice_id, kind, ref)
     SELECT $1::int, $2::int, $3::varchar, $4::varchar
      WHERE NOT EXISTS (SELECT 1 FROM compliance_alerts
                         WHERE company_id = $1::int AND invoice_id IS NOT DISTINCT FROM $2::int
                           AND kind = $3::varchar AND ref = $4::varchar)`,
    [companyId, invoiceId, kind, String(ref ?? "")],
  );
  return rowCount > 0;
};

/** Who should hear about a document in this status. */
const audienceFor = async (d) => {
  const approvers = await usersWithPermission(d.company_id, "can_approve_invoices");
  if (d.status === "draft") return [d.created_by];
  if (d.status === "pending") return approvers;
  return [...new Set([...approvers, d.created_by])];          // approved: whoever submits
};

/** Which alert, if any, a not-yet-sent document is due at `now`. Pure, for tests. */
export const issueAlertFor = (d, now = new Date()) => {
  const issued = issuedAt(d.issue_date, d.issue_time);
  if (!issued) return null;
  const age = (now.getTime() - issued.getTime()) / HOUR;
  if (age > 72) return { kind: "issue_expired", hoursLeft: 0 };
  if (age > 48) return { kind: "issue_deadline", hoursLeft: Math.max(1, Math.floor(72 - age)) };
  return null;
};

export const runIssueDateAlerts = async (now = new Date()) => {
  const { rows } = await pool.query(
    `SELECT id, company_id, created_by, status, type_code, invoice_number,
            to_char(issue_date, 'YYYY-MM-DD') AS issue_date, issue_time::text AS issue_time
       FROM invoices
      WHERE status = ANY($1) AND consolidation_batch_id IS NULL
        AND issue_date >= ($2::timestamptz AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 10
        AND issue_date <= ($2::timestamptz AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 1`,
    [NOT_SENT, now.toISOString()],
  );
  let sent = 0;
  for (const d of rows) {
    const a = issueAlertFor(d, now);
    if (!a) continue;
    if (!(await claim(d.company_id, d.id, a.kind, `${d.issue_date} ${d.issue_time}`))) continue;
    const title = a.kind === "issue_expired"
      ? `${docName(d)}: issue date is past LHDN's 72-hour limit`
      : `${docName(d)}: about ${a.hoursLeft} hour${a.hoursLeft === 1 ? "" : "s"} left to submit to LHDN`;
    const body = a.kind === "issue_expired"
      ? "LHDN rejects a document submitted more than 72 hours after its issue date. Change the issue date to today before it is sent."
      : d.status === "pending"
        ? "It is waiting for approval. LHDN only accepts it within 72 hours of the issue date."
        : d.status === "approved"
          ? "It is approved but not yet submitted. LHDN only accepts it within 72 hours of the issue date."
          : "It is still a draft. Send it for approval soon, or change the issue date when it is ready.";
    sent += (await notify({ companyId: d.company_id, userIds: await audienceFor(d), type: NOTIFY.COMPLIANCE_ALERT,
      title, body, link: documentLink(d.type_code, d.id), invoiceId: d.id })) > 0 ? 1 : 0;
  }
  return sent;
};

export const runCancelWindowAlerts = async (now = new Date()) => {
  const { rows } = await pool.query(
    `SELECT id, company_id, created_by, status, type_code, invoice_number, validation_datetime
       FROM invoices
      WHERE status = 'validated' AND lhdn_rejection_requested_at IS NOT NULL
        AND validation_datetime IS NOT NULL
        AND validation_datetime + make_interval(hours => $2) > $1::timestamptz
        AND validation_datetime + make_interval(hours => $2) <= $1::timestamptz + INTERVAL '24 hours'`,
    [now.toISOString(), LHDN_WINDOW_HOURS],
  );
  let sent = 0;
  for (const d of rows) {
    if (!(await claim(d.company_id, d.id, "cancel_window", ""))) continue;
    const closes = new Date(new Date(d.validation_datetime).getTime() + LHDN_WINDOW_HOURS * HOUR);
    const left = Math.max(1, Math.floor((closes.getTime() - now.getTime()) / HOUR));
    sent += (await notify({
      companyId: d.company_id,
      userIds: [...new Set([...(await usersWithPermission(d.company_id, "can_approve_invoices")), d.created_by])],
      type: NOTIFY.COMPLIANCE_ALERT,
      title: `${docName(d)}: buyer asked to reject it; ${left} hour${left === 1 ? "" : "s"} left to cancel`,
      body: "If the buyer is right, cancel it in InvoSmart before the 72-hour window closes. After that, only a credit, debit or refund note can correct it.",
      link: documentLink(d.type_code, d.id), invoiceId: d.id,
    })) > 0 ? 1 : 0;
  }
  return sent;
};

export const runCertificateAlerts = async (now = new Date()) => {
  const { rows } = await pool.query(
    `SELECT company_id, to_char(valid_to, 'YYYY-MM-DD') AS valid_to
       FROM company_signing_certificates
      WHERE valid_to IS NOT NULL AND valid_to <= $1::timestamptz + INTERVAL '30 days'`,
    [now.toISOString()],
  );
  let sent = 0;
  for (const c of rows) {
    if (!(await claim(c.company_id, null, "certificate", c.valid_to))) continue;
    const { rows: owners } = await pool.query(
      `SELECT id FROM users WHERE company_id = $1 AND role = 'super_admin' AND is_active = TRUE`, [c.company_id]);
    const expired = new Date(c.valid_to) <= now;
    sent += (await notify({
      companyId: c.company_id,
      userIds: owners.length ? owners.map((o) => o.id) : await companyAdmins(c.company_id),
      type: NOTIFY.COMPLIANCE_ALERT,
      title: expired ? "Your digital-signature certificate has expired" : `Your digital-signature certificate expires on ${c.valid_to}`,
      body: "Documents signed with an expired certificate are rejected by LHDN. Upload the renewed certificate in Profile → MyInvois API.",
      link: "/profile",
    })) > 0 ? 1 : 0;
  }
  return sent;
};

export const runComplianceAlerts = async (now = new Date()) => {
  const issue = await runIssueDateAlerts(now);
  const cancel = await runCancelWindowAlerts(now);
  const cert = await runCertificateAlerts(now);
  return { issue, cancel, cert };
};
