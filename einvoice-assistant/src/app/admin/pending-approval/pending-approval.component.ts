import { Component, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';

export type DocTypeCode = '01' | '02' | '03' | '04';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected';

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
  status: ApprovalStatus;
  description?: string;
  rejectedReason?: string;
  approvedBy?: string;
  approvedAt?: Date;
}

const DOC_TYPE_LABEL: Record<DocTypeCode, string> = {
  '01': 'Invoice',
  '02': 'Credit Note',
  '03': 'Debit Note',
  '04': 'Refund Note',
};

// ── Placeholder data — replace with HTTP call when backend is ready ──
const MOCK_ITEMS: ApprovalItem[] = [
  {
    id: 1, docId: 'INV-2024-0085', docType: '01',
    clientName: 'Syarikat Maju Sdn Bhd', submittedBy: 'Ahmad Faris',
    submittedAt: new Date(Date.now() - 2 * 3600_000),
    invoiceDate: '2024-08-15', tin: 'C2345678901', amount: 1345.09,
    status: 'pending', description: 'Professional consulting services for Q3',
  },
  {
    id: 2, docId: 'INV-2024-0078', docType: '01',
    clientName: 'Global Print Sdn Bhd', submittedBy: 'Nurul Aziz',
    submittedAt: new Date(Date.now() - 26 * 3600_000),
    invoiceDate: '2024-08-12', tin: 'C9876543210', amount: 2840.00,
    status: 'pending', description: 'Printing materials bulk order',
  },
  {
    id: 3, docId: 'INV-2024-0083', docType: '01',
    clientName: 'Restoran Selera Baru', submittedBy: 'Ahmad Faris',
    submittedAt: new Date(Date.now() - 4 * 3600_000),
    invoiceDate: '2024-08-15', tin: 'C1122334455', amount: 480.00,
    status: 'pending', description: 'Catering services',
  },
  {
    id: 4, docId: 'DN-2024-0003', docType: '03',
    clientName: 'Global Print Sdn Bhd', submittedBy: 'Nurul Aziz',
    submittedAt: new Date(Date.now() - 72 * 3600_000),
    invoiceDate: '2024-08-12', tin: 'C9876543210', amount: 85.00,
    status: 'pending', description: 'Debit adjustment for additional charges',
  },
  {
    id: 5, docId: 'INV-2024-0080', docType: '01',
    clientName: 'Tech Solutions Sdn Bhd', submittedBy: 'Lee Wei Ming',
    submittedAt: new Date(Date.now() - 48 * 3600_000),
    invoiceDate: '2024-08-13', tin: 'C5544332211', amount: 6750.00,
    status: 'pending', description: 'Software development retainer',
  },
  {
    id: 6, docId: 'CN-2024-0011', docType: '02',
    clientName: 'Acme Corp Sdn Bhd', submittedBy: 'Ahmad Faris',
    submittedAt: new Date(Date.now() - 1 * 3600_000),
    invoiceDate: '2024-08-15', tin: 'C1234567890', amount: 320.00,
    status: 'pending', description: 'Credit note for returned goods',
  },
  {
    id: 7, docId: 'INV-2024-0071', docType: '01',
    clientName: 'Enterprise Solutions LLC', submittedBy: 'Nur Farhana',
    submittedAt: new Date(Date.now() - 96 * 3600_000),
    invoiceDate: '2024-08-11', tin: 'C6677889900', amount: 12400.00,
    status: 'pending', description: 'Annual maintenance contract',
  },
];

// Today's approved (read-only for today's stats)
const MOCK_APPROVED_TODAY = 12;

@Component({
  selector: 'app-pending-approval',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule],
  templateUrl: './pending-approval.component.html',
  styleUrls: ['./pending-approval.component.css'],
})
export class PendingApprovalComponent {

  // ── Data ─────────────────────────────────────────────────────
  // TODO: replace signal with HTTP call:
  // ngOnInit() { this.http.get('/api/invoices?status=pending').subscribe(res => this.items.set(res.data)); }
  items = signal<ApprovalItem[]>(MOCK_ITEMS);

  // ── UI state ──────────────────────────────────────────────────
  searchText    = '';
  filterType    = '';            // '' | '01' | '02' | '03' | '04'
  sortBy        = 'oldest';     // 'oldest' | 'newest' | 'amount_desc' | 'amount_asc'

  // Confirm modal
  confirmModal  = signal<{
    item: ApprovalItem;
    action: 'approve' | 'reject';
  } | null>(null);
  rejectReason  = '';
  processing    = signal(false);

  // ── Computed ──────────────────────────────────────────────────
  pendingItems = computed(() => this.items().filter(i => i.status === 'pending'));
  approvedToday = MOCK_APPROVED_TODAY;

  // High priority = amount > 1000
  highPriority = computed(() =>
    this.filteredItems().filter(i => i.amount > 1000)
  );
  standardPriority = computed(() =>
    this.filteredItems().filter(i => i.amount <= 1000)
  );

  oldestPendingAgo = computed(() => {
    const pending = this.pendingItems();
    if (!pending.length) return '';
    const oldest = Math.min(...pending.map(i => i.submittedAt.getTime()));
    return this.timeAgo(new Date(oldest));
  });

  filteredItems = computed(() => {
    let list = this.pendingItems();

    // Search
    const q = this.searchText.toLowerCase().trim();
    if (q) list = list.filter(i =>
      i.docId.toLowerCase().includes(q) ||
      i.clientName.toLowerCase().includes(q) ||
      i.submittedBy.toLowerCase().includes(q) ||
      i.tin.toLowerCase().includes(q)
    );

    // Filter by doc type
    if (this.filterType) list = list.filter(i => i.docType === this.filterType);

    // Sort
    switch (this.sortBy) {
      case 'oldest':     list = [...list].sort((a,b) => a.submittedAt.getTime() - b.submittedAt.getTime()); break;
      case 'newest':     list = [...list].sort((a,b) => b.submittedAt.getTime() - a.submittedAt.getTime()); break;
      case 'amount_desc':list = [...list].sort((a,b) => b.amount - a.amount); break;
      case 'amount_asc': list = [...list].sort((a,b) => a.amount - b.amount); break;
    }
    return list;
  });

  // ── Actions ───────────────────────────────────────────────────
  openApprove(item: ApprovalItem) {
    this.rejectReason = '';
    this.confirmModal.set({ item, action: 'approve' });
  }

  openReject(item: ApprovalItem) {
    this.rejectReason = '';
    this.confirmModal.set({ item, action: 'reject' });
  }

  closeConfirm() { this.confirmModal.set(null); this.rejectReason = ''; }

  confirm() {
    const modal = this.confirmModal();
    if (!modal) return;

    this.processing.set(true);

    // TODO: replace with HTTP call:
    // const endpoint = modal.action === 'approve'
    //   ? `/api/invoices/${modal.item.id}/approve`
    //   : `/api/invoices/${modal.item.id}/reject`;
    // this.http.patch(endpoint, { reason: this.rejectReason }).subscribe({
    //   next: () => { this.items.update(...); this.closeConfirm(); },
    //   error: () => { /* handle error */ }
    // });

    setTimeout(() => {
      this.items.update(list =>
        list.map(i => i.id === modal.item.id
          ? {
              ...i,
              status: modal.action === 'approve' ? 'approved' : 'rejected',
              approvedBy: 'Current User',
              approvedAt: new Date(),
              rejectedReason: modal.action === 'reject' ? this.rejectReason : undefined,
            }
          : i
        )
      );
      this.processing.set(false);
      this.closeConfirm();
    }, 600);
  }

  viewFull(item: ApprovalItem) {
    // TODO: navigate to invoice detail page
    // this.router.navigate(['/invoices', item.id]);
    console.log('View full:', item.docId);
  }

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
    if (h < 1)  return 'Just now';
    if (h < 24) return `${h}h ago`;
    if (d === 1) return '1 day ago';
    return `${d} days ago`;
  }

  isHighPriority(item: ApprovalItem): boolean { return item.amount > 1000; }

  docTypeBadgeClass(code: DocTypeCode): string {
    const map: Record<string, string> = { '01':'badge-inv','02':'badge-cn','03':'badge-dn','04':'badge-rn' };
    return map[code] ?? 'badge-inv';
  }
}