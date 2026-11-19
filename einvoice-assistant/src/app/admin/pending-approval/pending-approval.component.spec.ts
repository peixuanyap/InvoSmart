import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { InvoiceService, InvoiceListItem } from '../../core/services/invoice.service';
import { PendingApprovalComponent, malaysiaDay, toApprovalItem } from './pending-approval.component';

const HOUR = 3_600_000;
/** An issue date and time `hoursAgo` hours before now, as the API sends them. */
const issued = (hoursAgo: number) => {
  const d = new Date(Date.now() - hoursAgo * HOUR);
  const my = new Date(d.getTime() + 8 * HOUR);                       // Malaysia wall clock
  return { issue_date: my.toISOString().slice(0, 10), issue_time: my.toISOString().slice(11, 19) };
};

let n = 0;
const row = (over: Partial<InvoiceListItem> = {}): InvoiceListItem => ({
  id: ++n, invoice_number: `INV-${n}`, type_code: '01', status: 'pending', lhdn_status: null,
  ...issued(1), currency_code: 'MYR', currency_exchange_rate: 1, total_payable_amount: 200, total_tax_amount: 0,
  is_self_billed: false, is_consolidated: false, lhdn_uuid: null,
  created_at: new Date(Date.now() - 5 * 24 * HOUR).toISOString(), updated_at: new Date().toISOString(),
  pending_since: new Date(Date.now() - 2 * HOUR).toISOString(),
  created_by: 1, client_id: 1, client_name: 'Kedai Satu', client_tin: 'C1234567890',
  created_by_name: 'Staff A', approved_by_name: null,
  ...over,
} as InvoiceListItem);

const setup = (invoices: InvoiceListItem[], stats: Record<string, string> = {}, total = invoices.length) => {
  TestBed.configureTestingModule({
    imports: [PendingApprovalComponent],
    providers: [
      provideRouter([]),
      { provide: InvoiceService, useValue: { getInvoices: () => of({ invoices, total, page: 1, limit: 100, stats }) } },
    ],
  });
  const c = TestBed.createComponent(PendingApprovalComponent).componentInstance;
  c.loadItems();
  return c;
};

describe('reading a pending document', () => {
  it('takes the issue day in Malaysia, not the first ten characters of a UTC timestamp', () => {
    expect(malaysiaDay('2026-11-18T16:00:00.000Z')).toBe('2026-11-19');   // server in Malaysia time
    expect(malaysiaDay('2026-11-19T00:00:00.000Z')).toBe('2026-11-19');   // server in UTC
    expect(malaysiaDay('2026-11-19')).toBe('2026-11-19');
  });

  it('waits from when it was sent for approval, not from when the draft was saved', () => {
    const r = row();
    expect(toApprovalItem(r).submittedAt.toISOString()).toBe(r.pending_since);
  });

  it('values a foreign-currency document in ringgit', () => {
    const it = toApprovalItem(row({ currency_code: 'USD', currency_exchange_rate: '4.5', total_payable_amount: 300 }));
    expect([it.currency, it.amount, it.amountMyr]).toEqual(['USD', 300, 1350]);
  });

  it('groups self-billed documents with their kind and names them properly', () => {
    const it = toApprovalItem(row({ type_code: '12' }));
    expect([it.docType, it.selfBilled]).toEqual(['02', true]);
  });
});

describe('Pending Approvals page', () => {
  it('shows the stats the backend counted, and the full pending count', () => {
    const c = setup([row(), row()], { approved_today: '3', approved: '9' }, 140);
    expect(c.approvedToday()).toBe(3);          // not the 9 currently in "approved"
    expect(c.totalPending()).toBe(140);         // not the 2 rows on this page
  });

  it('puts large amounts (in ringgit) and documents near LHDN\'s 72 hours first', () => {
    const big = row({ total_payable_amount: 1500 });
    const usd = row({ currency_code: 'USD', currency_exchange_rate: 4.5, total_payable_amount: 300 });  // RM 1,350
    const yen = row({ currency_code: 'JPY', currency_exchange_rate: 0.03, total_payable_amount: 20000 }); // RM 600
    const old = row({ total_payable_amount: 50, ...issued(50) });
    const small = row({ total_payable_amount: 999 });
    const c = setup([big, usd, yen, old, small]);
    expect(c.highPriority().map((i) => i.id).sort()).toEqual([big.id, usd.id, old.id].sort());
    expect(c.standardPriority().map((i) => i.id).sort()).toEqual([yen.id, small.id].sort());
    expect(c.highPriorityAll().length).toBe(3);
    const o = c.highPriority().find((i) => i.id === old.id)!;
    expect(c.isDueSoon(o)).toBe(true);
    expect(c.windowLabel(o)).toMatch(/^2[12]h left to submit$/);
  });

  it('says when a document is already past the 72 hours', () => {
    const c = setup([row({ ...issued(80) })]);
    const it = c.pendingItems()[0];
    expect(c.isOverWindow(it)).toBe(true);
    expect(c.windowLabel(it)).toMatch(/Past LHDN 72h/);
  });

  it('search, type filter and sort update the lists as they change', () => {
    const a = row({ client_name: 'Alpha Trading', total_payable_amount: 100 });
    const b = row({ client_name: 'Beta Foods', total_payable_amount: 300, type_code: '02' });
    const s = row({ client_name: 'Gamma Supplies', total_payable_amount: 200, type_code: '11' });
    const c = setup([a, b, s]);
    expect(c.filteredItems().length).toBe(3);

    c.searchText.set('beta');
    expect(c.filteredItems().map((i) => i.id)).toEqual([b.id]);
    c.searchText.set('');

    c.filterType.set('01');                       // invoices, including self-billed
    expect(c.filteredItems().map((i) => i.id).sort()).toEqual([a.id, s.id].sort());
    c.filterType.set('');

    c.sortBy.set('amount_desc');
    expect(c.filteredItems().map((i) => i.id)).toEqual([b.id, s.id, a.id]);
  });
});
