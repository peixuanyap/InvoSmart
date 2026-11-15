// core/einvoice/consolidation-grid.ts
// ─────────────────────────────────────────────────────────────────────────────
// The Excel-like grid on the Consolidated page: which columns it has, how a
// block pasted from Excel or Google Sheets becomes rows, and the labels for a
// batch's month and deadline. Pure functions, unit-tested in
// consolidation-grid.spec.ts. The backend validates every row again.
// ─────────────────────────────────────────────────────────────────────────────

import type { BatchPhase, BatchType, EntryInput } from '../services/consolidation.service';

export type GridKey = 'entryDate' | 'refFrom' | 'refTo' | 'description' | 'amountExcl' | 'taxType' | 'taxRate' | 'taxAmount' | 'branch';

export interface GridColumn {
  key: GridKey;
  label: string;
  kind: 'date' | 'text' | 'money' | 'rate' | 'tax';
  /** Other header spellings recognised when a pasted block has a header row. */
  aliases: string[];
}

const COLS: Record<GridKey, GridColumn> = {
  entryDate:   { key: 'entryDate',   label: 'Date',             kind: 'date',  aliases: ['date', 'receipt date', 'tarikh'] },
  refFrom:     { key: 'refFrom',     label: 'Receipt no. from', kind: 'text',  aliases: ['receipt no', 'receipt no.', 'ref', 'ref from', 'receipt no. from', 'from', 'voucher no', 'voucher no.'] },
  refTo:       { key: 'refTo',       label: 'to',               kind: 'text',  aliases: ['to', 'ref to', 'receipt no. to'] },
  description: { key: 'description', label: 'Description',      kind: 'text',  aliases: ['description', 'details', 'what was bought', 'item'] },
  amountExcl:  { key: 'amountExcl',  label: 'Amount excl. tax', kind: 'money', aliases: ['amount', 'amount excl. tax', 'amount excl tax', 'subtotal', 'net'] },
  taxType:     { key: 'taxType',     label: 'Tax type',         kind: 'tax',   aliases: ['tax type', 'tax code'] },
  taxRate:     { key: 'taxRate',     label: 'Rate %',           kind: 'rate',  aliases: ['rate', 'tax rate', 'tax rate %', 'rate %'] },
  taxAmount:   { key: 'taxAmount',   label: 'Tax',              kind: 'money', aliases: ['tax', 'tax amount', 'sst'] },
  branch:      { key: 'branch',      label: 'Branch',           kind: 'text',  aliases: ['branch', 'outlet', 'store'] },
};

/**
 * Grid columns in display order. Payments to individuals name what was bought
 * on each voucher (Specific Guideline Table 3.4 wants the reference numbers
 * and a description on every consolidated self-billed line).
 */
export const gridColumns = (type: BatchType): GridColumn[] =>
  type === 'individual_payments'
    ? [COLS.entryDate, COLS.refFrom, COLS.refTo, COLS.description, COLS.amountExcl, COLS.taxType, COLS.taxRate, COLS.taxAmount, COLS.branch]
    : [COLS.entryDate, COLS.refFrom, COLS.refTo, COLS.amountExcl, COLS.taxType, COLS.taxRate, COLS.taxAmount, COLS.branch, COLS.description];

/**
 * Splits clipboard text from a spreadsheet into cells. Excel puts tabs between
 * cells and quotes any cell holding a tab, newline or quote.
 */
export const parseTsv = (text: string): string[][] => {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const s = text.replace(/\r\n?/g, '\n');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === '\t') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
};

/** "RM 1,234.50" → 1234.5; blank → null; "(12.00)" → -12. */
export const parseMoney = (v: string): number | null => {
  const t = String(v ?? '').trim();
  if (!t) return null;
  const neg = /^\(.*\)$/.test(t) || t.startsWith('-');
  const n = Number(t.replace(/[()\s]|RM|MYR|,|%|-/gi, ''));
  if (!Number.isFinite(n)) return null;
  return neg ? -n : n;
};

/** ISO, DD/MM/YYYY, DD-MM-YYYY, DD.MM.YY → YYYY-MM-DD, else null. */
export const parseGridDate = (v: string): string | null => {
  const t = String(v ?? '').trim();
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
  if (m) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return iso(y, +m[2], +m[1]);
  }
  return null;
};

const iso = (y: number, mo: number, d: number): string | null => {
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
};

/** "01", "1", "Sales Tax", "SST 8%" → LHDN tax type code. */
export const parseTaxType = (v: string): string | null => {
  const t = String(v ?? '').trim().toLowerCase();
  if (!t) return null;
  if (/^0?[1-6]$/.test(t)) return t.padStart(2, '0');
  if (t === 'e' || t.includes('exempt')) return 'E';
  if (t.includes('sales')) return '01';
  if (t.includes('service')) return '02';
  if (t.includes('tourism')) return '03';
  if (t.includes('high')) return '04';
  if (t.includes('low value')) return '05';
  if (t.includes('not applicable') || t === 'na' || t === 'n/a') return '06';
  return null;
};

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/** If the first pasted row is a header, the columns it names, in order. */
export const headerColumns = (row: string[], columns: GridColumn[]): (GridKey | null)[] | null => {
  const keys = row.map((c) => {
    const n = norm(c);
    return columns.find((col) => col.aliases.includes(n) || norm(col.label) === n)?.key ?? null;
  });
  return keys.filter(Boolean).length >= 2 ? keys : null;
};

export interface PasteResult {
  rows: EntryInput[];
  skipped: number;
}

/**
 * Turns pasted cells into API rows. Without a header row, cells fill the grid
 * columns from `startCol` rightwards, the way Excel pastes. A row whose cells
 * are all blank is dropped; a tax amount left blank is computed from the rate.
 */
export const rowsFromPaste = (cells: string[][], columns: GridColumn[], startCol = 0, source = 'paste'): PasteResult => {
  if (!cells.length) return { rows: [], skipped: 0 };
  const header = headerColumns(cells[0], columns);
  const body = header ? cells.slice(1) : cells;
  const order: (GridKey | null)[] = header ?? columns.slice(startCol).map((c) => c.key);
  const rows: EntryInput[] = [];
  let skipped = 0;
  for (const r of body) {
    const row: EntryInput = { source };
    let any = false;
    order.forEach((key, i) => {
      const raw = (r[i] ?? '').trim();
      if (!key || !raw) return;
      any = true;
      applyCell(row, key, raw);
    });
    if (!any) { skipped++; continue; }
    fillTax(row);
    rows.push(row);
  }
  return { rows, skipped };
};

/** Writes one cell's text into a row, parsed for its column. */
export const applyCell = (row: EntryInput, key: GridKey, raw: string): void => {
  switch (key) {
    case 'entryDate': row.entryDate = parseGridDate(raw); break;
    case 'amountExcl': row.amountExcl = parseMoney(raw); break;
    case 'taxAmount': row.taxAmount = parseMoney(raw); break;
    case 'taxRate': row.taxRate = parseMoney(raw); break;
    case 'taxType': row.taxType = parseTaxType(raw) ?? raw.slice(0, 5); break;
    default: (row as Record<string, unknown>)[key] = raw;
  }
};

/** Computes a missing tax amount from amount × rate; no rate means no tax. */
export const fillTax = (row: EntryInput): void => {
  const rate = Number(row.taxRate ?? 0);
  if (row.taxType == null) row.taxType = rate > 0 ? '01' : '06';
  if (row.taxAmount == null) {
    row.taxAmount = rate > 0 && row.amountExcl != null ? Math.round(row.amountExcl * rate) / 100 : 0;
  }
  if (row.taxRate == null) row.taxRate = 0;
};

// ── Batch header labels ───────────────────────────────────────────────────────

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "2026-10-01" → "October 2026". */
export const monthLabel = (periodMonth: string): string => {
  const [y, m] = periodMonth.slice(0, 7).split('-').map(Number);
  return `${MONTHS[m - 1]} ${y}`;
};

/** "2026-11-07" → "7 November". */
export const dayMonthLabel = (isoDate: string): string => {
  const [, m, d] = isoDate.slice(0, 10).split('-').map(Number);
  return `${d} ${MONTHS[m - 1]}`;
};

export type DeadlineTone = 'neutral' | 'soon' | 'overdue' | 'done';

/**
 * The deadline badge: submit within 7 days after month end (Specific
 * Guideline §3.6.2). Red once the 7th has passed, amber from the 1st.
 */
export const deadlineBadge = (phase: BatchPhase): { text: string; tone: DeadlineTone } => {
  if (phase.phase === 'validated' || phase.phase === 'submitted' || phase.phase === 'cancelled') {
    return { text: phase.phase === 'cancelled' ? 'Cancelled' : 'Submitted', tone: 'done' };
  }
  const by = `Submit by ${dayMonthLabel(phase.deadline)}`;
  if (phase.overdue) return { text: `${by} · overdue`, tone: 'overdue' };
  if (phase.phase === 'ready' || phase.phase === 'rejected') {
    return { text: `${by} · ${phase.daysLeft} day${phase.daysLeft === 1 ? '' : 's'} left`, tone: 'soon' };
  }
  return { text: by, tone: 'neutral' };
};

export const PHASE_LABELS: Record<string, string> = {
  open: 'Open',
  ready: 'Ready to submit',
  submitted: 'Submitted',
  validated: 'Validated',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
};
