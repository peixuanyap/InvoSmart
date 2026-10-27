// backend/src/services/consolidationService.js
// ─────────────────────────────────────────────────────────────────────────────
// Pure logic for monthly consolidated e-Invoices: deadlines, lifecycle phase,
// row validation, grouping receipts into lines, and the invoice payload the
// batch turns into on submission. No database access here, so every rule is
// unit-testable (see test/consolidationService.test.js).
// ─────────────────────────────────────────────────────────────────────────────

import {
  DEADLINE_DAY,
  SINGLE_TRANSACTION_LIMIT,
  CONSOLIDATED_CLASSIFICATION,
  BATCH_TYPES,
  EXCLUDED_ACTIVITIES,
  NO_TAX_TYPES,
  TAX_TYPES,
} from '../config/consolidationRules.js';

const pad = (n) => String(n).padStart(2, '0');
const round2 = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;

/** Today's date (YYYY-MM-DD) in Malaysia, which is what LHDN deadlines use. */
export const klToday = (now = new Date()) =>
  now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kuala_Lumpur' });

/** Accepts 'YYYY-MM', 'YYYY-MM-DD' or a Date and returns 'YYYY-MM-01'. */
export const normaliseMonth = (value) => {
  if (value instanceof Date) {
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-01`;
  }
  const m = /^(\d{4})-(\d{2})/.exec(String(value || ''));
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return null;
  return `${m[1]}-${m[2]}-01`;
};

/** First and last calendar day of the batch month. */
export const monthBounds = (periodMonth) => {
  const start = normaliseMonth(periodMonth);
  if (!start) throw new Error(`Invalid month: ${periodMonth}`);
  const [y, m] = start.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { start, end: `${y}-${pad(m)}-${pad(lastDay)}` };
};

/** §3.6.2: the 7th of the following month. */
export const deadlineFor = (periodMonth) => {
  const [y, m] = monthBounds(periodMonth).start.split('-').map(Number);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return `${ny}-${pad(nm)}-${pad(DEADLINE_DAY)}`;
};

const FINAL_STATUSES = new Set(['submitted', 'validated', 'cancelled']);

/**
 * Where a batch is in its lifecycle.
 *   open      — the month is still running: add, edit, move out
 *   ready     — month ended: final review, then submit
 *   rejected  — LHDN said Invalid: fix and resubmit
 *   submitted / validated / cancelled — read-only
 *
 * @returns {{ phase: string, canEdit: boolean, canSubmit: boolean,
 *             overdue: boolean, deadline: string, daysLeft: number }}
 */
export const phaseFor = (batch, now = new Date()) => {
  const today = klToday(now);
  const { end } = monthBounds(batch.period_month);
  const deadline = deadlineFor(batch.period_month);
  const status = batch.status || 'open';

  let phase;
  if (FINAL_STATUSES.has(status)) phase = status;
  else if (status === 'rejected') phase = 'rejected';
  else phase = today <= end ? 'open' : 'ready';

  const monthEnded = today > end;
  const editable = phase === 'open' || phase === 'ready' || phase === 'rejected';
  const daysLeft = Math.round(
    (Date.parse(`${deadline}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 864e5,
  );

  return {
    phase,
    canEdit: editable,
    canSubmit: editable && phase !== 'open' && monthEnded,
    overdue: !FINAL_STATUSES.has(status) && today > deadline,
    deadline,
    daysLeft,
  };
};

/**
 * Returns the Table 3.6 activity a company's MSIC code falls under, or null
 * when the business may consolidate.
 */
export const excludedActivityFor = (msicCode) => {
  const code = String(msicCode || '').trim();
  if (!code) return null;
  return EXCLUDED_ACTIVITIES.find((a) => a.msic.some((p) => code.startsWith(p))) || null;
};

// ── Receipt references ───────────────────────────────────────────────────────

/**
 * Splits a receipt number into a text prefix and a trailing number, so that
 * "R-000123" and "R-000124" are recognised as a continuous chain.
 * Returns null when there is no trailing number.
 */
export const parseRef = (ref) => {
  const s = String(ref ?? '').trim();
  const m = /^(.*?)(\d+)$/.exec(s);
  if (!m) return null;
  return { prefix: m[1].toUpperCase(), num: Number(m[2]), width: m[2].length, raw: s };
};

/** The numeric interval an entry covers, or null if its refs aren't numeric. */
const intervalOf = (entry) => {
  const from = parseRef(entry.ref_from);
  if (!from) return null;
  const to = entry.ref_to ? parseRef(entry.ref_to) : from;
  if (!to || to.prefix !== from.prefix || to.num < from.num) return null;
  return { prefix: from.prefix, from: from.num, to: to.num };
};

const isSingleReceipt = (entry) =>
  !entry.ref_to || String(entry.ref_to).trim() === String(entry.ref_from).trim();

// ── Row validation ───────────────────────────────────────────────────────────

const issue = (code, severity, message) => ({ code, severity, message });

/**
 * Checks every row of a batch. Rows already moved out are skipped.
 *
 * @param {object[]} entries consolidation_entry rows
 * @param {object} batch consolidation_batch row
 * @returns {Map<number|string, object[]>} entry id → issues
 */
export const validateEntries = (entries, batch) => {
  const { start, end } = monthBounds(batch.period_month);
  const active = entries.filter((e) => e.status !== 'moved_out');
  const result = new Map();

  // Overlapping or repeated receipt numbers, found by sorting intervals.
  const duplicates = new Set();
  const byPrefix = new Map();
  const seenRaw = new Map();
  for (const e of active) {
    const iv = intervalOf(e);
    if (iv) {
      if (!byPrefix.has(iv.prefix)) byPrefix.set(iv.prefix, []);
      byPrefix.get(iv.prefix).push({ ...iv, id: e.id });
    } else {
      const key = String(e.ref_from ?? '').trim().toUpperCase();
      if (key) {
        if (seenRaw.has(key)) {
          duplicates.add(e.id);
          duplicates.add(seenRaw.get(key));
        } else seenRaw.set(key, e.id);
      }
    }
  }
  for (const list of byPrefix.values()) {
    list.sort((a, b) => a.from - b.from || a.to - b.to);
    let maxTo = -Infinity;
    let maxId = null;
    for (const iv of list) {
      if (iv.from <= maxTo) {
        duplicates.add(iv.id);
        duplicates.add(maxId);
      }
      if (iv.to > maxTo) {
        maxTo = iv.to;
        maxId = iv.id;
      }
    }
  }

  for (const e of active) {
    const out = [];
    const amount = Number(e.amount_excl);
    const rate = Number(e.tax_rate || 0);
    const tax = Number(e.tax_amount || 0);
    const date = String(e.entry_date || '').slice(0, 10);

    if (!String(e.ref_from ?? '').trim()) {
      out.push(issue('missing_ref', 'error', 'Receipt or voucher number is required'));
    }
    if (!date) {
      out.push(issue('missing_date', 'error', 'Date is required'));
    } else if (date < start || date > end) {
      out.push(issue('date_outside_month', 'error', `Date ${date} is outside ${start.slice(0, 7)}`));
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      out.push(issue('invalid_amount', 'error', 'Amount excluding tax must be greater than 0'));
    }
    if (e.ref_to && !intervalOf(e) && parseRef(e.ref_from)) {
      out.push(issue('invalid_range', 'error', 'Receipt range "to" must have the same prefix and be after "from"'));
    }
    if (duplicates.has(e.id)) {
      out.push(issue('duplicate_ref', 'error', 'Receipt number appears in another row'));
    }

    if (!TAX_TYPES.has(String(e.tax_type))) {
      out.push(issue('invalid_tax_type', 'error', `Unknown tax type "${e.tax_type}" — use 01, 02, 03, 04, 05, 06 or E`));
    } else if (NO_TAX_TYPES.has(String(e.tax_type))) {
      if (tax > 0) out.push(issue('tax_not_applicable', 'error', `Tax type ${e.tax_type} cannot carry a tax amount`));
    } else if (Number.isFinite(amount) && Math.abs(round2((amount * rate) / 100) - tax) > 0.01) {
      out.push(
        issue(
          'tax_mismatch',
          'warning',
          `Tax ${tax.toFixed(2)} ≠ ${amount.toFixed(2)} × ${rate}% (${round2((amount * rate) / 100).toFixed(2)})`,
        ),
      );
    }

    // Table 3.6: a single transaction above RM10,000 needs its own e-Invoice.
    if (isSingleReceipt(e) && amount + tax > SINGLE_TRANSACTION_LIMIT) {
      out.push(
        issue(
          'over_limit',
          'error',
          `Single transaction above RM${SINGLE_TRANSACTION_LIMIT.toLocaleString('en-MY')} needs its own e-Invoice — move it out`,
        ),
      );
    }

    if (batch.type === 'individual_payments' && !String(e.description ?? '').trim()) {
      out.push(issue('missing_description', 'error', 'Describe what was bought or paid for'));
    }

    result.set(e.id, out);
  }
  return result;
};

/** Worst severity in a list of issues: 'error' | 'warning' | 'ok'. */
export const statusFromIssues = (issues = []) =>
  issues.some((i) => i.severity === 'error')
    ? 'error'
    : issues.some((i) => i.severity === 'warning')
      ? 'warning'
      : 'ok';

// ── Totals ───────────────────────────────────────────────────────────────────

export const summarise = (entries) => {
  const active = entries.filter((e) => e.status !== 'moved_out');
  const excl = round2(active.reduce((s, e) => s + Number(e.amount_excl || 0), 0));
  const tax = round2(active.reduce((s, e) => s + Number(e.tax_amount || 0), 0));
  const receipts = active.reduce((s, e) => {
    const iv = intervalOf(e);
    return s + (iv ? iv.to - iv.from + 1 : 1);
  }, 0);
  return {
    rows: active.length,
    receipts,
    totalExcl: excl,
    totalTax: tax,
    totalIncl: round2(excl + tax),
    movedOut: entries.length - active.length,
  };
};

// ── Grouping into invoice lines (§3.6.3) ─────────────────────────────────────

const refLabel = (from, to) => (to && to !== from ? `${from} - ${to}` : from);

/**
 * Groups rows into invoice lines.
 *   'receipt' — one line per row (method a)
 *   'range'   — continuous receipt numbers merge into one line; the chain
 *               breaks on a gap, a different prefix or a different tax (method b)
 *   'branch'  — ranges are built separately within each branch (method c)
 *
 * @returns {object[]} lines: { refFrom, refTo, branch, taxType, taxRate,
 *                     amountExcl, taxAmount, descriptions, entryIds }
 */
export const groupEntries = (entries, grouping = 'range') => {
  const active = entries.filter((e) => e.status !== 'moved_out');
  const toLine = (e) => {
    const iv = intervalOf(e);
    return {
      refFrom: String(e.ref_from).trim(),
      refTo: String(e.ref_to || e.ref_from).trim(),
      branch: e.branch || null,
      taxType: String(e.tax_type || '06'),
      taxRate: Number(e.tax_rate || 0),
      amountExcl: Number(e.amount_excl || 0),
      taxAmount: Number(e.tax_amount || 0),
      descriptions: e.description ? [String(e.description).trim()] : [],
      entryIds: [e.id],
      _iv: iv,
    };
  };

  if (grouping === 'receipt') return active.map(toLine).map(finishLine);

  const byBranch = grouping === 'branch';
  const sorted = active.map(toLine).sort((a, b) => {
    if (byBranch && (a.branch || '') !== (b.branch || '')) {
      return (a.branch || '').localeCompare(b.branch || '');
    }
    const pa = a._iv?.prefix ?? `~${a.refFrom}`;
    const pb = b._iv?.prefix ?? `~${b.refFrom}`;
    if (pa !== pb) return pa.localeCompare(pb);
    return (a._iv?.from ?? 0) - (b._iv?.from ?? 0);
  });

  const lines = [];
  for (const cur of sorted) {
    const prev = lines[lines.length - 1];
    const continues =
      prev &&
      prev._iv &&
      cur._iv &&
      prev._iv.prefix === cur._iv.prefix &&
      cur._iv.from === prev._iv.to + 1 &&
      prev.taxType === cur.taxType &&
      prev.taxRate === cur.taxRate &&
      (!byBranch || (prev.branch || '') === (cur.branch || ''));
    if (continues) {
      prev.refTo = cur.refTo;
      prev._iv = { ...prev._iv, to: cur._iv.to };
      prev.amountExcl += cur.amountExcl;
      prev.taxAmount += cur.taxAmount;
      prev.descriptions.push(...cur.descriptions);
      prev.entryIds.push(...cur.entryIds);
    } else {
      lines.push(cur);
    }
  }
  return lines.map(finishLine);
};

const finishLine = (l) => {
  const { _iv, ...rest } = l;
  return { ...rest, amountExcl: round2(l.amountExcl), taxAmount: round2(l.taxAmount) };
};

/**
 * Line description. The reference numbers are always first: Table 3.4 requires
 * them on a consolidated self-billed e-Invoice, and they are how a receipt is
 * traced back to its consolidated line. LHDN caps descriptions at 300 chars.
 */
export const lineDescription = (line, batchType) => {
  const refs = refLabel(line.refFrom, line.refTo);
  const many = line.refTo && line.refTo !== line.refFrom;
  const head =
    batchType === 'individual_payments'
      ? `Payment voucher${many ? 's' : ''} ${refs}`
      : `Receipt${many ? 's' : ''} ${refs}`;
  const branch = line.branch ? ` (${line.branch})` : '';
  const what = [...new Set(line.descriptions.filter(Boolean))].join('; ');
  const text = what ? `${head}${branch}: ${what}` : `${head}${branch}`;
  return text.length > 300 ? `${text.slice(0, 297)}...` : text;
};

/**
 * The body createInvoiceService takes, for the document a batch becomes.
 * The counterparty is the company's General Public client: the buyer on a
 * public-sales batch, the supplier on a payments-to-individuals batch.
 */
export const buildInvoicePayload = ({
  batch,
  entries,
  generalPublicClientId,
  invoiceNumber,
  issueDate,
}) => {
  const { start, end } = monthBounds(batch.period_month);
  const lines = groupEntries(entries, batch.grouping || 'range');
  const items = lines.map((l) => ({
    itemName: lineDescription(l, batch.type),
    classifCode: CONSOLIDATED_CLASSIFICATION,
    quantity: 1,
    uom: 'C62',
    unitPrice: l.amountExcl,
    discount: 0,
    taxType: l.taxType,
    taxPercent: l.taxRate,
    // The tax actually charged on the receipts, not a recomputation, so the
    // consolidated document agrees with what customers were charged.
    taxAmount: l.taxAmount,
  }));
  const totalExcl = round2(lines.reduce((s, l) => s + l.amountExcl, 0));
  const totalTax = round2(lines.reduce((s, l) => s + l.taxAmount, 0));
  const typeCode = BATCH_TYPES[batch.type]?.typeCode || '01';
  const label = BATCH_TYPES[batch.type]?.label || 'Consolidated';

  return {
    clientId: generalPublicClientId,
    invoiceNumber,
    typeCode,
    isConsolidated: true,
    issueDate,
    currency: 'MYR',
    exchangeRate: 1,
    billingPeriodStart: start,
    billingPeriodEnd: end,
    billingFrequency: 'Monthly',
    description: `Consolidated e-Invoice — ${label}, ${start.slice(0, 7)}${batch.branch ? ` (${batch.branch})` : ''}`,
    taxOption: 'exclusive',
    totalExcludingTax: totalExcl,
    totalTaxAmount: totalTax,
    totalIncludingTax: round2(totalExcl + totalTax),
    totalPayableAmount: round2(totalExcl + totalTax),
    selfBilledReason: typeCode === '11' ? batch.sb_reason : null,
    consolidationBatchId: batch.id,
    items,
  };
};
