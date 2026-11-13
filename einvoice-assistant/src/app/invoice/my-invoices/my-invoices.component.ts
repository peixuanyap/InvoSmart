import { Component, OnInit, signal, computed, inject, HostListener } from '@angular/core';
import { withSelfBilled } from '../../core/services/document-route';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterModule } from '@angular/router';
import { debounceTime, distinctUntilChanged, Subject } from 'rxjs';
import { InvoiceService } from '../../core/services/invoice.service';
import { AuthService } from '../../core/services/auth.service';
import { PermissionsService } from '../../core/services/permissions.service';
import { InvoicePdfService } from '../../core/services/invoice-pdf.service';

type TypeFilter = 'all' | '01' | '02' | '03' | '04';

interface DocRow {
  id: number;
  docNumber: string;
  typeCode: string;
  typeLabel: string;
  typeClass: string;
  viewRoute: string;
  editRoute: string;
  clientName: string;
  clientInitial: string;
  amount: number;
  date: string;
  status: string;
  createdBy?: string;
  createdById?: number;
  approvedBy?: string;
  submittedAt?: string;
}

const TYPE_META: Record<string, { label: string; cls: string; route: string }> = {
  '01': { label: 'Invoice', cls: 'type-inv', route: '/invoices' },
  '02': { label: 'Credit Note', cls: 'type-cn', route: '/credit-notes' },
  '03': { label: 'Debit Note', cls: 'type-dn', route: '/debit-notes' },
  '04': { label: 'Refund Note', cls: 'type-rn', route: '/refunds' },
  '11': { label: 'Self-Billed Invoice', cls: 'type-inv', route: '/invoices' },
  '12': { label: 'Self-Billed Credit Note', cls: 'type-cn', route: '/credit-notes' },
  '13': { label: 'Self-Billed Debit Note', cls: 'type-dn', route: '/debit-notes' },
  '14': { label: 'Self-Billed Refund Note', cls: 'type-rn', route: '/refunds' },
};

const TABS: { key: TypeFilter; label: string; newRoute: string }[] = [
  { key: 'all', label: 'All', newRoute: '/invoices/new' },
  { key: '01', label: 'Invoices', newRoute: '/invoices/new' },
  { key: '02', label: 'Credit Notes', newRoute: '/credit-notes/new' },
  { key: '03', label: 'Debit Notes', newRoute: '/debit-notes/new' },
  { key: '04', label: 'Refund Notes', newRoute: '/refunds/new' },
];

const STATUSES = [
  'All statuses',
  'draft',
  'pending',
  'approved',
  'submitted',
  'validated',
  'cancelled',
  'rejected',
];

@Component({
  selector: 'app-my-invoices',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule],
  templateUrl: './my-invoices.component.html',
  styleUrls: ['./my-invoices.component.css'],
})
export class MyInvoicesComponent implements OnInit {
  private readonly invoiceSvc = inject(InvoiceService);
  private readonly auth = inject(AuthService);
  private readonly perms = inject(PermissionsService);
  private readonly router = inject(Router);
  private readonly pdfSvc = inject(InvoicePdfService);

  // ── Exposed constants for template ──────────────────────────────
  readonly TABS = TABS;
  readonly STATUSES = STATUSES;

  // ── Type tab ─────────────────────────────────────────────────────
  typeFilter = signal<TypeFilter>('all');

  // ── Filters (mirrors document-list) ─────────────────────────────
  searchQuery = '';
  dateFrom = '';
  dateTo = '';
  statusFilter = '';
  amountMin = '';
  amountMax = '';

  private search$ = new Subject<string>();

  // ── State ─────────────────────────────────────────────────────────
  loading = signal(true);
  allDocs = signal<DocRow[]>([]);
  totalItems = signal(0);
  currentPage = signal(1);
  readonly pageSize = 20;
  totalPages = computed(() => Math.ceil(this.totalItems() / this.pageSize) || 1);
  activeFilters = signal<{ label: string; key: string }[]>([]);
  activeDownloadId = signal<number | null>(null);
  dropdownPos = signal<{ top: number; right: number } | null>(null);

  // Client-side amount/date filtering (mirrors document-list)
  filteredDocs = computed(() => {
    let docs = this.allDocs();
    if (this.amountMin) docs = docs.filter((d) => d.amount >= +this.amountMin);
    if (this.amountMax) docs = docs.filter((d) => d.amount <= +this.amountMax);
    if (this.dateFrom) docs = docs.filter((d) => d.date >= this.dateFrom);
    if (this.dateTo) docs = docs.filter((d) => d.date <= this.dateTo);
    return docs;
  });

  // ── Permissions ──────────────────────────────────────────────────
  canUpload = computed(() => this.perms.canUpload());
  canApprove = computed(() => this.perms.canApproveInvoices());
  canExport = computed(() => this.perms.canExport());
  currentUserId = computed(() => this.auth.currentUser()?.id);
  isAdmin = computed(() => ['admin', 'super_admin'].includes(this.auth.currentUser()?.role ?? ''));

  // ── Tab counts ───────────────────────────────────────────────────
  counts = signal<Record<string, number>>({ all: 0, '01': 0, '02': 0, '03': 0, '04': 0 });

  ngOnInit() {
    this.loadDocuments();
    this.loadCounts();
    this.search$.pipe(debounceTime(350), distinctUntilChanged()).subscribe(() => {
      this.currentPage.set(1);
      this.loadDocuments();
    });
  }

  @HostListener('document:click')
  @HostListener('window:scroll')
  clickOutside() {
    this.isDropdownOpen.set(false);
    this.activeDownloadId.set(null);
    this.dropdownPos.set(null);
  }

  // ── Loaders ──────────────────────────────────────────────────────
  loadDocuments() {
    this.loading.set(true);
    const params: any = { page: this.currentPage(), limit: this.pageSize, createdByMe: true };
    const t = this.typeFilter();
    if (t !== 'all') params.typeCode = withSelfBilled(t);
    if (this.searchQuery.trim()) params.search = this.searchQuery.trim();
    if (this.statusFilter && this.statusFilter !== 'All statuses')
      params.status = this.statusFilter;

    this.invoiceSvc.getInvoices(params).subscribe({
      next: (res) => {
        this.allDocs.set(
          res.invoices.map((inv) => {
            const meta = TYPE_META[inv.type_code] ?? TYPE_META['01'];
            return {
              id: inv.id,
              docNumber: inv.invoice_number,
              typeCode: inv.type_code,
              typeLabel: meta.label,
              typeClass: meta.cls,
              viewRoute: meta.route,
              editRoute: meta.route,
              clientName: inv.client_name,
              clientInitial: (inv.client_name || '?')[0].toUpperCase(),
              amount: Number(inv.total_payable_amount),
              date: inv.issue_date?.slice(0, 10) || '',
              status: inv.status,
              createdBy: inv.created_by_name || undefined,
              createdById: inv.created_by,
              approvedBy: (inv as any).approved_by_name || undefined,
              submittedAt: ['submitted', 'validated'].includes(inv.status)
                ? (inv as any).updated_at?.slice(0, 10) || undefined
                : undefined,
            };
          }),
        );
        this.totalItems.set(res.total);
        this.loading.set(false);
      },
      error: () => {
        this.allDocs.set([]);
        this.loading.set(false);
      },
    });
  }

  loadCounts() {
    const fetch = (typeCode: string | null, key: string) => {
      const p: any = { limit: 1, createdByMe: true };
      if (typeCode) p.typeCode = withSelfBilled(typeCode);
      this.invoiceSvc.getInvoices(p).subscribe({
        next: (r) => this.counts.update((c) => ({ ...c, [key]: r.total })),
        error: () => {},
      });
    };
    fetch(null, 'all');
    fetch('01', '01');
    fetch('02', '02');
    fetch('03', '03');
    fetch('04', '04');
  }

  // ── Filter handlers (same pattern as document-list) ──────────────
  onSearchChange(value: string) {
    this.searchQuery = value;
    this.syncChips();
    this.search$.next(value);
  }

  onFilterChange() {
    this.currentPage.set(1);
    this.syncChips();
    this.loadDocuments();
  }

  setType(t: TypeFilter) {
    this.typeFilter.set(t);
    this.currentPage.set(1);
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

  goToPage(p: number) {
    if (p < 1 || p > this.totalPages()) return;
    this.currentPage.set(p);
    this.loadDocuments();
  }

  // ── Split button ─────────────────────────────────────────────────
  isDropdownOpen = signal(false);

  primaryNewLabel = computed(() => {
    const labels: Record<TypeFilter, string> = {
      all: 'New Invoice',
      '01': 'New Invoice',
      '02': 'New Credit Note',
      '03': 'New Debit Note',
      '04': 'New Refund Note',
    };
    return labels[this.typeFilter()];
  });

  toggleDropdown(e: MouseEvent) {
    e.stopPropagation();
    this.isDropdownOpen.update((v) => !v);
  }

  nav(path: string) {
    this.isDropdownOpen.set(false);
    this.router.navigate([path]);
  }

  newDocument() {
    const tab = TABS.find((t) => t.key === this.typeFilter()) ?? TABS[0];
    this.router.navigate([tab.newRoute]);
  }

  viewDocument(doc: DocRow) {
    this.router.navigate([doc.viewRoute, doc.id]);
  }
  editDocument(doc: DocRow) {
    this.router.navigate([doc.editRoute, doc.id, 'edit']);
  }

  submitDocument(doc: DocRow) {
    if (!confirm(`Submit ${doc.docNumber} for approval?`)) return;
    this.invoiceSvc.submitForApproval(doc.id).subscribe({
      next: () => this.loadDocuments(),
      error: (e) => alert(e.error?.message || 'Failed to submit'),
    });
  }

  approveDocument(doc: DocRow) {
    if (!confirm(`Approve ${doc.docNumber}?`)) return;
    this.invoiceSvc.approveInvoice(doc.id).subscribe({
      next: () => this.loadDocuments(),
      error: (e) => alert(e.error?.message || 'Failed to approve'),
    });
  }

  cancelDocument(doc: DocRow) {
    if (!confirm(`Cancel ${doc.docNumber}? This cannot be undone.`)) return;
    this.invoiceSvc.cancelInvoice(doc.id).subscribe({
      next: () => this.loadDocuments(),
      error: (e) => alert(e.error?.message || 'Failed to cancel'),
    });
  }

  toggleDownloadMenu(id: number, e: MouseEvent) {
    e.stopPropagation();
    if (this.activeDownloadId() === id) {
      this.activeDownloadId.set(null);
      this.dropdownPos.set(null);
      return;
    }
    const btn = e.currentTarget as HTMLElement;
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
        } else {
          const blob = new Blob([JSON.stringify(inv, null, 2)], { type: 'application/json' });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = `${inv.invoice_number}.json`;
          a.click();
        }
      },
      error: () => alert('Failed to load document for download'),
    });
  }

  // ── Permission guards ────────────────────────────────────────────
  isAuthor(doc: DocRow) {
    return doc.createdById === this.currentUserId() || this.isAdmin();
  }
  canEdit(doc: DocRow) {
    return this.canUpload() && this.isAuthor(doc) && ['draft', 'rejected'].includes(doc.status);
  }
  canSubmitDoc(doc: DocRow) {
    return this.canUpload() && this.isAuthor(doc) && doc.status === 'draft';
  }
  canApproveDoc(doc: DocRow) {
    return this.canApprove() && doc.status === 'pending';
  }
  canCancelDoc(doc: DocRow) {
    return this.isAuthor(doc) && ['draft', 'pending', 'approved', 'rejected'].includes(doc.status);
  }

  // ── Helpers ──────────────────────────────────────────────────────
  statusClass(s: string): string {
    const m: Record<string, string> = {
      draft: 'st-draft',
      pending: 'st-pending',
      approved: 'st-approved',
      submitted: 'st-submitted',
      validated: 'st-validated',
      cancelled: 'st-cancelled',
      rejected: 'st-rejected',
    };
    return m[s] ?? 'st-draft';
  }

  statusLabel(s: string): string {
    const m: Record<string, string> = {
      draft: 'Draft',
      pending: 'Pending Approval',
      approved: 'Approved',
      submitted: 'Submitted',
      validated: 'Validated',
      cancelled: 'Cancelled',
      rejected: 'Rejected',
    };
    return m[s] ?? s;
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
    return (
      'RM ' + n.toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    );
  }
}
