import { Component, Input, OnInit, signal, computed, inject, HostListener } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterModule, Router } from '@angular/router';
import { debounceTime, distinctUntilChanged, Subject } from 'rxjs';
import { PermissionsService } from '../../core/services/permissions.service';
import { InvoiceService, InvoiceListItem } from '../../core/services/invoice.service';
import { AuthService } from '../../core/services/auth.service';
import { InvoicePdfService } from '../../core/services/invoice-pdf.service';

export type DocType = 'invoice' | 'credit_note' | 'debit_note' | 'refund';

interface DocConfig {
  title: string;
  subtitle: string;
  newLabel: string;
  newRoute: string;
  idPrefix: string;
  typeCode: string;
  statuses: string[];
}

const DOC_CONFIGS: Record<DocType, DocConfig> = {
  invoice: {
    title: 'Invoices',
    subtitle: 'Manage all your invoices in one place',
    newLabel: 'New Invoice',
    newRoute: '/invoices/new',
    idPrefix: 'INV',
    typeCode: '01',
    statuses: [
      'All statuses',
      'pending',
      'approved',
      'submitted',
      'validated',
      'cancelled',
      'rejected',
    ],
  },
  credit_note: {
    title: 'Credit Notes',
    subtitle: 'Corrections that reduce the original invoice value',
    newLabel: 'New Credit Note',
    newRoute: '/credit-notes/new',
    idPrefix: 'CN',
    typeCode: '02',
    statuses: [
      'All statuses',
      'pending',
      'approved',
      'submitted',
      'validated',
      'cancelled',
      'rejected',
    ],
  },
  debit_note: {
    title: 'Debit Notes',
    subtitle: 'Additional charges on top of an existing invoice',
    newLabel: 'New Debit Note',
    newRoute: '/debit-notes/new',
    idPrefix: 'DN',
    typeCode: '03',
    statuses: [
      'All statuses',
      'pending',
      'approved',
      'submitted',
      'validated',
      'cancelled',
      'rejected',
    ],
  },
  refund: {
    title: 'Refund Notes',
    subtitle: 'Return of money to buyers',
    newLabel: 'New Refund Note',
    newRoute: '/refunds/new',
    idPrefix: 'RN',
    typeCode: '04',
    statuses: [
      'All statuses',
      'pending',
      'approved',
      'submitted',
      'validated',
      'cancelled',
      'rejected',
    ],
  },
};

export interface DocumentRow {
  id: number;
  docId: string;
  clientName: string;
  clientInitial: string;
  amount: number;
  date: string;
  status: string;
  refDocId?: string;
  createdBy?: string;
  createdById?: number;
  approvedBy?: string;
  submittedAt?: string;
}

@Component({
  selector: 'app-document-list',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule],
  templateUrl: './document-list.component.html',
  styleUrls: ['./document-list.component.css'],
})
export class DocumentListComponent implements OnInit {
  @Input() docType: DocType = 'invoice';
  @Input() createdByMe: boolean = false;

  private readonly perms = inject(PermissionsService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly invoiceSvc = inject(InvoiceService);
  private readonly pdfSvc = inject(InvoicePdfService);

  activeDownloadId = signal<number | null>(null);
  dropdownPos = signal<{ top: number; right: number } | null>(null);

  currentUserId = computed(() => this.auth.currentUser()?.id);

  cfg = computed(() => {
    const base = DOC_CONFIGS[this.docType];
    if (this.createdByMe) {
      return {
        ...base,
        title: 'My Invoices',
        subtitle: 'Invoices you have created',
        // My Invoices shows drafts too — add draft to filter options
        statuses: [
          'All statuses',
          'draft',
          'pending',
          'approved',
          'submitted',
          'validated',
          'cancelled',
          'rejected',
        ],
      };
    }
    return base;
  });

  canUpload = computed(() => this.perms.canUpload());
  canApprove = computed(() => this.perms.canApproveInvoices());
  canExport = computed(() => this.perms.canExport());

  @HostListener('document:click')
  @HostListener('window:scroll')
  closeDropdownOnOutsideEvent() {
    this.activeDownloadId.set(null);
    this.dropdownPos.set(null);
  }

  // ── Filters ──────────────────────────────────────────────────────
  searchQuery = '';
  dateFrom = '';
  dateTo = '';
  statusFilter = '';
  amountMin = '';
  amountMax = '';

  private searchSubject = new Subject<string>();

  // ── State ────────────────────────────────────────────────────────
  loading = signal(true);
  allDocs = signal<DocumentRow[]>([]);
  totalItems = signal(0);
  currentPage = signal(1);
  readonly pageSize = 20;
  totalPages = computed(() => Math.ceil(this.totalItems() / this.pageSize) || 1);
  activeFilters = signal<{ label: string; key: string }[]>([]);

  filteredDocs = computed(() => {
    let docs = this.allDocs();
    if (this.amountMin) docs = docs.filter((d) => d.amount >= +this.amountMin);
    if (this.amountMax) docs = docs.filter((d) => d.amount <= +this.amountMax);
    if (this.dateFrom) docs = docs.filter((d) => d.date >= this.dateFrom);
    if (this.dateTo) docs = docs.filter((d) => d.date <= this.dateTo);
    return docs;
  });

  ngOnInit() {
    this.loadDocuments();
    this.searchSubject.pipe(debounceTime(350), distinctUntilChanged()).subscribe(() => {
      this.currentPage.set(1);
      this.loadDocuments();
    });
  }

  loadDocuments() {
    this.loading.set(true);
    const params: any = {
      typeCode: this.cfg().typeCode,
      page: this.currentPage(),
      limit: this.pageSize,
    };
    if (this.searchQuery.trim()) params.search = this.searchQuery.trim();
    if (this.statusFilter && this.statusFilter !== 'All statuses')
      params.status = this.statusFilter;
    if (this.createdByMe) params.createdByMe = true;

    this.invoiceSvc.getInvoices(params).subscribe({
      next: (res) => {
        const rows: DocumentRow[] = res.invoices.map((inv) => ({
          id: inv.id,
          docId: inv.invoice_number,
          clientName: inv.client_name,
          clientInitial: (inv.client_name || '?')[0].toUpperCase(),
          amount: Number(inv.total_payable_amount),
          date: inv.issue_date?.slice(0, 10) || '',
          status: inv.status,
          createdBy: inv.created_by_name || undefined,
          createdById: inv.created_by,
          approvedBy: (inv as any).approved_by_name || undefined,
          submittedAt:
            inv.status === 'submitted' || inv.status === 'validated'
              ? (inv as any).updated_at?.slice(0, 10) || undefined
              : undefined,
        }));
        this.allDocs.set(rows);
        this.totalItems.set(res.total);
        this.loading.set(false);
      },
      error: () => {
        this.allDocs.set([]);
        this.loading.set(false);
      },
    });
  }

  onSearchChange(value: string) {
    this.searchQuery = value;
    this.syncChips();
    this.searchSubject.next(value);
  }

  onFilterChange() {
    this.currentPage.set(1);
    this.syncChips();
    this.loadDocuments();
  }

  goToPage(page: number) {
    if (page < 1 || page > this.totalPages()) return;
    this.currentPage.set(page);
    this.loadDocuments();
  }

  syncChips() {
    const chips: { label: string; key: string }[] = [];
    if (this.searchQuery) chips.push({ label: `"${this.searchQuery}"`, key: 'search' });
    if (this.statusFilter && this.statusFilter !== 'All statuses')
      chips.push({ label: this.statusFilter, key: 'status' });
    if (this.dateFrom)
      chips.push({ label: `From ${this.formatDate(this.dateFrom)}`, key: 'dateFrom' });
    if (this.dateTo) chips.push({ label: `To ${this.formatDate(this.dateTo)}`, key: 'dateTo' });
    if (this.amountMin || this.amountMax)
      chips.push({
        label: `RM ${this.amountMin || '0'} – ${this.amountMax || '∞'}`,
        key: 'amount',
      });
    this.activeFilters.set(chips);
  }

  removeFilter(key: string) {
    if (key === 'search') {
      this.searchQuery = '';
      this.loadDocuments();
    }
    if (key === 'status') this.statusFilter = '';
    if (key === 'dateFrom') this.dateFrom = '';
    if (key === 'dateTo') this.dateTo = '';
    if (key === 'amount') {
      this.amountMin = '';
      this.amountMax = '';
    }
    this.syncChips();
    if (key !== 'search') this.loadDocuments();
  }

  clearAll() {
    this.searchQuery = '';
    this.statusFilter = '';
    this.dateFrom = '';
    this.dateTo = '';
    this.amountMin = '';
    this.amountMax = '';
    this.activeFilters.set([]);
    this.currentPage.set(1);
    this.loadDocuments();
  }

  // ── Actions ──────────────────────────────────────────────────────
  newDocument() {
    this.router.navigate([this.cfg().newRoute]);
  }

  viewDocument(id: number) {
    const base =
      this.docType === 'invoice'
        ? '/invoices'
        : this.docType === 'credit_note'
          ? '/credit-notes'
          : this.docType === 'debit_note'
            ? '/debit-notes'
            : '/refunds';
    this.router.navigate([base, id]);
  }

  editDocument(id: number) {
    const base =
      this.docType === 'invoice'
        ? '/invoices'
        : this.docType === 'credit_note'
          ? '/credit-notes'
          : this.docType === 'debit_note'
            ? '/debit-notes'
            : '/refunds';
    this.router.navigate([base, id, 'edit']);
  }

  approveDocument(doc: DocumentRow) {
    if (!confirm(`Approve ${doc.docId} for submission?`)) return;
    this.invoiceSvc.approveInvoice(doc.id).subscribe({
      next: () => this.loadDocuments(),
      error: (err) => alert(err.error?.message || 'Failed to approve'),
    });
  }

  submitDocument(doc: DocumentRow) {
    if (!confirm(`Submit ${doc.docId} for approval?`)) return;
    this.invoiceSvc.submitForApproval(doc.id).subscribe({
      next: () => this.loadDocuments(),
      error: (err) => alert(err.error?.message || 'Failed to submit'),
    });
  }

  resubmitDocument(doc: DocumentRow) {
    if (!confirm(`Reopen ${doc.docId} for editing?`)) return;
    this.invoiceSvc.resubmitInvoice(doc.id).subscribe({
      next: () => this.loadDocuments(),
      error: (err) => alert(err.error?.message || 'Failed to resubmit'),
    });
  }

  cancelDocument(doc: DocumentRow) {
    if (!confirm(`Cancel ${doc.docId}? This cannot be undone.`)) return;
    this.invoiceSvc.cancelInvoice(doc.id).subscribe({
      next: () => this.loadDocuments(),
      error: (err) => alert(err.error?.message || 'Failed to cancel'),
    });
  }

  toggleDownloadMenu(id: number, event: MouseEvent) {
    event.stopPropagation();
    if (this.activeDownloadId() === id) {
      this.activeDownloadId.set(null);
      this.dropdownPos.set(null);
      return;
    }
    // Use position:fixed so the dropdown escapes overflow:hidden on the table card.
    // Calculate from the button's viewport coordinates.
    const btn = event.currentTarget as HTMLElement;
    const rect = btn.getBoundingClientRect();
    this.dropdownPos.set({
      top: rect.bottom + 4,
      right: window.innerWidth - rect.right,
    });
    this.activeDownloadId.set(id);
  }

  closeDownloadMenu() {
    this.activeDownloadId.set(null);
    this.dropdownPos.set(null);
  }

  downloadDocument(id: number, format: 'pdf' | 'json') {
    this.activeDownloadId.set(null);
    this.invoiceSvc.getInvoiceById(id).subscribe({
      next: (inv) => {
        if (format === 'pdf') {
          this.pdfSvc.downloadPdf(inv);
        } else if (format === 'json') {
          const blob = new Blob([JSON.stringify(inv, null, 2)], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `${inv.invoice_number}.json`;
          a.click();
          URL.revokeObjectURL(url);
        }
      },
      error: () => alert('Failed to load invoice for download'),
    });
  }

  // ── Row visibility rules (lowercase status from backend) ─────────
  isAuthor(doc: DocumentRow): boolean {
    return doc.createdById === this.currentUserId() || this.isAdmin();
  }

  isAdmin = computed(() => ['admin', 'super_admin'].includes(this.auth.currentUser()?.role ?? ''));

  canEdit(doc: DocumentRow): boolean {
    return this.canUpload() && this.isAuthor(doc) && ['draft', 'rejected'].includes(doc.status);
  }
  canSubmitDoc(doc: DocumentRow): boolean {
    return this.canUpload() && this.isAuthor(doc) && doc.status === 'draft';
  }
  canApprovDoc(doc: DocumentRow): boolean {
    return this.canApprove() && doc.status === 'pending';
  }
  canCancel(doc: DocumentRow): boolean {
    return this.canUpload() && ['draft', 'pending', 'approved', 'rejected'].includes(doc.status);
  }

  statusClass(status: string): string {
    const map: Record<string, string> = {
      draft: 'st-draft',
      pending: 'st-pending',
      approved: 'st-approved',
      submitted: 'st-submitted',
      validated: 'st-validated',
      cancelled: 'st-cancelled',
      rejected: 'st-rejected',
    };
    return map[status] ?? 'st-draft';
  }

  statusLabel(status: string): string {
    const map: Record<string, string> = {
      draft: 'Draft',
      pending: 'Pending Approval',
      approved: 'Approved',
      submitted: 'Submitted',
      validated: 'Validated',
      cancelled: 'Cancelled',
      rejected: 'Rejected',
    };
    return map[status] ?? status;
  }

  formatDate(d: string): string {
    if (!d) return '—';
    return new Date(d).toLocaleDateString('en-MY', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  }
  formatAmount(n: number): string {
    return `RM ${n.toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  get isRefType(): boolean {
    return this.docType !== 'invoice';
  }
}
