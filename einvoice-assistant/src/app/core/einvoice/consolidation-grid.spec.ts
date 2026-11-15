import {
  deadlineBadge,
  gridColumns,
  monthLabel,
  parseGridDate,
  parseMoney,
  parseTaxType,
  parseTsv,
  rowsFromPaste,
} from './consolidation-grid';
import type { BatchPhase } from '../services/consolidation.service';

describe('parseTsv', () => {
  it('splits tabs and lines, dropping blank lines', () => {
    expect(parseTsv('a\tb\r\nc\td\n\n')).toEqual([['a', 'b'], ['c', 'd']]);
  });

  it('keeps tabs, newlines and quotes inside quoted cells', () => {
    expect(parseTsv('"x\ty"\t"line1\nline2"\t"say ""hi"""')).toEqual([['x\ty', 'line1\nline2', 'say "hi"']]);
  });
});

describe('cell parsers', () => {
  it('reads money the way people type it', () => {
    expect(parseMoney('RM 1,234.50')).toBe(1234.5);
    expect(parseMoney('(12.00)')).toBe(-12);
    expect(parseMoney('')).toBeNull();
    expect(parseMoney('abc')).toBeNull();
  });

  it('reads Malaysian day-first dates and ISO dates', () => {
    expect(parseGridDate('05/10/2026')).toBe('2026-10-05');
    expect(parseGridDate('5-10-26')).toBe('2026-10-05');
    expect(parseGridDate('2026-10-05')).toBe('2026-10-05');
    expect(parseGridDate('31/02/2026')).toBeNull();
  });

  it('maps tax type names to LHDN codes', () => {
    expect(parseTaxType('1')).toBe('01');
    expect(parseTaxType('Service Tax')).toBe('02');
    expect(parseTaxType('Exempt')).toBe('E');
    expect(parseTaxType('N/A')).toBe('06');
    expect(parseTaxType('??')).toBeNull();
  });
});

describe('rowsFromPaste', () => {
  const cols = gridColumns('public_sales');

  it('fills columns from the cell the paste started in', () => {
    // Pasted into "Receipt no. from": ref from, ref to, amount.
    const { rows } = rowsFromPaste([['R001', 'R050', '1,000.00']], cols, 1);
    expect(rows).toEqual([
      { source: 'paste', refFrom: 'R001', refTo: 'R050', amountExcl: 1000, taxType: '06', taxAmount: 0, taxRate: 0 },
    ]);
  });

  it('follows a header row in any column order and computes missing tax', () => {
    const { rows } = rowsFromPaste(
      [['Amount', 'Receipt no', 'Tax rate', 'Date'], ['200', 'A-7', '8', '03/10/2026']],
      cols,
    );
    expect(rows[0]).toMatchObject({ amountExcl: 200, refFrom: 'A-7', taxRate: 8, taxType: '01', taxAmount: 16, entryDate: '2026-10-03' });
  });

  it('counts rows with no values as skipped', () => {
    const { rows, skipped } = rowsFromPaste([['', ''], ['2026-10-01', 'R1']], cols);
    expect(rows.length).toBe(1);
    expect(skipped).toBe(1);
  });

  it('puts the description early for payments to individuals', () => {
    expect(gridColumns('individual_payments').map((c) => c.key).indexOf('description')).toBe(3);
  });
});

describe('batch labels', () => {
  const phase = (p: Partial<BatchPhase>): BatchPhase => ({
    phase: 'open', canEdit: true, canSubmit: false, overdue: false, deadline: '2026-11-07', daysLeft: 11, ...p,
  });

  it('names the month', () => {
    expect(monthLabel('2026-10-01')).toBe('October 2026');
  });

  it('shows the 7th-of-next-month deadline, red when passed', () => {
    expect(deadlineBadge(phase({}))).toEqual({ text: 'Submit by 7 November', tone: 'neutral' });
    expect(deadlineBadge(phase({ phase: 'ready', daysLeft: 3 })).tone).toBe('soon');
    expect(deadlineBadge(phase({ phase: 'ready', overdue: true })).tone).toBe('overdue');
    expect(deadlineBadge(phase({ phase: 'validated' })).tone).toBe('done');
  });
});
