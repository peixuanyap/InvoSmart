import { Component, OnInit, signal, computed, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterModule } from '@angular/router';
import { InvoiceService } from '../../core/services/invoice.service';

export type DocTypeCode = '01' | '02' | '03' | '04';

export interface ApprovalItem {
  id: number;
  docId: string;
  docType: DocTypeCode;
  clientName: string;
  submittedBy: string;
  submittedAt: Date;
  invoiceDate: string;
  tin: string;
  amount: number;
  description?: string;
}

const DOC_TYPE_LABEL: Record<DocTypeCode, string> = {
  '01': 'Invoice', '02': 'Credit Note', '03': 'Debit Note', '04': 'Refund Note',
};

@Component({
  selector: 'app-pending-approval',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule],
  templateUrl: './pending-approval.component.html',
  styleUrls: ['./pending-approval.component.css'],
})
export class PendingApprovalComponent implements OnInit {
  private readonly invoiceSvc = inject(InvoiceService);
  private readonly router     = inject(Router);

  // ── Data ─────────────────────────────────────────────────────
  items       = signal<ApprovalItem[]>([]);
  loading     = signal(true);
  errorMsg    = signal('');
  approvedToday = 0;

  // ── UI state ──────────────────────────────────────────────────
  searchText = '';
  filterType = '';
  sortBy     = 'oldest';

  confirmModal = signal<{ item: ApprovalItem; action: 'approve' | 'reject' } | null>(null);
  rejectReason = '';
  processing   = signal(false);

  // ── Computed ──────────────────────────────────────────────────
  pendingItems = computed(() => this.items());

  highPriority     = computed(() => this.filteredItems().filter(i => i.amount > 1000));
  standardPriority = computed(() => this.filteredItems().filter(i => i.amount <= 1000));

  oldestPendingAgo = computed(() => {
    const p = this.pendingItems();
    if (!p.length) return '';
    const oldest = Math.min(...p.map(i => i.submittedAt.getTime()));
    return this.timeAgo(new Date(oldest));
  });

  filteredItems = computed(() => {
    let list = this.pendingItems();
    const q = this.searchText.toLowerCase().trim();
    if (q) list = list.filter(i =>
      i.docId.toLowerCase().includes(q) ||
      i.clientName.toLowerCase().includes(q) ||
      i.submittedBy.toLowerCase().includes(q) ||
      i.tin.toLowerCase().includes(q)
    );
    if (this.filterType) list = list.filter(i => i.docType === this.filterType);
    switch (this.sortBy) {
      case 'oldest':      list = [...list].sort((a,b) => a.submittedAt.getTime() - b.submittedAt.getTime()); break;
      case 'newest':      list = [...list].sort((a,b) => b.submittedAt.getTime() - a.submittedAt.getTime()); break;
      case 'amount_desc': list = [...list].sort((a,b) => b.amount - a.amount); break;
      case 'amount_asc':  list = [...list].sort((a,b) => a.amount - b.amount); break;
    }
    return list;
  });

  // ── Lifecycle ─────────────────────────────────────────────────
  ngOnInit() { this.loadItems(); }

  loadItems() {
    this.loading.set(true);
    this.errorMsg.set('');
    this.invoiceSvc.getInvoices({ status: 'pending', limit: 100 }).subscribe({
      next: (res) => {
        const mapped: ApprovalItem[] = res.invoices.map(inv => ({
          id:          inv.id,
          docId:       inv.invoice_number,
          docType:     (inv.type_code as DocTypeCode) || '01',
          clientName:  inv.client_name || 'Unknown',
          submittedBy: inv.created_by_name || '—',
          submittedAt: new Date(inv.created_at),
          invoiceDate: inv.issue_date?.slice(0, 10) || '',
          tin:         inv.client_tin || '—',
          amount:      Number(inv.total_payable_amount) || 0,
          description: (inv as any).description || undefined,
        }));
        this.items.set(mapped);
        this.approvedToday = parseInt(res.stats.approved) || 0;
        this.loading.set(false);
      },
      error: () => { this.errorMsg.set('Failed to load pending invoices.'); this.loading.set(false); },
    });
  }

  // ── Actions ───────────────────────────────────────────────────
  openApprove(item: ApprovalItem) { this.rejectReason = ''; this.confirmModal.set({ item, action: 'approve' }); }
  openReject(item: ApprovalItem)  { this.rejectReason = ''; this.confirmModal.set({ item, action: 'reject' }); }
  closeConfirm() { this.confirmModal.set(null); this.rejectReason = ''; }

  confirm() {
    const modal = this.confirmModal();
    if (!modal) return;
    this.processing.set(true);
    const call = modal.action === 'approve'
      ? this.invoiceSvc.approveInvoice(modal.item.id)
      : this.invoiceSvc.rejectInvoice(modal.item.id, this.rejectReason);
    call.subscribe({
      next:  () => { this.processing.set(false); this.closeConfirm(); this.loadItems(); },
      error: (err: any) => {
        this.processing.set(false);
        this.closeConfirm();
        this.errorMsg.set(err.error?.message || `Failed to ${modal.action}.`);
        setTimeout(() => this.errorMsg.set(''), 4000);
      },
    });
  }

  viewFull(item: ApprovalItem) { this.router.navigate(['/invoices', item.id]); }

  // ── Helpers ───────────────────────────────────────────────────
  docTypeLabel(code: DocTypeCode): string { return DOC_TYPE_LABEL[code] ?? code; }
  formatAmount(n: number): string {
    return `RM ${n.toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  formatDate(d: string): string {
    return new Date(d).toLocaleDateString('en-MY', { day: '2-digit', month: 'short', year: 'numeric' });
  }
  timeAgo(date: Date): string {
    const diff = Date.now() - date.getTime();
    const h = Math.floor(diff / 3600_000);
    const d = Math.floor(diff / 86400_000);
    if (h < 1) return 'Just now';
    if (h < 24) return `${h}h ago`;
    if (d === 1) return '1 day ago';
    return `${d} days ago`;
  }
  isHighPriority(item: ApprovalItem): boolean { return item.amount > 1000; }
  docTypeBadgeClass(code: DocTypeCode): string {
    const m: Record<string,string> = { '01':'badge-inv','02':'badge-cn','03':'badge-dn','04':'badge-rn' };
    return m[code] ?? 'badge-inv';
  }
}