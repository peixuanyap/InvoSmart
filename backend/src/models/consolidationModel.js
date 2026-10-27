// backend/src/models/consolidationModel.js
// Data access for consolidated e-Invoice batches and their receipt rows.
// Rules (what may change when) live in consolidationService / the controller.

import pool from '../config/db.js';
import { deadlineFor, normaliseMonth } from '../services/consolidationService.js';
import { GENERAL_PUBLIC } from '../config/consolidationRules.js';

const ENTRY_COLUMNS = `id, batch_id, to_char(entry_date, 'YYYY-MM-DD') AS entry_date, ref_from, ref_to,
  description, amount_excl::float AS amount_excl, tax_type, tax_rate::float AS tax_rate,
  tax_amount::float AS tax_amount, branch, source, attachment_id, status, issues,
  moved_to_invoice_id, created_at, updated_at`;

const BATCH_COLUMNS = `b.id, b.company_id, to_char(b.period_month, 'YYYY-MM-DD') AS period_month, b.type,
  b.sb_reason, b.branch, b.status, to_char(b.deadline, 'YYYY-MM-DD') AS deadline, b.grouping,
  b.invoice_id, b.lhdn_uuid, b.submitted_at, b.validated_at, b.rejection_reason,
  b.created_by, b.created_at, b.updated_at`;

export const listBatches = async (companyId, { month, type } = {}) => {
  const params = [companyId];
  const where = ['b.company_id = $1'];
  if (month) {
    params.push(normaliseMonth(month));
    where.push(`b.period_month = $${params.length}`);
  }
  if (type) {
    params.push(type);
    where.push(`b.type = $${params.length}`);
  }
  const { rows } = await pool.query(
    `SELECT ${BATCH_COLUMNS},
            i.invoice_number,
            COUNT(e.id) FILTER (WHERE e.status <> 'moved_out')::int AS row_count,
            COALESCE(SUM(e.amount_excl) FILTER (WHERE e.status <> 'moved_out'), 0)::float AS total_excl,
            COALESCE(SUM(e.tax_amount) FILTER (WHERE e.status <> 'moved_out'), 0)::float AS total_tax,
            COUNT(e.id) FILTER (WHERE e.status = 'error')::int AS error_count
       FROM consolidation_batch b
       LEFT JOIN consolidation_entry e ON e.batch_id = b.id
       LEFT JOIN invoices i ON i.id = b.invoice_id
      WHERE ${where.join(' AND ')}
      GROUP BY b.id, i.invoice_number
      ORDER BY b.period_month DESC, b.type, b.branch NULLS FIRST`,
    params,
  );
  return rows;
};

export const getBatch = async (id, companyId) => {
  const { rows } = await pool.query(
    `SELECT ${BATCH_COLUMNS}, i.invoice_number, i.lhdn_long_id, i.validation_datetime
       FROM consolidation_batch b
       LEFT JOIN invoices i ON i.id = b.invoice_id
      WHERE b.id = $1 AND b.company_id = $2`,
    [id, companyId],
  );
  return rows[0] || null;
};

export const getEntries = async (batchId) => {
  const { rows } = await pool.query(
    `SELECT ${ENTRY_COLUMNS} FROM consolidation_entry WHERE batch_id = $1
      ORDER BY entry_date, ref_from, id`,
    [batchId],
  );
  return rows;
};

export const getEntry = async (batchId, entryId) => {
  const { rows } = await pool.query(
    `SELECT ${ENTRY_COLUMNS} FROM consolidation_entry WHERE batch_id = $1 AND id = $2`,
    [batchId, entryId],
  );
  return rows[0] || null;
};

/** @throws 23505 when the company already has this month/type/branch batch */
export const createBatch = async ({ companyId, periodMonth, type, sbReason, branch, grouping, userId }) => {
  const month = normaliseMonth(periodMonth);
  const { rows } = await pool.query(
    `INSERT INTO consolidation_batch
       (company_id, period_month, type, sb_reason, branch, deadline, grouping, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [
      companyId,
      month,
      type,
      type === 'individual_payments' ? sbReason || null : null,
      branch?.trim() || null,
      deadlineFor(month),
      grouping || 'range',
      userId,
    ],
  );
  return getBatch(rows[0].id, companyId);
};

export const updateBatch = async (id, companyId, { grouping, branch, sbReason }) => {
  await pool.query(
    `UPDATE consolidation_batch SET
        grouping  = COALESCE($3, grouping),
        branch    = CASE WHEN $4::boolean THEN $5 ELSE branch END,
        sb_reason = CASE WHEN type = 'individual_payments' THEN COALESCE($6, sb_reason) ELSE NULL END,
        updated_at = NOW()
      WHERE id = $1 AND company_id = $2`,
    [id, companyId, grouping || null, branch !== undefined, branch?.trim() || null, sbReason || null],
  );
  return getBatch(id, companyId);
};

export const setBatchStatus = async (id, fields) => {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  const sets = keys.map((k, i) => `${k} = $${i + 2}`);
  await pool.query(
    `UPDATE consolidation_batch SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1`,
    [id, ...keys.map((k) => fields[k])],
  );
};

const ENTRY_FIELDS = {
  entryDate: 'entry_date',
  refFrom: 'ref_from',
  refTo: 'ref_to',
  description: 'description',
  amountExcl: 'amount_excl',
  taxType: 'tax_type',
  taxRate: 'tax_rate',
  taxAmount: 'tax_amount',
  branch: 'branch',
  source: 'source',
  attachmentId: 'attachment_id',
};

const clean = (key, v) => {
  if (v === undefined) return undefined;
  if (['amountExcl', 'taxRate', 'taxAmount'].includes(key)) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n * 10000) / 10000 : 0;
  }
  if (key === 'attachmentId') return v ? Number(v) : null;
  const s = v === null ? '' : String(v).trim();
  if (key === 'entryDate') return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
  if (key === 'source') return ['manual', 'csv', 'photo', 'daily'].includes(s) ? s : 'manual';
  if (key === 'taxType') return (s || '06').slice(0, 5); // unknown codes are flagged by validation
  if (key === 'refFrom') return s.slice(0, 100);
  if (key === 'refTo' || key === 'branch') return s.slice(0, 100) || null;
  return s || null;
};

/**
 * Inserts rows in one statement. A row whose date can't be parsed is stored
 * with the batch's first day and flagged by validation, rather than refused,
 * so a pasted sheet never half-imports.
 */
export const insertEntries = async (batchId, rows, fallbackDate) => {
  if (!rows.length) return [];
  const cols = Object.values(ENTRY_FIELDS);
  const values = [];
  const params = [batchId];
  rows.forEach((r) => {
    const placeholders = ['$1'];
    for (const key of Object.keys(ENTRY_FIELDS)) {
      let v = clean(key, r[key]);
      if (key === 'entryDate' && !v) v = fallbackDate;
      if (key === 'refFrom' && v === undefined) v = '';
      if (key === 'source' && v === undefined) v = 'manual';
      if (key === 'taxType' && v === undefined) v = '06';
      if (['amountExcl', 'taxRate', 'taxAmount'].includes(key) && v === undefined) v = 0;
      params.push(v ?? null);
      placeholders.push(`$${params.length}`);
    }
    values.push(`(${placeholders.join(',')})`);
  });
  const { rows: inserted } = await pool.query(
    `INSERT INTO consolidation_entry (batch_id, ${cols.join(', ')})
     VALUES ${values.join(',')} RETURNING id`,
    params,
  );
  return inserted.map((r) => r.id);
};

export const updateEntry = async (batchId, entryId, patch) => {
  const sets = [];
  const params = [batchId, entryId];
  for (const [key, col] of Object.entries(ENTRY_FIELDS)) {
    if (!(key in patch)) continue;
    const v = clean(key, patch[key]);
    if (key === 'entryDate' && !v) continue;
    params.push(v ?? (key === 'refFrom' ? '' : null));
    sets.push(`${col} = $${params.length}`);
  }
  if (!sets.length) return getEntry(batchId, entryId);
  await pool.query(
    `UPDATE consolidation_entry SET ${sets.join(', ')}, updated_at = NOW()
      WHERE batch_id = $1 AND id = $2 AND status <> 'moved_out'`,
    params,
  );
  return getEntry(batchId, entryId);
};

export const deleteEntries = async (batchId, ids) => {
  const { rowCount } = await pool.query(
    `DELETE FROM consolidation_entry WHERE batch_id = $1 AND id = ANY($2::int[]) AND status <> 'moved_out'`,
    [batchId, ids],
  );
  return rowCount;
};

/** Stores each row's validation result so the grid can show it on load. */
export const saveIssues = async (issueMap, statusOf) => {
  if (!issueMap.size) return;
  const ids = [];
  const statuses = [];
  const issues = [];
  for (const [id, list] of issueMap) {
    ids.push(id);
    statuses.push(statusOf(list));
    issues.push(JSON.stringify(list));
  }
  await pool.query(
    `UPDATE consolidation_entry e SET status = v.status, issues = v.issues::jsonb
       FROM UNNEST($1::int[], $2::text[], $3::text[]) AS v(id, status, issues)
      WHERE e.id = v.id AND e.status <> 'moved_out'`,
    [ids, statuses, issues],
  );
};

export const markMovedOut = async (entryId, invoiceId) => {
  await pool.query(
    `UPDATE consolidation_entry SET status = 'moved_out', issues = '[]',
            moved_to_invoice_id = $2, updated_at = NOW() WHERE id = $1`,
    [entryId, invoiceId],
  );
};

export const addAttachment = async (batchId, { fileName, mimeType, buffer }) => {
  const { rows } = await pool.query(
    `INSERT INTO consolidation_attachment (batch_id, file_name, mime_type, file_size, file_data)
     VALUES ($1,$2,$3,$4,$5) RETURNING id, file_name, mime_type, file_size`,
    [batchId, fileName, mimeType, buffer.length, buffer.toString('base64')],
  );
  return rows[0];
};

export const getAttachment = async (batchId, id) => {
  const { rows } = await pool.query(
    `SELECT id, file_name, mime_type, file_data FROM consolidation_attachment WHERE batch_id = $1 AND id = $2`,
    [batchId, id],
  );
  return rows[0] || null;
};

/** Company fields the builder and the exclusion rule need. */
export const getCompanyForConsolidation = async (companyId) => {
  const { rows } = await pool.query(
    `SELECT co.id, co.name, co.tin, co.registration_type, co.registration_no, co.sst, co.phone,
            co.email, co.msic_code, co.business_description, co.tourism_tax_registration_no,
            co.certex_no,
            a.add_line1, a.add_line2, a.add_line3, a.city, a.state, a.postcode, a.country
       FROM companies co LEFT JOIN addresses a ON a.id = co.address_id
      WHERE co.id = $1`,
    [companyId],
  );
  return rows[0] || null;
};

/**
 * The company's General Public counterparty. invoices.client_id is NOT NULL,
 * so consolidated documents (and notes against them) point at this row; the
 * builder replaces its contents with the Table 3.4/3.5 values on output.
 */
export const getOrCreateGeneralPublicClient = async (companyId, userId) => {
  const existing = await pool.query(
    `SELECT id FROM clients WHERE company_id = $1 AND category = 'general_public'
        AND tin = $2 AND is_active = TRUE ORDER BY id LIMIT 1`,
    [companyId, GENERAL_PUBLIC.tin],
  );
  if (existing.rows[0]) return existing.rows[0].id;
  const { rows } = await pool.query(
    `INSERT INTO clients (company_id, category, name, tin, registration_type, registration_no,
                          sst, phone, email, notes, created_by)
     VALUES ($1, 'general_public', $2, $3, 'NA', 'NA', 'NA', 'NA', NULL,
             'Used for consolidated e-Invoices. Created automatically.', $4)
     RETURNING id`,
    [companyId, GENERAL_PUBLIC.name, GENERAL_PUBLIC.tin, userId],
  );
  return rows[0].id;
};

/** CON-YYYYMM-NN (sales) or SBC-YYYYMM-NN (payments), unique per company. */
export const nextConsolidatedNumber = async (companyId, batch) => {
  const prefix = batch.type === 'individual_payments' ? 'SBC' : 'CON';
  const ym = batch.period_month.slice(0, 7).replace('-', '');
  const base = `${prefix}-${ym}-`;
  const { rows } = await pool.query(
    `SELECT invoice_number FROM invoices WHERE company_id = $1 AND invoice_number LIKE $2`,
    [companyId, `${base}%`],
  );
  const max = rows.reduce((m, r) => Math.max(m, Number(r.invoice_number.slice(base.length)) || 0), 0);
  return `${base}${String(max + 1).padStart(2, '0')}`;
};
