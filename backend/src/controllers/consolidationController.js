// backend/src/controllers/consolidationController.js
// ─────────────────────────────────────────────────────────────────────────────
// Monthly consolidated e-Invoices (Specific Guideline v4.9 §3.6).
//
//   open      1st → last day of the month: add, edit, move out
//   ready     from the 1st of next month: final review, submit by the 7th
//   submitted read-only, LHDN UUID stored
//   validated read-only; corrections only via credit/debit/refund note
//   rejected  fix and resubmit
//
// Every write re-validates the whole batch, because a row's issues depend on
// its neighbours (duplicate receipt numbers, overlapping ranges).
// ─────────────────────────────────────────────────────────────────────────────

import pool from '../config/db.js';
import {
  BATCH_TYPES,
  SELF_BILLED_CONSOLIDATION_REASONS,
  CONSOLIDATED_CLASSIFICATION,
  GENERAL_PUBLIC,
} from '../config/consolidationRules.js';
import {
  phaseFor,
  monthBounds,
  normaliseMonth,
  klToday,
  excludedActivityFor,
  validateEntries,
  statusFromIssues,
  summarise,
  groupEntries,
  buildInvoicePayload,
} from '../services/consolidationService.js';
import * as model from '../models/consolidationModel.js';
import { parseImport, buildTemplate } from '../services/consolidationImport.js';
import { extractReceipt, toConsolidationRow, AiServiceError, ALLOWED_RECEIPT_TYPES, MAX_RECEIPT_BYTES } from '../services/aiService.js';
import { createInvoiceService } from '../models/invoiceModel.js';
import { getClientByIdService } from '../models/clientModel.js';
import { loadInvoiceForUbl, submitApprovedInvoice } from '../services/invoiceSubmission.js';
import { EVENTS, recordEvent } from '../services/documentEvents.js';
import { validateInvoiceForSubmission } from '../services/lhdnValidation.js';
import { resolveCredentials } from '../services/lhdnCredentials.js';
import { buildUblJson, buildUblFile } from '../services/ublBuilder.js';
import { malaysiaTimeNow } from '../services/malaysiaTime.js';

const handleResponse = (res, statusCode, message, data = null) =>
  res.status(statusCode).json({ statusCode, message, data });

const fail = (statusCode, message, data) => Object.assign(new Error(message), { statusCode, data });

const MAX_ROWS_PER_REQUEST = 2000;

/** Loads a batch of the caller's company or throws 404. */
const loadBatch = async (req) => {
  const batch = await model.getBatch(Number(req.params.id), req.user.company_id);
  if (!batch) throw fail(404, 'Consolidated batch not found');
  return batch;
};

const assertEditable = (batch) => {
  const p = phaseFor(batch);
  if (!p.canEdit) {
    throw fail(
      409,
      batch.status === 'validated'
        ? 'This consolidated e-Invoice is validated. Corrections are made with a credit, debit or refund note that references it.'
        : 'This batch has been submitted and is read-only.',
    );
  }
  return p;
};

/** Re-validates every row and stores the results. */
const revalidate = async (batch) => {
  const entries = await model.getEntries(batch.id);
  const issues = validateEntries(entries, batch);
  await model.saveIssues(issues, statusFromIssues);
  return model.getEntries(batch.id);
};

/** The full view the batch page renders. */
const batchView = async (batch, entries = null) => {
  const rows = entries || (await model.getEntries(batch.id));
  const company = await model.getCompanyForConsolidation(batch.company_id);
  const excluded = batch.type === 'public_sales' ? excludedActivityFor(company?.msic_code) : null;
  return {
    batch,
    phase: phaseFor(batch),
    summary: summarise(rows),
    entries: rows,
    errorCount: rows.filter((e) => e.status === 'error').length,
    warningCount: rows.filter((e) => e.status === 'warning').length,
    excludedActivity: excluded,
    typeLabel: BATCH_TYPES[batch.type]?.label,
  };
};

const wrap = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (err.statusCode && err.statusCode !== 500) return handleResponse(res, err.statusCode, err.message, err.data ?? null);
    if (err.code === '23505') return handleResponse(res, 409, 'A batch for this month, type and branch already exists');
    next(err);
  }
};

// ── GET /api/consolidations/rules ─────────────────────────────────────────────
// What the page needs before any batch exists: whether this business may
// consolidate sales at all (Table 3.6), and the allowed self-billed reasons.
export const getRules = wrap(async (req, res) => {
  const company = await model.getCompanyForConsolidation(req.user.company_id);
  handleResponse(res, 200, 'Consolidation rules', {
    types: BATCH_TYPES,
    selfBilledReasons: SELF_BILLED_CONSOLIDATION_REASONS,
    excludedActivity: excludedActivityFor(company?.msic_code),
    msicCode: company?.msic_code || null,
    today: klToday(),
  });
});

// ── GET /api/consolidations?month=YYYY-MM&type= ───────────────────────────────
export const listBatches = wrap(async (req, res) => {
  const rows = await model.listBatches(req.user.company_id, {
    month: req.query.month ? normaliseMonth(req.query.month) : null,
    type: BATCH_TYPES[req.query.type] ? req.query.type : null,
  });
  handleResponse(res, 200, 'Consolidated batches', rows.map((b) => ({ ...b, phase: phaseFor(b) })));
});

// ── POST /api/consolidations ──────────────────────────────────────────────────
// Body: { month: 'YYYY-MM', type, sbReason?, branch?, grouping? }
export const createBatch = wrap(async (req, res) => {
  const { month, type, sbReason, branch, grouping } = req.body || {};
  const periodMonth = normaliseMonth(month);
  if (!periodMonth) throw fail(400, 'Choose a month');
  if (!BATCH_TYPES[type]) throw fail(400, 'Choose "Sales to the public" or "Payments to individuals"');
  if (type === 'individual_payments' && !SELF_BILLED_CONSOLIDATION_REASONS[sbReason]) {
    throw fail(400, 'Consolidated self-billed e-Invoices are only allowed for the four cases LHDN lists — choose one');
  }
  if (periodMonth > normaliseMonth(klToday())) throw fail(400, 'You cannot open a batch for a future month');

  if (type === 'public_sales') {
    const company = await model.getCompanyForConsolidation(req.user.company_id);
    const excluded = excludedActivityFor(company?.msic_code);
    if (excluded) {
      throw fail(
        403,
        `Your MSIC code ${company.msic_code} is under "${excluded.label}", which LHDN does not allow to consolidate. Issue an individual e-Invoice for each sale.`,
      );
    }
  }

  const batch = await model.createBatch({
    companyId: req.user.company_id,
    periodMonth,
    type,
    sbReason,
    branch,
    grouping: ['range', 'receipt', 'branch'].includes(grouping) ? grouping : 'range',
    userId: req.user.id,
  });
  handleResponse(res, 201, 'Batch created', await batchView(batch));
});

// ── GET /api/consolidations/:id ───────────────────────────────────────────────
export const getBatch = wrap(async (req, res) => {
  const batch = await loadBatch(req);
  handleResponse(res, 200, 'Consolidated batch', await batchView(batch));
});

// ── PATCH /api/consolidations/:id ─────────────────────────────────────────────
export const updateBatch = wrap(async (req, res) => {
  const batch = await loadBatch(req);
  assertEditable(batch);
  const { grouping, branch, sbReason } = req.body || {};
  if (grouping && !['range', 'receipt', 'branch'].includes(grouping)) throw fail(400, 'Unknown grouping');
  if (sbReason && !SELF_BILLED_CONSOLIDATION_REASONS[sbReason]) throw fail(400, 'Unknown reason');
  const updated = await model.updateBatch(batch.id, req.user.company_id, { grouping, branch, sbReason });
  handleResponse(res, 200, 'Batch updated', await batchView(updated));
});

// ── POST /api/consolidations/:id/entries ──────────────────────────────────────
// Body: { rows: [...] } — one row, or many pasted from Excel.
export const addEntries = wrap(async (req, res) => {
  const batch = await loadBatch(req);
  assertEditable(batch);
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [req.body];
  if (!rows.length) throw fail(400, 'No rows to add');
  if (rows.length > MAX_ROWS_PER_REQUEST) throw fail(400, `Add at most ${MAX_ROWS_PER_REQUEST} rows at a time`);
  const ids = await model.insertEntries(batch.id, rows, monthBounds(batch.period_month).start);
  const entries = await revalidate(batch);
  handleResponse(res, 201, `${ids.length} row${ids.length === 1 ? '' : 's'} added`, { ...(await batchView(batch, entries)), addedIds: ids });
});

// ── PUT /api/consolidations/:id/entries/:entryId ──────────────────────────────
export const updateEntry = wrap(async (req, res) => {
  const batch = await loadBatch(req);
  assertEditable(batch);
  const entry = await model.getEntry(batch.id, Number(req.params.entryId));
  if (!entry) throw fail(404, 'Row not found');
  if (entry.status === 'moved_out') throw fail(409, 'This row was moved to its own e-Invoice');
  await model.updateEntry(batch.id, entry.id, req.body || {});
  const entries = await revalidate(batch);
  handleResponse(res, 200, 'Row updated', await batchView(batch, entries));
});

// ── DELETE /api/consolidations/:id/entries/:entryId  (or body { ids }) ────────
export const deleteEntries = wrap(async (req, res) => {
  const batch = await loadBatch(req);
  assertEditable(batch);
  const ids = req.params.entryId
    ? [Number(req.params.entryId)]
    : (req.body?.ids || []).map(Number).filter(Boolean);
  if (!ids.length) throw fail(400, 'No rows selected');
  const n = await model.deleteEntries(batch.id, ids);
  const entries = await revalidate(batch);
  handleResponse(res, 200, `${n} row${n === 1 ? '' : 's'} deleted`, await batchView(batch, entries));
});

// ── POST /api/consolidations/:id/daily ────────────────────────────────────────
// One empty row per day of the month, for businesses using receipt books.
// Days that already have a row are skipped.
export const addDailyRows = wrap(async (req, res) => {
  const batch = await loadBatch(req);
  assertEditable(batch);
  const { start, end } = monthBounds(batch.period_month);
  const today = klToday();
  const last = end < today ? end : today;
  const entries = await model.getEntries(batch.id);
  const have = new Set(entries.map((e) => e.entry_date));
  const rows = [];
  for (let d = new Date(`${start}T00:00:00Z`); d.toISOString().slice(0, 10) <= last; d.setUTCDate(d.getUTCDate() + 1)) {
    const day = d.toISOString().slice(0, 10);
    if (!have.has(day)) rows.push({ entryDate: day, refFrom: '', source: 'daily', taxType: '06' });
  }
  if (rows.length) await model.insertEntries(batch.id, rows, start);
  const updated = await revalidate(batch);
  handleResponse(res, 201, `${rows.length} daily row${rows.length === 1 ? '' : 's'} added`, await batchView(batch, updated));
});

// ── POST /api/consolidations/:id/import ───────────────────────────────────────
// Raw CSV / XLSX body, X-File-Name header.
export const importEntries = wrap(async (req, res) => {
  const batch = await loadBatch(req);
  assertEditable(batch);
  const buffer = req.body;
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw fail(400, 'No file received');
  const fileName = decodeURIComponent(req.headers['x-file-name'] || 'import.csv');
  const mime = (req.headers['content-type'] || '').split(';')[0].trim();
  const rows = await parseImport(buffer, mime, fileName);
  if (!rows.length) throw fail(400, 'The file has no rows under the header');
  if (rows.length > MAX_ROWS_PER_REQUEST) throw fail(400, `Import at most ${MAX_ROWS_PER_REQUEST} rows per file`);
  const ids = await model.insertEntries(batch.id, rows, monthBounds(batch.period_month).start);
  const entries = await revalidate(batch);
  handleResponse(res, 201, `${ids.length} row${ids.length === 1 ? '' : 's'} imported from ${fileName}`, { ...(await batchView(batch, entries)), addedIds: ids });
});

// ── GET /api/consolidations/template.:format?type= ───────────────────────────
export const downloadTemplate = wrap(async (req, res) => {
  const format = req.params.format === 'csv' ? 'csv' : 'xlsx';
  const individual = req.query.type === 'individual_payments';
  const buf = await buildTemplate(format, { individual });
  const name = `${individual ? 'payments-to-individuals' : 'daily-sales'}-template.${format}`;
  res.setHeader('Content-Type', format === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
  res.send(buf);
});

// ── POST /api/consolidations/:id/scan ─────────────────────────────────────────
// Raw image/PDF body. Reads the receipt with the ai-service and keeps only
// what a consolidated row holds. Nothing is added until the user confirms
// (POST /entries with the returned row), so a misread never lands silently.
export const scanReceipt = wrap(async (req, res) => {
  const batch = await loadBatch(req);
  assertEditable(batch);
  const mime = (req.headers['content-type'] || '').split(';')[0].trim();
  if (!ALLOWED_RECEIPT_TYPES.includes(mime)) throw fail(415, 'Please upload a JPG, PNG, WEBP or PDF file.');
  const buffer = req.body;
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw fail(400, 'No file received.');
  if (buffer.length > MAX_RECEIPT_BYTES) throw fail(413, 'File exceeds 10 MB.');
  const fileName = decodeURIComponent(req.headers['x-file-name'] || 'receipt');
  try {
    const ai = await extractReceipt(buffer, mime, fileName, { force: req.query.force === 'true' });
    const mapped = toConsolidationRow(ai);
    // Keep the photo as evidence for the row.
    const att = mapped.accepted ? await model.addAttachment(batch.id, { fileName, mimeType: mime, buffer }) : null;
    handleResponse(res, 200, 'Receipt read', { ...mapped, row: { ...mapped.row, attachmentId: att?.id ?? null } });
  } catch (err) {
    if (err instanceof AiServiceError) throw fail(err.status, err.message);
    throw err;
  }
});

// ── GET /api/consolidations/:id/attachments/:attId ────────────────────────────
export const getAttachment = wrap(async (req, res) => {
  const batch = await loadBatch(req);
  const att = await model.getAttachment(batch.id, Number(req.params.attId));
  if (!att) throw fail(404, 'Attachment not found');
  res.setHeader('Content-Type', att.mime_type || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${att.file_name}"`);
  res.send(Buffer.from(att.file_data, 'base64'));
});

// ── POST /api/consolidations/:id/entries/:entryId/move-out ────────────────────
// Body: { clientId }. Takes one receipt out of the batch and starts its own
// e-Invoice: a normal invoice (01) for a customer who asked for one or a sale
// above RM10,000, or a self-billed invoice (11) for a large payment to an
// individual. The new document is a draft for the user to complete.
//
// Only before submission: once the month's consolidated e-Invoice is issued, a
// late request may be declined (Specific Guideline §3.6.8, Example 5).
export const moveOut = wrap(async (req, res) => {
  const batch = await loadBatch(req);
  if (!phaseFor(batch).canEdit) {
    throw fail(
      409,
      'The consolidated e-Invoice for this month has already been submitted. LHDN lets a buyer request an e-Invoice only within the month of the transaction, so this request can be declined (Specific Guideline §3.6.8).',
    );
  }
  const entry = await model.getEntry(batch.id, Number(req.params.entryId));
  if (!entry) throw fail(404, 'Row not found');
  if (entry.status === 'moved_out') throw fail(409, 'This row was already moved out');

  const client = await getClientByIdService(Number(req.body?.clientId), req.user.company_id);
  if (!client) throw fail(400, batch.type === 'individual_payments' ? 'Choose the seller' : 'Choose the customer');
  if (client.category === 'general_public') {
    throw fail(400, 'Choose the actual customer or seller — General Public is only for consolidated e-Invoices');
  }

  const isPayment = batch.type === 'individual_payments';
  const typeCode = isPayment ? '11' : '01';
  const refs = entry.ref_to && entry.ref_to !== entry.ref_from ? `${entry.ref_from} - ${entry.ref_to}` : entry.ref_from;
  const excl = Number(entry.amount_excl);
  const tax = Number(entry.tax_amount);
  const { rows: numRows } = await pool.query(
    `SELECT COUNT(*)::int AS n FROM invoices WHERE company_id = $1 AND invoice_number LIKE $2`,
    [req.user.company_id, `MO-${batch.period_month.slice(0, 7).replace('-', '')}-%`],
  );
  // Draft number; the user can switch to the normal sequence in the editor.
  const invoiceNumber = `MO-${batch.period_month.slice(0, 7).replace('-', '')}-${String(numRows[0].n + 1).padStart(3, '0')}`;

  const invoice = await createInvoiceService(
    {
      clientId: client.id,
      invoiceNumber,
      referenceNo: refs,
      typeCode,
      selfBilledReason: isPayment ? 'individual' : null,
      issueDate: klToday(),
      currency: 'MYR',
      description: entry.description || `${isPayment ? 'Payment voucher' : 'Receipt'} ${refs}`,
      totalExcludingTax: excl,
      totalTaxAmount: tax,
      totalIncludingTax: excl + tax,
      totalPayableAmount: excl + tax,
      items: [
        {
          itemName: entry.description || `${isPayment ? 'Payment voucher' : 'Receipt'} ${refs}`,
          classifCode: isPayment ? '036' : '022',
          quantity: 1,
          uom: 'C62',
          unitPrice: excl,
          taxType: entry.tax_type,
          taxPercent: entry.tax_rate,
          taxAmount: tax,
        },
      ],
    },
    req.user.company_id,
    req.user.id,
    'draft',
  );
  await recordEvent({ invoiceId: invoice.id, companyId: req.user.company_id, event: EVENTS.CREATED,
    actor: { id: req.user.id, name: req.user.name || null },
    note: `Moved out of the ${batch.period_month.slice(0, 7)} consolidated batch as its own e-Invoice` });
  await model.markMovedOut(entry.id, invoice.id);
  const entries = await revalidate(batch);
  handleResponse(res, 201, `Moved to draft e-Invoice ${invoice.invoice_number}`, {
    ...(await batchView(batch, entries)),
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoice_number,
  });
});

/** The record the UBL builder and validator take, built without saving. */
const previewRecord = (company, batch, payload) => ({
  id: null,
  company_id: company.id,
  invoice_number: payload.invoiceNumber,
  type_code: payload.typeCode,
  version: '1.0',
  is_consolidated: true,
  self_billed_reason: payload.selfBilledReason,
  issue_date: payload.issueDate,
  issue_time: malaysiaTimeNow(),   // Malaysian clock time, like every other document
  currency_code: 'MYR',
  tax_currency_code: 'MYR',
  currency_exchange_rate: 1,
  billing_period_start: payload.billingPeriodStart,
  billing_period_end: payload.billingPeriodEnd,
  billing_frequency: 'Monthly',
  total_excluding_tax: payload.totalExcludingTax,
  total_tax_amount: payload.totalTaxAmount,
  total_including_tax: payload.totalIncludingTax,
  total_payable_amount: payload.totalPayableAmount,
  allowance_total_amount: 0,
  charge_total_amount: 0,
  rounding_amount: 0,
  comp_name: company.name,
  comp_tin: company.tin,
  comp_reg_type: company.registration_type,
  comp_reg_no: company.registration_no,
  comp_sst: company.sst || 'NA',
  comp_ttx: company.tourism_tax_registration_no || 'NA',
  comp_msic_code: company.msic_code || '00000',
  comp_msic_description: company.business_description || 'Not Applicable',
  comp_certex: company.certex_no || null,
  comp_phone: company.phone,
  comp_email: company.email,
  comp_add1: company.add_line1,
  comp_add2: company.add_line2,
  comp_add3: company.add_line3,
  comp_city: company.city,
  comp_state: company.state,
  comp_postcode: company.postcode,
  comp_country: company.country,
  client_category: 'general_public',
  client_name: GENERAL_PUBLIC.name,
  client_tin: GENERAL_PUBLIC.tin,
  client_msic_code: '00000',
  lines: payload.items.map((it, i) => ({
    line_number: i + 1,
    description: it.itemName,
    classification_code: CONSOLIDATED_CLASSIFICATION,
    quantity: 1,
    unit_code: 'C62',
    unit_price: it.unitPrice,
    line_extension_amount: it.unitPrice,
    tax_lines: [
      {
        tax_type_code: it.taxType,
        tax_percent: it.taxPercent,
        taxable_amount: it.unitPrice,
        tax_amount: it.taxAmount,
      },
    ],
  })),
});

const readyToSubmit = (batch, view) => {
  if (!view.phase.canSubmit) {
    throw fail(
      409,
      view.phase.phase === 'open'
        ? `The month is still open. You can submit from ${monthBoundsNext(batch)}.`
        : 'This batch is read-only.',
    );
  }
  if (view.excludedActivity) {
    throw fail(403, `Consolidation is not allowed for "${view.excludedActivity.label}" (MSIC rule)`);
  }
  if (!view.summary.rows) throw fail(400, 'There are no receipts in this batch');
  if (view.errorCount) {
    throw fail(422, `Fix ${view.errorCount} row${view.errorCount === 1 ? '' : 's'} with errors before submitting`);
  }
  if (batch.type === 'individual_payments' && !batch.sb_reason) {
    throw fail(400, 'Choose which LHDN case these payments fall under');
  }
};

const monthBoundsNext = (batch) => {
  const { end } = monthBounds(batch.period_month);
  const d = new Date(`${end}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

// ── GET /api/consolidations/:id/preview ───────────────────────────────────────
// The lines the batch becomes, the UBL document and LHDN pre-checks — without
// saving or submitting anything.
/** The e-Invoice the batch would become today, built without saving. */
const buildPreview = async (req) => {
  const batch = await loadBatch(req);
  const grouping = ['range', 'receipt', 'branch'].includes(req.query.grouping) ? req.query.grouping : batch.grouping;
  const entries = await model.getEntries(batch.id);
  const company = await model.getCompanyForConsolidation(req.user.company_id);
  const payload = buildInvoicePayload({
    batch: { ...batch, grouping },
    entries,
    generalPublicClientId: null,
    invoiceNumber: batch.invoice_number || (await model.nextConsolidatedNumber(req.user.company_id, batch)),
    issueDate: klToday(),
  });
  return { batch, grouping, entries, payload, record: previewRecord(company, batch, payload) };
};

export const previewBatch = wrap(async (req, res) => {
  const { batch, grouping, entries, payload, record } = await buildPreview(req);
  const view = await batchView(batch, entries);
  const check = validateInvoiceForSubmission(record);
  handleResponse(res, 200, 'Preview', {
    grouping,
    lines: groupEntries(entries, grouping).map((l, i) => ({ ...l, description: payload.items[i].itemName })),
    totals: {
      excl: payload.totalExcludingTax,
      tax: payload.totalTaxAmount,
      incl: payload.totalIncludingTax,
    },
    invoiceNumber: payload.invoiceNumber,
    ubl: payload.items.length ? buildUblJson(record) : null,
    // The same record, for the PDF the page draws: not sent yet, so a draft.
    record: payload.items.length
      ? { ...record, status: 'draft', is_self_billed: batch.type === 'individual_payments' }
      : null,
    validation: check,
    phase: view.phase,
    errorCount: view.errorCount,
  });
});

// ── GET /api/consolidations/:id/download/:format?grouping= ────────────────────
// The document the preview shows, as the JSON or XML file MyInvois would get.
export const downloadBatchDocument = wrap(async (req, res) => {
  const format = String(req.params.format || '').toLowerCase();
  if (!['json', 'xml'].includes(format)) throw fail(400, 'Choose JSON or XML');
  const { payload, record } = await buildPreview(req);
  if (!payload.items.length) throw fail(400, 'There are no receipts in this batch');
  const { content, mimeType, fileName } = buildUblFile(record, format);
  res.setHeader('Content-Type', `${mimeType}; charset=utf-8`);
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
  res.send(content);
});

// ── POST /api/consolidations/:id/submit ───────────────────────────────────────
// "Close month and submit". Body: { grouping? }.
export const submitBatch = wrap(async (req, res) => {
  let batch = await loadBatch(req);
  if (req.body?.grouping && ['range', 'receipt', 'branch'].includes(req.body.grouping)) {
    batch = await model.updateBatch(batch.id, req.user.company_id, { grouping: req.body.grouping });
  }
  const entries = await revalidate(batch);
  const view = await batchView(batch, entries);
  readyToSubmit(batch, view);
  // Connected = this company's owner saved its MyInvois credentials.
  if (!(await resolveCredentials(req.user.company_id))) {
    throw fail(503, 'LHDN is not connected for this company yet, so nothing was submitted. The company owner can add the MyInvois Client ID and Secret under Settings → Profile → MyInvois API. The preview shows exactly what would be sent.');
  }

  const companyId = req.user.company_id;
  const clientId = await model.getOrCreateGeneralPublicClient(companyId, req.user.id);
  const payload = buildInvoicePayload({
    batch,
    entries,
    generalPublicClientId: clientId,
    invoiceNumber: await model.nextConsolidatedNumber(companyId, batch),
    issueDate: klToday(),
  });

  const created = await createInvoiceService({ ...payload, approvedBy: req.user.id }, companyId, req.user.id, 'approved');
  const actor = { id: req.user.id, name: req.user.name || null };
  await recordEvent({ invoiceId: created.id, companyId, event: EVENTS.CREATED, actor,
    note: `Consolidated e-Invoice for ${entries.length} receipt${entries.length === 1 ? '' : 's'}` });
  const invoice = await loadInvoiceForUbl(created.id, companyId);
  let result;
  try {
    result = await submitApprovedInvoice(invoice, { actor });
  } catch (err) {
    // Never reached LHDN (network, auth): drop the unsent document so the
    // batch can simply be submitted again.
    await pool.query(`DELETE FROM invoices WHERE id = $1 AND lhdn_uuid IS NULL`, [created.id]);
    throw err;
  }

  if (result.outcome === 'invalid_local') {
    await pool.query(`DELETE FROM invoices WHERE id = $1`, [created.id]);
    return handleResponse(res, 422, 'The consolidated e-Invoice failed LHDN pre-checks', {
      errors: result.errors,
      warnings: result.warnings,
    });
  }

  if (result.outcome === 'rejected') {
    await model.setBatchStatus(batch.id, {
      status: 'rejected',
      invoice_id: created.id,
      lhdn_uuid: result.uuid || null,
      submitted_at: new Date(),
      rejection_reason: String(result.message || 'Rejected by LHDN').slice(0, 1000),
    });
    const after = await model.getBatch(batch.id, companyId);
    return handleResponse(res, 422, `LHDN rejected the consolidated e-Invoice: ${result.message}`, {
      ...(await batchView(after)),
      lhdnError: result.lhdnError,
    });
  }

  await model.setBatchStatus(batch.id, {
    status: result.outcome === 'validated' ? 'validated' : 'submitted',
    invoice_id: created.id,
    lhdn_uuid: result.uuid,
    submitted_at: new Date(),
    validated_at: result.outcome === 'validated' ? new Date(result.dateTimeValidated || Date.now()) : null,
    rejection_reason: null,
  });
  const after = await model.getBatch(batch.id, companyId);
  handleResponse(
    res,
    200,
    result.outcome === 'validated'
      ? `Consolidated e-Invoice ${created.invoice_number} was validated by LHDN`
      : `Consolidated e-Invoice ${created.invoice_number} was accepted and is still being validated`,
    { ...(await batchView(after)), uuid: result.uuid, longId: result.longId, invoiceId: created.id },
  );
});
