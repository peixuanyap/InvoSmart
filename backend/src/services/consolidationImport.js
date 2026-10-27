// backend/src/services/consolidationImport.js
// ─────────────────────────────────────────────────────────────────────────────
// Reading a month of receipts from CSV or Excel, and the template users fill.
// Headers are matched loosely ("Amount excl. tax", "amount_excl", "Amount")
// so a sheet exported from a POS or typed by hand both import.
// ─────────────────────────────────────────────────────────────────────────────

import ExcelJS from 'exceljs';

/** Template columns, in order. `key` is the API field name. */
export const TEMPLATE_COLUMNS = [
  { key: 'entryDate', header: 'Date (YYYY-MM-DD)', width: 18 },
  { key: 'refFrom', header: 'Receipt no. from', width: 18 },
  { key: 'refTo', header: 'Receipt no. to', width: 18 },
  { key: 'description', header: 'Description', width: 32 },
  { key: 'amountExcl', header: 'Amount excl. tax', width: 18 },
  { key: 'taxType', header: 'Tax type', width: 12 },
  { key: 'taxRate', header: 'Tax rate %', width: 12 },
  { key: 'taxAmount', header: 'Tax amount', width: 14 },
  { key: 'branch', header: 'Branch', width: 16 },
];

const ALIASES = {
  entryDate: ['date', 'receiptdate', 'transactiondate', 'entrydate', 'dateyyyymmdd'],
  refFrom: ['receiptnofrom', 'receiptfrom', 'reffrom', 'from', 'receiptno', 'receipt', 'reference', 'voucherno', 'paymentvoucherno', 'refno'],
  refTo: ['receiptnoto', 'receiptto', 'refto', 'to'],
  description: ['description', 'desc', 'item', 'details', 'whatwasbought'],
  amountExcl: ['amountexcltax', 'amountexcl', 'amountexcludingtax', 'excltax', 'amount', 'subtotal', 'net'],
  taxType: ['taxtype', 'taxcode', 'tax_type'],
  taxRate: ['taxrate', 'taxrate%', 'rate', 'taxpercent'],
  taxAmount: ['taxamount', 'tax', 'taxamt'],
  branch: ['branch', 'outlet', 'location', 'store'],
};

const norm = (h) => String(h ?? '').toLowerCase().replace(/[^a-z0-9%]/g, '');

/** Maps header cells to field keys; unknown columns are ignored. */
export const mapHeaders = (headers) => {
  const out = [];
  const used = new Set();
  headers.forEach((h, idx) => {
    const n = norm(h);
    for (const [key, names] of Object.entries(ALIASES)) {
      if (!used.has(key) && names.some((a) => norm(a) === n)) {
        out[idx] = key;
        used.add(key);
        return;
      }
    }
  });
  return out;
};

/** "RM 1,234.50" → 1234.5; blanks → null. */
export const parseAmount = (v) => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return v;
  const s = String(v).replace(/rm|myr|,|\s/gi, '').replace(/%$/, '');
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
};

/** Accepts YYYY-MM-DD, DD/MM/YYYY, DD-MM-YYYY, an Excel serial or a Date. */
export const parseDate = (v) => {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return v.toISOString().slice(0, 10);
  }
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    // Excel serial date (days since 1899-12-30).
    return new Date(Date.UTC(1899, 11, 30) + v * 864e5).toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return s; // left as typed so row validation can point at it
};

/** "Sales tax", "SST", "service", "E", "06" → LHDN tax type code. */
export const parseTaxType = (v) => {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s || ['na', 'n/a', 'none', 'nil', '-', '0', '6'].includes(s)) return '06';
  if (/^0?[1-6]$/.test(s)) return s.padStart(2, '0');
  if (s === 'e' || s.startsWith('exempt')) return 'E';
  if (s.startsWith('sales')) return '01';
  if (s.startsWith('service') || s === 'sst') return '02';
  if (s.startsWith('tourism')) return '03';
  if (s.startsWith('not')) return '06';
  return s.toUpperCase();
};

const cellText = (c) => {
  if (c === null || c === undefined) return '';
  if (typeof c === 'object' && !(c instanceof Date)) {
    if ('result' in c) return c.result; // formula
    if ('text' in c) return c.text; // hyperlink / rich text
    if (Array.isArray(c.richText)) return c.richText.map((r) => r.text).join('');
  }
  return c;
};

/** Turns raw table rows (first row = headers) into API rows. */
export const rowsFromTable = (table) => {
  const [headers = [], ...body] = table;
  const map = mapHeaders(headers.map(cellText));
  if (!map.includes('refFrom') || !map.includes('amountExcl')) {
    throw Object.assign(
      new Error('The file needs at least "Receipt no. from" and "Amount excl. tax" columns — download the template to see the layout'),
      { statusCode: 400 },
    );
  }
  const rows = [];
  for (const raw of body) {
    const r = {};
    map.forEach((key, idx) => {
      if (key) r[key] = cellText(raw[idx]);
    });
    if (Object.values(r).every((v) => v === '' || v === null || v === undefined)) continue;
    const amount = parseAmount(r.amountExcl);
    const rate = parseAmount(r.taxRate);
    const tax = parseAmount(r.taxAmount);
    const taxType = parseTaxType(r.taxType);
    rows.push({
      entryDate: parseDate(r.entryDate),
      refFrom: String(r.refFrom ?? '').trim(),
      refTo: String(r.refTo ?? '').trim() || null,
      description: String(r.description ?? '').trim() || null,
      amountExcl: amount,
      taxType,
      taxRate: rate ?? 0,
      // A blank tax column means "work it out from the rate".
      taxAmount: tax ?? (amount != null && rate ? Math.round(amount * rate) / 100 : 0),
      branch: String(r.branch ?? '').trim() || null,
      source: 'csv',
    });
  }
  return rows;
};

/** Minimal RFC 4180 CSV parser (quoted fields, escaped quotes, CRLF). */
export const parseCsv = (text) => {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const s = String(text).replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
};

const XLSX_TYPES = [
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/octet-stream',
];
export const IMPORT_TYPES = ['text/csv', 'application/vnd.ms-excel', 'text/plain', ...XLSX_TYPES];

/** Reads a CSV or XLSX upload into API rows. */
export const parseImport = async (buffer, mimeType, fileName = '') => {
  const isXlsx = /\.xlsx$/i.test(fileName) || mimeType === XLSX_TYPES[0];
  let table;
  if (isXlsx) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const ws = wb.worksheets[0];
    if (!ws) throw Object.assign(new Error('The workbook has no sheets'), { statusCode: 400 });
    table = [];
    ws.eachRow({ includeEmpty: false }, (r) => {
      // row.values is 1-based; drop the empty slot.
      table.push(r.values.slice(1));
    });
  } else {
    table = parseCsv(buffer.toString('utf8'));
  }
  return rowsFromTable(table);
};

/** Template file as a Buffer: 'csv' or 'xlsx'. The data sheet has headers only, so nothing needs deleting before import. */
export const buildTemplate = async (format = 'xlsx', { individual = false } = {}) => {
  const example = individual
    ? ['2026-09-05', 'PV0001', '', 'Used cardboard bought from a collector', '120.00', '06', '0', '0.00', '']
    : ['2026-09-01', 'R0001', 'R0085', 'Counter sales', '2450.00', '02', '8', '196.00', 'Main outlet'];
  const headers = TEMPLATE_COLUMNS.map((c) => c.header);
  if (format === 'csv') {
    return Buffer.from(`${headers.join(',')}\r\n`);
  }
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(individual ? 'Payments' : 'Receipts');
  ws.columns = TEMPLATE_COLUMNS.map((c) => ({ header: c.header, key: c.key, width: c.width }));
  ws.getRow(1).font = { bold: true };
  const notes = wb.addWorksheet('How to fill');
  notes.columns = TEMPLATE_COLUMNS.map((c) => ({ width: c.width }));
  notes.addRow(['Example row (fill the first sheet, not this one):']);
  notes.addRow(headers);
  notes.addRow(example);
  notes.addRow([]);
  [
    individual
      ? 'One row per payment voucher, or a continuous range of voucher numbers ("to"). Describe what was bought.'
      : 'One row per receipt, or per continuous range of receipt numbers (fill "Receipt no. to").',
    'Do not list products: consolidated e-Invoice lines are receipts (LHDN Specific Guideline 3.6.3).',
    'Tax type: 01 Sales tax, 02 Service tax, 03 Tourism tax, 06 Not applicable, E Exempt.',
    'A single transaction above RM10,000 cannot be consolidated; it needs its own e-Invoice.',
  ].forEach((t) => notes.addRow([t]));
  return Buffer.from(await wb.xlsx.writeBuffer());
};
