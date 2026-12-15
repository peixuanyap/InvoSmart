// backend/src/services/documentEvents.js
// ─────────────────────────────────────────────────────────────────────────────
// A document's history: one row per action, never changed afterwards.
//
// The invoices row only holds where a document stands now (an edit overwrites
// it, a resubmission clears the rejection reason, a second approval replaces
// the first). This table keeps every step, who took it and when, so the
// details page can show the whole story and it can be audited later.
//
// Writing an event never throws: the action it records has already happened,
// and a failed history row must not turn a successful approval into an error.
// ─────────────────────────────────────────────────────────────────────────────

import pool from "../config/db.js";

export const EVENTS = {
  CREATED: "created",
  EDITED: "edited",
  SENT_FOR_APPROVAL: "sent_for_approval",
  APPROVED: "approved",
  REJECTED: "rejected",                     // by an approver in InvoSmart
  REOPENED: "reopened",                     // rejected → draft, to fix it
  CANCELLED: "cancelled",                   // before it went to LHDN
  SUBMITTED_TO_LHDN: "submitted_to_lhdn",
  LHDN_VALIDATED: "lhdn_validated",
  LHDN_INVALID: "lhdn_invalid",
  LHDN_CANCELLED: "lhdn_cancelled",
  BUYER_REJECTION_REQUESTED: "buyer_rejection_requested",
};

/**
 * Adds one event. actor: { id, name } of the user, or null for LHDN or the
 * system (a background check). at: when it happened, if not now (e.g. LHDN's
 * own validation time).
 */
export const recordEvent = async ({ invoiceId, companyId, event, actor = null, note = null, changes = null, at = null }) => {
  if (!invoiceId || !event) return false;
  try {
    await pool.query(
      `INSERT INTO document_events (invoice_id, company_id, event, actor_id, actor_name, at, note, changes)
       VALUES ($1, COALESCE($2, (SELECT company_id FROM invoices WHERE id = $1)), $3, $4, $5,
               COALESCE($6::timestamptz, NOW()), $7, $8)`,
      [
        invoiceId, companyId ?? null, event, actor?.id ?? null, actor?.name ?? null,
        at ? new Date(at).toISOString() : null,
        note ? String(note).slice(0, 2000) : null,
        changes ? JSON.stringify(changes) : null,
      ],
    );
    return true;
  } catch (err) {
    console.error(`Document history (${event}) not saved for invoice ${invoiceId}:`, err.message);
    return false;
  }
};

/**
 * A document's events in the order they were recorded, which is the order
 * they happened. Not by time: "Validated by LHDN" carries LHDN's own clock,
 * which can read a second or two earlier than the approval and submission
 * recorded just before it.
 */
export const listEvents = async (invoiceId, companyId) => {
  const { rows } = await pool.query(
    `SELECT e.id, e.event, e.actor_id, COALESCE(u.name, e.actor_name) AS actor_name,
            e.at, e.note, e.changes
       FROM document_events e
       LEFT JOIN users u ON u.id = e.actor_id
      WHERE e.invoice_id = $1 AND e.company_id = $2
      ORDER BY e.id`,
    [invoiceId, companyId],
  );
  return rows;
};

// ── What an edit changed ─────────────────────────────────────────────────────
// A short summary, not a copy of the document: the fields people look for
// when asking "what was changed?".

const FIELDS = [
  ["invoice_number", "Document no."],
  ["client_name", "Client"],
  ["issue_date", "Issue date"],
  ["currency_code", "Currency"],
  ["reference_no", "Reference"],
  ["description", "Description"],
  ["tax_option", "Tax"],
  ["total_payable_amount", "Total"],
];

const day = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v);
const norm = (key, v) => {
  if (v === undefined || v === null || v === "") return null;
  if (key === "issue_date") return String(day(v)).slice(0, 10);
  if (key === "total_payable_amount") return Number(v).toFixed(2);
  return String(v).trim();
};

const lineKey = (l) => [l.description, Number(l.quantity), Number(l.unit_price)].join("|");

/**
 * The difference between a document before and after an edit, as
 * { fields: { label: { from, to } }, lines?: { from, to, changed } }, or
 * null when nothing that matters changed.
 */
export const describeChanges = (before, after) => {
  if (!before || !after) return null;
  const fields = {};
  for (const [key, label] of FIELDS) {
    const a = norm(key, before[key]);
    const b = norm(key, after[key]);
    if (a !== b) fields[label] = { from: a, to: b };
  }
  const out = {};
  if (Object.keys(fields).length) out.fields = fields;
  const la = (before.lines || []).map(lineKey);
  const lb = (after.lines || []).map(lineKey);
  if (la.length !== lb.length || la.some((k, i) => k !== lb[i])) {
    const n = Math.max(la.length, lb.length);
    let changed = 0;
    for (let i = 0; i < n; i++) if (la[i] !== lb[i]) changed++;
    out.lines = { from: la.length, to: lb.length, changed };
  }
  return Object.keys(out).length ? out : null;
};
