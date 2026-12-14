// backend/src/services/notificationService.js
// ─────────────────────────────────────────────────────────────────────────────
// In-app notifications
//
// Model: fan-out on write. When something happens, one row is inserted per
// recipient. That costs a little more at write time but makes the two hot reads
// trivial — "my unread count" and "my recent notifications" are both a single
// indexed lookup on user_id, and each recipient marks their own copy read
// without affecting anyone else.
//
// Two rules govern every notify() call:
//   1. Never notify the actor about their own action. Being told "you approved
//      this invoice" a second after clicking Approve is noise.
//   2. Route by permission, not by role name. Whoever can approve invoices gets
//      approval requests, whatever their role is called.
// ─────────────────────────────────────────────────────────────────────────────

import pool from "../config/db.js";

/** Notification types. Kept as constants so the UI can filter and style them. */
export const NOTIFY = {
  // Approval workflow
  INVOICE_SUBMITTED_FOR_APPROVAL: "invoice_submitted_for_approval",
  INVOICE_APPROVED: "invoice_approved",
  INVOICE_REJECTED: "invoice_rejected",

  // LHDN lifecycle
  LHDN_VALIDATED: "lhdn_validated",
  LHDN_REJECTED: "lhdn_rejected",
  LHDN_PENDING: "lhdn_pending",
  LHDN_CANCELLED: "lhdn_cancelled",
  LHDN_REJECTION_REQUESTED: "lhdn_rejection_requested",

  // Received from suppliers (MyInvois "Received")
  DOCUMENT_RECEIVED: "document_received",
  RECEIVED_CANCELLED: "received_cancelled",

  // Consolidated e-Invoices
  CONSOLIDATION_DUE: "consolidation_due",

  // Documents
  ADJUSTMENT_CREATED: "adjustment_created",

  // Team
  USER_JOINED: "user_joined",
  OWNERSHIP_TRANSFERRED: "ownership_transferred",
  USER_INVITED: "user_invited",

  // System
  VALIDATION_FAILED: "validation_failed",

  // Compliance deadlines (jobs/complianceAlerts.js)
  COMPLIANCE_ALERT: "compliance_alert",
};

const SEVERITY = {
  [NOTIFY.INVOICE_SUBMITTED_FOR_APPROVAL]: "info",
  [NOTIFY.INVOICE_APPROVED]: "success",
  [NOTIFY.INVOICE_REJECTED]: "warning",
  [NOTIFY.LHDN_VALIDATED]: "success",
  [NOTIFY.LHDN_REJECTED]: "error",
  [NOTIFY.LHDN_PENDING]: "info",
  [NOTIFY.LHDN_CANCELLED]: "warning",
  [NOTIFY.LHDN_REJECTION_REQUESTED]: "warning",
  [NOTIFY.DOCUMENT_RECEIVED]: "info",
  [NOTIFY.RECEIVED_CANCELLED]: "warning",
  [NOTIFY.CONSOLIDATION_DUE]: "warning",
  [NOTIFY.ADJUSTMENT_CREATED]: "info",
  [NOTIFY.USER_JOINED]: "info",
  [NOTIFY.OWNERSHIP_TRANSFERRED]: "warning",
  [NOTIFY.USER_INVITED]: "info",
  [NOTIFY.VALIDATION_FAILED]: "warning",
  [NOTIFY.COMPLIANCE_ALERT]: "warning",
};

/**
 * Creates one notification row per recipient.
 *
 * Deliberately never throws: a notification failing must not roll back the
 * business action that triggered it. An invoice that submitted successfully
 * should stay submitted even if the notification insert fails.
 *
 * @param {object} p
 * @param {number}   p.companyId
 * @param {number[]} p.userIds    recipients
 * @param {string}   p.type       one of NOTIFY
 * @param {string}   p.title      short headline
 * @param {string}  [p.body]      supporting detail
 * @param {string}  [p.link]      in-app route to open on click
 * @param {number}  [p.invoiceId] back-reference
 * @param {number}  [p.actorId]   who caused it — excluded from recipients
 * @returns {Promise<number>} rows inserted
 */
export const notify = async ({
  companyId,
  userIds = [],
  type,
  title,
  body = null,
  link = null,
  invoiceId = null,
  actorId = null,
}) => {
  try {
    // Rule 1: never notify someone about their own action.
    const recipients = [...new Set(userIds)].filter(
      (id) => id && Number(id) !== Number(actorId),
    );
    if (!recipients.length) return 0;

    const severity = SEVERITY[type] || "info";

    // One multi-row INSERT rather than a loop — a single round trip regardless
    // of how many people are being notified.
    const values = [];
    const params = [];
    recipients.forEach((uid, i) => {
      const b = i * 8;
      values.push(
        `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8})`,
      );
      params.push(companyId, uid, type, title, body, link, invoiceId, severity);
      // actor_id appended after, see below
    });

    // actor_id is constant across rows, so append it once and reference it.
    params.push(actorId);
    const actorIdx = params.length;

    const { rowCount } = await pool.query(
      `INSERT INTO notifications
         (company_id, user_id, type, title, body, link, invoice_id, severity, actor_id)
       VALUES ${values
         .map((v) => v.slice(0, -1) + `,$${actorIdx})`)
         .join(",")}`,
      params,
    );
    return rowCount;
  } catch (err) {
    // Log and swallow — see the note above.
    console.error("Notification insert failed:", err.message);
    return 0;
  }
};

/**
 * Fills in the invoice fields the message templates need.
 *
 * Callers pass whatever their UPDATE returned, which historically was just
 * (id, status) — leaving the amount, client and invoice number undefined and
 * producing bodies like "submitted MYR 0.00 for a client". Rather than make
 * every caller remember the full column list, missing pieces are resolved here.
 *
 * Returns the invoice unchanged when it already carries what is needed, so the
 * common path costs no extra query.
 */
export const enrichInvoice = async (invoice) => {
  if (!invoice?.id) return invoice;

  const complete =
    invoice.invoice_number !== undefined &&
    invoice.company_id !== undefined &&
    invoice.created_by !== undefined &&
    invoice.client_name !== undefined &&
    invoice.total_payable_amount !== undefined;
  if (complete) return invoice;

  try {
    const { rows } = await pool.query(
      `SELECT i.id, i.company_id, i.invoice_number, i.created_by, i.approved_by,
              i.type_code, i.total_payable_amount, i.currency_code, i.status,
              c.name AS client_name
         FROM invoices i
         LEFT JOIN clients c ON c.id = i.client_id
        WHERE i.id = $1`,
      [invoice.id],
    );
    // Caller-supplied values win: they reflect the state just written.
    return rows[0] ? { ...rows[0], ...invoice } : invoice;
  } catch (err) {
    console.error("Notification enrich failed:", err.message);
    return invoice;
  }
};


/**
 * Route for a document, by type code.
 *
 * Adjustment notes are NOT under /invoices — the frontend routes them by type
 * (/credit-notes, /debit-notes, /refunds). A link to /adjustments/:id has no
 * matching route and falls through to the dashboard, which is what every
 * adjustment notification used to do.
 */
export const documentLink = (typeCode, id) => {
  switch (String(typeCode ?? "")) {
    case "02": case "12": return `/credit-notes/${id}`;
    case "03": case "13": return `/debit-notes/${id}`;
    case "04": case "14": return `/refunds/${id}`;
    default:              return `/invoices/${id}`;
  }
};

// ── Recipient helpers ────────────────────────────────────────────────────────

/**
 * Everyone in the company holding a given permission.
 *
 * Routes by capability rather than role name, so a company that renames or adds
 * roles keeps working without a code change.
 */
const ALLOWED_PERMISSIONS = new Set([
  'can_upload', 'can_export', 'can_view_history', 'can_invite_users',
  'can_manage_users', 'can_manage_companies', 'can_approve_invoices',
]);

export const usersWithPermission = async (companyId, permission) => {
  // The permission is interpolated into the SQL as a column name, so it is
  // whitelisted rather than parameterised — it must never come from a request.
  if (!ALLOWED_PERMISSIONS.has(permission)) {
    console.error(`usersWithPermission: unknown permission "${permission}"`);
    return [];
  }
  try {
    const { rows } = await pool.query(
      // Owners and admins hold every permission by role, whether or not they
      // have a permissions row, so they are always included.
      `SELECT u.id
         FROM users u
         LEFT JOIN permissions p ON p.id = u.permissions_id
        WHERE u.company_id = $1
          AND u.is_active = true
          AND (u.role IN ('admin', 'super_admin') OR p.${permission} = true)`,
      [companyId],
    );
    return rows.map((r) => r.id);
  } catch (err) {
    console.error("usersWithPermission failed:", err.message);
    return [];
  }
};

/** Everyone active in the company. */
export const allCompanyUsers = async (companyId) => {
  try {
    const { rows } = await pool.query(
      `SELECT id FROM users WHERE company_id = $1 AND is_active = true`,
      [companyId],
    );
    return rows.map((r) => r.id);
  } catch (err) {
    console.error("allCompanyUsers failed:", err.message);
    return [];
  }
};

/**
 * The people with a direct stake in one invoice: whoever created it and
 * whoever approved it.
 */
export const invoiceStakeholders = async (invoiceId) => {
  try {
    const { rows } = await pool.query(
      `SELECT created_by, approved_by FROM invoices WHERE id = $1`,
      [invoiceId],
    );
    if (!rows[0]) return [];
    return [rows[0].created_by, rows[0].approved_by].filter(Boolean);
  } catch (err) {
    console.error("invoiceStakeholders failed:", err.message);
    return [];
  }
};

/** The company's administrators (role admin or super_admin). */
export const companyAdmins = async (companyId) => {
  try {
    const { rows } = await pool.query(
      `SELECT id FROM users
        WHERE company_id = $1 AND is_active = true
          AND role IN ('admin', 'super_admin')`,
      [companyId],
    );
    return rows.map((r) => r.id);
  } catch (err) {
    console.error("companyAdmins failed:", err.message);
    return [];
  }
};

/**
 * Who hears what LHDN says about a submitted document:
 *   - every administrator of the company, for every document;
 *   - the document's author, for their own documents only.
 * Other staff are not told about documents they did not write.
 */
export const lhdnAudience = async (invoice) => {
  const admins = await companyAdmins(invoice.company_id);
  return [...new Set([...admins, invoice.created_by].filter(Boolean))];
};

// ── Reads ────────────────────────────────────────────────────────────────────

/**
 * A user's notifications, newest first.
 * @param {object} opts
 * @param {boolean} [opts.unreadOnly]
 * @param {number}  [opts.limit]
 * @param {number}  [opts.before] id-based cursor for "load more"
 */
export const listNotifications = async (
  userId,
  { unreadOnly = false, limit = 20, before = null } = {},
) => {
  const params = [userId];
  let where = `n.user_id = $1`;

  if (unreadOnly) where += ` AND n.read_at IS NULL`;
  if (before) {
    params.push(before);
    where += ` AND n.id < $${params.length}`;
  }
  params.push(Math.min(Math.max(limit, 1), 100));

  const { rows } = await pool.query(
    `SELECT n.id, n.type, n.title, n.body, n.link, n.invoice_id,
            n.severity, n.read_at, n.created_at,
            a.name AS actor_name
       FROM notifications n
       LEFT JOIN users a ON a.id = n.actor_id
      WHERE ${where}
      ORDER BY n.created_at DESC, n.id DESC
      LIMIT $${params.length}`,
    params,
  );
  return rows;
};

/** Unread count for the badge. */
export const unreadCount = async (userId) => {
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS c
       FROM notifications
      WHERE user_id = $1 AND read_at IS NULL`,
    [userId],
  );
  return rows[0]?.c ?? 0;
};

/** Marks specific notifications read. Scoped to the user so ids can't leak. */
export const markRead = async (userId, ids) => {
  if (!ids?.length) return 0;
  const { rowCount } = await pool.query(
    `UPDATE notifications
        SET read_at = NOW()
      WHERE user_id = $1 AND id = ANY($2::int[]) AND read_at IS NULL`,
    [userId, ids],
  );
  return rowCount;
};

/** Marks everything read. */
export const markAllRead = async (userId) => {
  const { rowCount } = await pool.query(
    `UPDATE notifications SET read_at = NOW()
      WHERE user_id = $1 AND read_at IS NULL`,
    [userId],
  );
  return rowCount;
};

/** Deletes one notification (the user dismissing it). */
export const deleteNotification = async (userId, id) => {
  const { rowCount } = await pool.query(
    `DELETE FROM notifications WHERE user_id = $1 AND id = $2`,
    [userId, id],
  );
  return rowCount;
};

// ── Event builders ───────────────────────────────────────────────────────────
// Each wraps notify() with the right recipients, wording and link, so callers
// state what happened rather than who needs telling.

const money = (n, cur = "MYR") =>
  `${cur} ${Number(n || 0).toLocaleString("en-MY", { minimumFractionDigits: 2 })}`;

/** An invoice was submitted for approval → tell the approvers. */
export const notifyInvoiceSubmittedForApproval = async (invoice, actorId, actorName) => {
  const inv = await enrichInvoice(invoice);
  return notify({
    companyId: inv.company_id,
    userIds: await usersWithPermission(inv.company_id, "can_approve_invoices"),
    type: NOTIFY.INVOICE_SUBMITTED_FOR_APPROVAL,
    title: `Invoice ${inv.invoice_number} needs approval`,
    body: `${actorName || "A colleague"} submitted ${money(
      inv.total_payable_amount,
      inv.currency_code,
    )} for ${inv.client_name || "a client"}.`,
    link: documentLink(inv.type_code, inv.id),
    invoiceId: inv.id,
    actorId,
  });
};

/** An invoice was approved → tell its author, and every admin. */
export const notifyInvoiceApproved = async (invoice, actorId, actorName) => {
  const inv = await enrichInvoice(invoice);
  return notify({
    companyId: inv.company_id,
    userIds: await lhdnAudience(inv),
    type: NOTIFY.INVOICE_APPROVED,
    title: `Invoice ${inv.invoice_number} approved`,
    body: `${actorName || "An approver"} approved it. It can now be submitted to LHDN.`,
    link: documentLink(inv.type_code, inv.id),
    invoiceId: inv.id,
    actorId,
  });
};

/** An invoice was rejected by an approver → tell its author and every admin, with the reason. */
export const notifyInvoiceRejected = async (invoice, reason, actorId, actorName) => {
  const inv = await enrichInvoice(invoice);
  return notify({
    companyId: inv.company_id,
    userIds: await lhdnAudience(inv),
    type: NOTIFY.INVOICE_REJECTED,
    title: `Invoice ${inv.invoice_number} was rejected`,
    body: reason
      ? `${actorName || "An approver"} rejected it: ${reason}`
      : `${actorName || "An approver"} rejected it.`,
    link: documentLink(inv.type_code, inv.id),
    invoiceId: inv.id,
    actorId,
  });
};

/**
 * LHDN validated the document → tell every admin, and the author.
 *
 * No actorId: this is the outcome of an external system, not a person's action,
 * so even the user who pressed Submit should hear about it.
 */
export const notifyLhdnValidated = async (invoice, uuid) => {
  const inv = await enrichInvoice(invoice);
  return notify({
    companyId: inv.company_id,
    userIds: await lhdnAudience(inv),
    type: NOTIFY.LHDN_VALIDATED,
    title: `${inv.invoice_number} validated by LHDN`,
    body: uuid ? `MyInvois UUID: ${uuid}` : "The document passed LHDN validation.",
    link: documentLink(inv.type_code, inv.id),
    invoiceId: inv.id,
  });
};

/** LHDN rejected the document (Invalid) → tell every admin and the author, with the reason. */
export const notifyLhdnRejected = async (invoice, reason) => {
  const inv = await enrichInvoice(invoice);
  return notify({
    companyId: inv.company_id,
    userIds: await lhdnAudience(inv),
    type: NOTIFY.LHDN_REJECTED,
    title: `${inv.invoice_number} rejected by LHDN`,
    body:
      (reason ? String(reason).slice(0, 400) + " " : "LHDN validation failed. ") +
      "Open the document, reopen it for editing, fix it and submit again.",
    link: documentLink(inv.type_code, inv.id),
    invoiceId: inv.id,
  });
};

/** Submitted but still validating after the polling window closed. */
export const notifyLhdnPending = async (invoice) => {
  const inv = await enrichInvoice(invoice);
  return notify({
    companyId: inv.company_id,
    userIds: await lhdnAudience(inv),
    type: NOTIFY.LHDN_PENDING,
    title: `${inv.invoice_number} is awaiting LHDN validation`,
    body: "The document was accepted and is still being validated. Check back shortly.",
    link: documentLink(inv.type_code, inv.id),
    invoiceId: inv.id,
  });
};

/**
 * A validated document was cancelled in MyInvois → tell every admin and the
 * author. `actorId` is whoever cancelled it in this app (they are not told
 * about their own action); leave it empty when the cancellation was made
 * outside the app, on the MyInvois portal.
 */
export const notifyLhdnCancelled = async (invoice, reason, actorId = null, actorName = null) => {
  const inv = await enrichInvoice(invoice);
  const who = actorId ? actorName || "A colleague" : "It was cancelled on the MyInvois portal";
  return notify({
    companyId: inv.company_id,
    userIds: await lhdnAudience(inv),
    type: NOTIFY.LHDN_CANCELLED,
    title: `${inv.invoice_number} cancelled in MyInvois`,
    body: actorId
      ? `${who} cancelled it${reason ? `: ${String(reason).slice(0, 300)}` : "."}`
      : `${who}${reason ? `: ${String(reason).slice(0, 300)}` : "."}`,
    link: documentLink(inv.type_code, inv.id),
    invoiceId: inv.id,
    actorId,
  });
};

/** The buyer asked LHDN to reject a document we issued (72-hour window). */
export const notifyLhdnRejectionRequested = async (invoice, buyerName, reason) => {
  const inv = await enrichInvoice(invoice);
  return notify({
    companyId: inv.company_id,
    userIds: await lhdnAudience(inv),
    type: NOTIFY.LHDN_REJECTION_REQUESTED,
    title: `Buyer asked to reject ${inv.invoice_number}`,
    body: `${buyerName || "The buyer"}: ${reason || "no reason given"}. Cancel it within 72 hours of validation if you agree.`,
    link: documentLink(inv.type_code, inv.id),
    invoiceId: inv.id,
  });
};

/** Money line for a received document: "RM 1,060.00". */
const receivedAmount = (doc) =>
  doc.total != null && Number.isFinite(Number(doc.total))
    ? `RM ${Number(doc.total).toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : null;

/**
 * A supplier's e-Invoice to this company appeared in MyInvois → tell everyone
 * who can open the Received page. Found by the background check (or a
 * Refresh), so there is no actor to leave out.
 */
export const notifyDocumentReceived = async (companyId, doc) =>
  notify({
    companyId,
    userIds: await usersWithPermission(companyId, "can_view_history"),
    type: NOTIFY.DOCUMENT_RECEIVED,
    title: `New ${String(doc.type_name || "e-Invoice").toLowerCase()} from ${doc.supplier_name || "a supplier"}`, // supplier_name: who sent it
    body: [[doc.internal_id, receivedAmount(doc)].filter(Boolean).join(", "),
      "Review it; you can reject it within 72 hours of validation."].filter(Boolean).join(". "),
    link: `/received/${encodeURIComponent(doc.uuid)}`,
  });

/** A supplier cancelled an e-Invoice it had issued to this company. */
export const notifyReceivedCancelled = async (companyId, doc, reason = null) =>
  notify({
    companyId,
    userIds: await usersWithPermission(companyId, "can_view_history"),
    type: NOTIFY.RECEIVED_CANCELLED,
    title: `${doc.supplier_name || "A supplier"} cancelled ${doc.internal_id || "an e-Invoice"} sent to you`,
    body: reason ? `Reason: ${String(reason).slice(0, 300)}` : "It is no longer valid in MyInvois.",
    link: `/received/${encodeURIComponent(doc.uuid)}`,
  });

/** A credit / debit / refund note was raised against an invoice. */
export const notifyAdjustmentCreated = async (adjustment, originalNumber, actorId, actorName) => {
  const inv = await enrichInvoice(adjustment);
  const label =
    { "02": "Credit note", "03": "Debit note", "04": "Refund note",
      "12": "Self-billed credit note", "13": "Self-billed debit note",
      "14": "Self-billed refund note" }[inv.type_code] || "Adjustment";
  return notify({
    companyId: inv.company_id,
    userIds: await usersWithPermission(inv.company_id, "can_approve_invoices"),
    type: NOTIFY.ADJUSTMENT_CREATED,
    title: `${label} ${inv.invoice_number} created`,
    body: `${actorName || "A colleague"} raised it against ${originalNumber || "an invoice"}.`,
    link: documentLink(inv.type_code, inv.id),
    invoiceId: inv.id,
    actorId,
  });
};

/** A teammate accepted their invitation. */
export const notifyUserJoined = async (companyId, newUserName, newUserId) =>
  notify({
    companyId,
    userIds: await usersWithPermission(companyId, "can_manage_users"),
    type: NOTIFY.USER_JOINED,
    title: `${newUserName} joined the team`,
    body: "They now have access to the workspace.",
    link: "/admin/users",
    actorId: newUserId,
  });

/** Ownership of the company changed hands → tell the new owner and every admin. */
export const notifyOwnershipTransferred = async (companyId, fromUser, toUser) =>
  notify({
    companyId,
    userIds: await companyAdmins(companyId),
    type: NOTIFY.OWNERSHIP_TRANSFERRED,
    title: `${toUser.name || "A new owner"} is now the company owner`,
    body: `${fromUser.name || "The previous owner"} transferred ownership and is now an admin. Only the owner can manage admins and the LHDN credentials.`,
    link: "/user-management",
    actorId: fromUser.id,
  });

export default notify;