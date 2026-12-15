import { Component, OnInit, OnDestroy, signal, computed, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterModule } from '@angular/router';
import { InvoiceService, InvoiceListItem } from '../../core/services/invoice.service';
import { approvalResultModal, APPROVING_MODAL } from '../../core/einvoice/approval-result';
import { ConfirmModalComponent, ModalConfig } from '../../core/components/confirm-modal.component';
import { TourService } from '../../core/tour/tour.service';
import { ApprovalDecisionModalComponent } from '../../core/components/approval-decision-modal.component';

/** The four document kinds (self-billed 11–14 are grouped with 01–04). */
export type DocTypeCode = '01' | '02' | '03' | '04';

export interface ApprovalItem {
  id: number;
  docId: string;
  /** The stored LHDN type code, 01–04 or self-billed 11–14. */
  typeCode: string;
  /** The kind it is filtered and coloured by: 11 → 01, 12 → 02, … */
  docType: DocTypeCode;
  selfBilled: boolean;
  clientName: string;
  submittedBy: string;
  /** When it was sent for approval (not when the draft was first saved). */
  submittedAt: Date;
  invoiceDate: string;
  /** Issue date and time in Malaysia, the start of LHDN's 72-hour window. */
  issuedAt: Date | null;
  tin: string;
  currency: string;
  /** In the document's own currency. */
  amount: number;
  /** In ringgit: what the RM 1,000 priority line is measured against. */
  amountMyr: number;
  description?: string;
}

/** Above this ringgit value a document is high priority. */
export const HIGH_AMOUNT_MYR = 1000;
/** LHDN refuses documents issued more than 72 hours ago; warn from 48. */
export const LHDN_WINDOW_HOURS = 72;
export const DUE_SOON_HOURS = 48;

const DOC_TYPE_LABEL: Record<string, string> = {
  '01': 'Invoice', '02': 'Credit Note', '03': 'Debit Note', '04': 'Refund Note',
  '11': 'Self-billed Invoice', '12': 'Self-billed Credit Note',
  '13': 'Self-billed Debit Note', '14': 'Self-billed Refund Note',
};

/**
 * The calendar day of an issue date, in Malaysia. The API sends a DATE column
 * as a timestamp ("2026-11-18T16:00:00.000Z" for 19 Nov when the server runs in
 * Malaysia time), so its first ten characters can be the day before.
 */
export const malaysiaDay = (date?: string | null): string => {
  if (!date) return '';
  const s = String(date);
  if (!s.includes('T')) return s.slice(0, 10);
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s.slice(0, 10) : d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kuala_Lumpur' });
};

/** The issue date and time as printed on the document, read as Malaysia time. */
const issuedAtOf = (date?: string | null, time?: string | null): Date | null => {
  const day = malaysiaDay(date);
  if (!day) return null;
  const t = String(time || '00:00:00').slice(0, 8);
  const d = new Date(`${day}T${t}+08:00`);
  return Number.isNaN(d.getTime()) ? null : d;
};

export const toApprovalItem = (inv: InvoiceListItem): ApprovalItem => {
  const typeCode = String(inv.type_code || '01');
  const base = (typeCode.startsWith('1') ? '0' + typeCode.slice(1) : typeCode) as DocTypeCode;
  const currency = (inv.currency_code || 'MYR').toUpperCase();
  const amount = Number(inv.total_payable_amount) || 0;
  const rate = currency === 'MYR' ? 1 : Number(inv.currency_exchange_rate) || 0;
  return {
    id:          inv.id,
    docId:       inv.invoice_number,
    typeCode,
    docType:     ['01', '02', '03', '04'].includes(base) ? base : '01',
    selfBilled:  typeCode.startsWith('1') || !!inv.is_self_billed,
    clientName:  inv.client_name || 'Unknown',
    submittedBy: inv.created_by_name || '—',
    submittedAt: new Date(inv.pending_since || inv.updated_at || inv.created_at),
    invoiceDate: malaysiaDay(inv.issue_date),
    issuedAt:    issuedAtOf(inv.issue_date, inv.issue_time),
    tin:         inv.client_tin || '—',
    currency,
    amount,
    // No rate on a foreign document: rank it by its face value rather than as zero.
    amountMyr:   rate > 0 ? amount * rate : amount,
    description: (inv as any).description || undefined,
  };
};

@Component({
  selector: 'app-pending-approval',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule, ConfirmModalComponent, ApprovalDecisionModalComponent],
  templateUrl: './pending-approval.component.html',
  styleUrls: ['./pending-approval.component.css'],
})
export class PendingApprovalComponent implements OnInit, OnDestroy {
  private readonly invoiceSvc = inject(InvoiceService);
  private readonly router     = inject(Router);
  private readonly tour = inject(TourService);   // first-visit tips

  readonly HIGH_AMOUNT_MYR = HIGH_AMOUNT_MYR;

  // ── Data ─────────────────────────────────────────────────────
  items         = signal<ApprovalItem[]>([]);
  /** Every pending document in the company (the list shows the first 100). */
  totalPending  = signal(0);
  approvedToday = signal(0);
  loading       = signal(true);
  errorMsg      = signal('');
  /** Ticks every minute so "waiting" times and the 72-hour warning stay current. */
  private now   = signal(Date.now());

  // ── UI state (signals, so the lists below update as they change) ──
  searchText = signal('');
  filterType = signal<'' | DocTypeCode>('');
  sortBy     = signal<'oldest' | 'newest' | 'amount_desc' | 'amount_asc'>('oldest');

  confirmModal = signal<{ item: ApprovalItem; action: 'approve' | 'reject' } | null>(null);
  rejectReason = '';
  processing   = signal(false);

  // ── Computed ──────────────────────────────────────────────────
  pendingItems = computed(() => this.items());

  filteredItems = computed(() => {
    let list = this.pendingItems();
    const q = this.searchText().toLowerCase().trim();
    if (q) list = list.filter(i =>
      i.docId.toLowerCase().includes(q) ||
      i.clientName.toLowerCase().includes(q) ||
      i.submittedBy.toLowerCase().includes(q) ||
      i.tin.toLowerCase().includes(q)
    );
    const type = this.filterType();
    if (type) list = list.filter(i => i.docType === type);
    switch (this.sortBy()) {
      case 'oldest':      return [...list].sort((a, b) => a.submittedAt.getTime() - b.submittedAt.getTime());
      case 'newest':      return [...list].sort((a, b) => b.submittedAt.getTime() - a.submittedAt.getTime());
      case 'amount_desc': return [...list].sort((a, b) => b.amountMyr - a.amountMyr);
      case 'amount_asc':  return [...list].sort((a, b) => a.amountMyr - b.amountMyr);
    }
    return list;
  });

  highPriority     = computed(() => this.filteredItems().filter(i => this.isHighPriority(i)));
  standardPriority = computed(() => this.filteredItems().filter(i => !this.isHighPriority(i)));
  /** For the stat card: every pending document, whatever the search or filter. */
  highPriorityAll  = computed(() => this.pendingItems().filter(i => this.isHighPriority(i)));

  oldestPendingAgo = computed(() => {
    const p = this.pendingItems();
    if (!p.length) return '';
    const oldest = Math.min(...p.map(i => i.submittedAt.getTime()));
    return this.timeAgo(new Date(oldest));
  });

  // ── Lifecycle ─────────────────────────────────────────────────
  private clock?: ReturnType<typeof setInterval>;
  ngOnInit() {
    this.loadItems();
    this.clock = setInterval(() => this.now.set(Date.now()), 60_000);
  }
  ngOnDestroy() { clearInterval(this.clock); }

  loadItems() {
    this.loading.set(true);
    this.errorMsg.set('');
    this.invoiceSvc.getInvoices({ status: 'pending', limit: 100 }).subscribe({
      next: (res) => {
        this.items.set(res.invoices.map(toApprovalItem));
        this.totalPending.set(Number(res.total) || res.invoices.length);
        this.approvedToday.set(parseInt(res.stats.approved_today ?? '0', 10) || 0);
        this.now.set(Date.now());
        this.loading.set(false);
        if (this.items().length) this.tour.offer('pending-approvals');   // needs a card to point at
      },
      error: () => { this.errorMsg.set('Failed to load pending invoices.'); this.loading.set(false); },
    });
  }

  // ── Actions ───────────────────────────────────────────────────
  openApprove(item: ApprovalItem) { this.rejectReason = ''; this.confirmModal.set({ item, action: 'approve' }); }
  openReject(item: ApprovalItem)  { this.rejectReason = ''; this.confirmModal.set({ item, action: 'reject' }); }
  closeConfirm() { this.confirmModal.set(null); this.rejectReason = ''; }

  /** What LHDN said after an approval that was also submitted. */
  result = signal<ModalConfig | null>(null);
  /** The checks that failed, when approval was refused. */
  errorIssues = signal<string[]>([]);

  /** `reason`: what the approver typed when rejecting. */
  confirm(reason = '') {
    const modal = this.confirmModal();
    if (!modal) return;
    if (modal.action === 'reject') this.rejectReason = reason;
    this.processing.set(true);
    const call = modal.action === 'approve'
      ? this.invoiceSvc.approveInvoice(modal.item.id)
      : this.invoiceSvc.rejectInvoice(modal.item.id, this.rejectReason);
    call.subscribe({
      next:  (res: any) => {
        this.processing.set(false);
        this.closeConfirm();
        this.loadItems();
        // With "Auto-validate upon approval" on, it was also sent to LHDN.
        if (modal.action === 'approve') this.result.set(approvalResultModal(res?.lhdn));
      },
      error: (err: any) => {
        this.processing.set(false);
        this.closeConfirm();
        const issues: string[] = (err.error?.data?.errors ?? []).map((e: any) => e.message);
        // The same dialog as on the document's own page: the reason once, with
        // the issues listed under it (the dialog drops the repeated summary).
        this.result.set({
          icon: 'error_outline', variant: 'danger', acknowledgeOnly: true, confirmLabel: 'OK',
          title: modal.action === 'approve' ? 'Could not approve' : 'Could not reject',
          message: err.error?.message || `Failed to ${modal.action}.`,
          details: issues,
        });
      },
    });
  }

  viewFull(item: ApprovalItem) { this.router.navigate(['/invoices', item.id]); }

  // ── Priority ──────────────────────────────────────────────────
  /** Hours since the document's issue date and time (LHDN's 72-hour window). */
  hoursSinceIssue(item: ApprovalItem): number | null {
    return item.issuedAt ? (this.now() - item.issuedAt.getTime()) / 3_600_000 : null;
  }
  /** Issued 48 hours ago or more: approve and submit soon, or LHDN will refuse it. */
  isDueSoon(item: ApprovalItem): boolean {
    const h = this.hoursSinceIssue(item);
    return h !== null && h >= DUE_SOON_HOURS;
  }
  isOverWindow(item: ApprovalItem): boolean {
    const h = this.hoursSinceIssue(item);
    return h !== null && h >= LHDN_WINDOW_HOURS;
  }
  isLargeAmount(item: ApprovalItem): boolean { return item.amountMyr > HIGH_AMOUNT_MYR; }
  isHighPriority(item: ApprovalItem): boolean { return this.isLargeAmount(item) || this.isDueSoon(item); }

  /** "31h left" / "past 72h": shown on documents close to LHDN's deadline. */
  windowLabel(item: ApprovalItem): string {
    const h = this.hoursSinceIssue(item);
    if (h === null) return '';
    if (h >= LHDN_WINDOW_HOURS) return 'Past LHDN 72h: change the issue date';
    return `${Math.max(1, Math.floor(LHDN_WINDOW_HOURS - h))}h left to submit`;
  }

  // ── Helpers ───────────────────────────────────────────────────
  docTypeLabel(item: ApprovalItem | string): string {
    const code = typeof item === 'string' ? item : item.typeCode;
    return DOC_TYPE_LABEL[code] ?? code;
  }
  formatAmount(n: number, currency = 'MYR'): string {
    const v = n.toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return currency === 'MYR' ? `RM ${v}` : `${currency} ${v}`;
  }
  /** The document's own amount, plus "≈ RM …" when it is in another currency. */
  amountText(item: ApprovalItem): string {
    const own = this.formatAmount(item.amount, item.currency);
    return item.currency === 'MYR' ? own : `${own} (≈ ${this.formatAmount(item.amountMyr)})`;
  }
  formatDate(d: string): string {
    return new Date(d).toLocaleDateString('en-MY', { day: '2-digit', month: 'short', year: 'numeric' });
  }
  timeAgo(date: Date): string {
    const diff = this.now() - date.getTime();
    const m = Math.floor(diff / 60_000);
    const h = Math.floor(diff / 3_600_000);
    const d = Math.floor(diff / 86_400_000);
    if (m < 1) return 'Just now';
    if (h < 1) return `${m} min ago`;
    if (h < 24) return `${h}h ago`;
    if (d === 1) return '1 day ago';
    return `${d} days ago`;
  }
  docTypeBadgeClass(code: DocTypeCode): string {
    const m: Record<string, string> = { '01': 'badge-inv', '02': 'badge-cn', '03': 'badge-dn', '04': 'badge-rn' };
    return m[code] ?? 'badge-inv';
  }
}
