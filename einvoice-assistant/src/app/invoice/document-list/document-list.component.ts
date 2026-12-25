import { RejectionSource, shownStatus as shownStatusOf } from '../../core/einvoice/rejection-request';
import { Component, Input, OnInit, signal, computed, inject, HostListener } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterModule, Router } from '@angular/router';
import { debounceTime, distinctUntilChanged, Subject } from 'rxjs';
import { PermissionsService } from '../../core/services/permissions.service';
import { InvoiceService, InvoiceListItem, saveBlob } from '../../core/services/invoice.service';
import { approvalResultModal, APPROVING_MODAL } from '../../core/einvoice/approval-result';
import {
  routeBaseForDocType, isEditableStatus, editVoidsApproval, canSubmitToLhdn,
} from '../../core/services/document-route';
import {
  ConfirmModalComponent, ModalConfig,
} from '../../core/components/confirm-modal.component';
import { AuthService } from '../../core/services/auth.service';
import { TourService } from '../../core/tour/tour.service';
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
  /** The buyer asked MyInvois to reject it. */
  lhdn_rejection_requested_at?: string | null;
  validation_datetime?: string | null;
  refDocId?: string;
  createdBy?: string;
  createdById?: number;
  approvedBy?: string;
  submittedAt?: string;
}

@Component({
  selector: 'app-document-list',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule, ConfirmModalComponent],
  templateUrl: './document-list.component.html',
  styleUrls: ['./document-list.component.css', '../document-table.css'],
})
export class DocumentListComponent implements OnInit {
  @Input() docType: DocType = 'invoice';
  @Input() createdByMe: boolean = false;

  private readonly perms = inject(PermissionsService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly invoiceSvc = inject(InvoiceService);
  private readonly pdfSvc = inject(InvoicePdfService);
  private readonly tour = inject(TourService);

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
  statusFilter = 'All statuses';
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
      includeSelfBilled: true,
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
          lhdn_rejection_requested_at: inv.lhdn_rejection_requested_at ?? null,
          validation_datetime: (inv as any).validation_datetime ?? null,
          createdBy: inv.created_by_name || undefined,
          createdById: inv.created_by,
          approvedBy: inv.approved_by_name || undefined,
          refDocId: inv.original_invoice_number || undefined,
          submittedAt:
            inv.status === 'submitted' || inv.status === 'validated'
              ? (inv as any).updated_at?.slice(0, 10) || undefined
              : undefined,
        }));
        this.allDocs.set(rows);
        this.totalItems.set(res.total);
        this.loading.set(false);
        if (rows.length) this.tour.offer('document-list');   // explains the row buttons once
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
    if (key === 'status') this.statusFilter = 'All statuses';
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
    this.statusFilter = 'All statuses';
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
    this.router.navigate([routeBaseForDocType(this.docType), id]);
  }

  editDocument(id: number) {
    this.router.navigate([routeBaseForDocType(this.docType), id, 'edit']);
  }

  // ── Confirmation / result modal ──────────────────────────────────
  // Replaces confirm()/alert(), which cannot be styled and render a multi-line
  // LHDN rejection as an unreadable block.
  modalOpen = signal(false);
  modalConfig = signal<ModalConfig>({ title: '' });
  private onConfirmAction: (() => void) | null = null;

  /** Opens a confirmation dialog; `action` runs when the user confirms. */
  private askConfirm(config: ModalConfig, action: () => void) {
    this.onConfirmAction = action;
    this.modalConfig.set(config);
    this.modalOpen.set(true);
  }

  /** Opens an acknowledgement dialog with no action attached. */
  private showMessage(config: ModalConfig) {
    this.onConfirmAction = null;
    this.modalConfig.set({ ...config, acknowledgeOnly: true });
    this.modalOpen.set(true);
  }

  onModalConfirm() {
    const action = this.onConfirmAction;
    this.onConfirmAction = null;
    this.modalOpen.set(false);
    action?.();
  }

  onModalDismiss() {
    this.onConfirmAction = null;
    this.modalOpen.set(false);
  }

  /** Pulls a usable message out of an HTTP error. */
  private errorText(err: any, fallback: string): string {
    return err?.error?.message || err?.message || fallback;
  }

  /** LHDN and validation errors arrive as a list; flatten for the modal. */
  private errorDetails(err: any): string[] {
    const d = err?.error?.data;
    if (Array.isArray(d?.errors)) {
      return d.errors.map((e: any) => e.message || String(e));
    }
    const inner = d?.lhdnError?.details || d?.lhdnError?.innerError;
    if (Array.isArray(inner)) {
      return inner.map((e: any) =>
        `${e.propertyPath ? e.propertyPath + ': ' : ''}${e.message || e.code || ''}`,
      );
    }
    return [];
  }

  // ── Row actions ─────────────────────────────────────────────

  startEdit(doc: DocumentRow) {
    // Editing an approved document cancels the sign-off, so say so first.
    if (this.editVoids(doc)) {
      const verb = doc.status === 'approved' ? 'approved' : 'submitted for approval';
      this.askConfirm(
        {
          icon: 'edit_note',
          variant: 'warning',
          title: 'Editing cancels the approval',
          message:
            `${doc.docId} has already been ${verb}.\n\n` +
            'Editing it will cancel that approval and send it back for approval again.',
          confirmLabel: 'Edit anyway',
        },
        () => this.editDocument(doc.id),
      );
      return;
    }
    this.editDocument(doc.id);
  }

  approveDocument(doc: DocumentRow) {
    this.askConfirm(
      {
        icon: 'check_circle',
        variant: 'success',
        title: 'Approve for LHDN',
        message: `Approve ${doc.docId}? It can then be submitted to LHDN.`,
        confirmLabel: 'Approve',
      },
      () => {
        this.modalConfig.set(APPROVING_MODAL);
        this.modalOpen.set(true);
        this.invoiceSvc.approveInvoice(doc.id).subscribe({
          next: (d) => {
            this.modalOpen.set(false);
            this.loadDocuments();
            const m = approvalResultModal(d?.lhdn);   // sent to LHDN too, when switched on
            if (m) this.showMessage(m);
          },
          error: (err) =>
            this.showMessage({
              icon: 'error_outline',
              variant: 'danger',
              title: 'Could not approve',
              message: this.errorText(err, 'Failed to approve this document.'),
              details: this.errorDetails(err),
            }),
        });
      },
    );
  }

  submitDocument(doc: DocumentRow) {
    this.askConfirm(
      {
        icon: 'send',
        variant: 'info',
        title: 'Submit for approval',
        message: `Send ${doc.docId} to an approver for review?`,
        confirmLabel: 'Submit',
      },
      () =>
        this.invoiceSvc.submitForApproval(doc.id).subscribe({
          next: () => this.loadDocuments(),
          error: (err) =>
            this.showMessage({
              icon: 'error_outline',
              variant: 'danger',
              title: 'Could not submit',
              message: this.errorText(err, 'Failed to submit for approval.'),
              details: this.errorDetails(err),
            }),
        }),
    );
  }

  /**
   * Sends an approved document to LHDN MyInvois.
   *
   * This can take up to about 30 seconds: the server submits, then polls for the
   * asynchronous validation verdict before replying. The modal stays open with
   * a spinner rather than leaving the user wondering.
   */
  sendToLhdn(doc: DocumentRow) {
    this.askConfirm(
      {
        icon: 'cloud_upload',
        variant: 'info',
        title: 'Submit to LHDN',
        message:
          `Submit ${doc.docId} to LHDN MyInvois?\n\n` +
          'Once validated it cannot be edited — changes would need a credit, ' +
          'debit or refund note.',
        confirmLabel: 'Submit to LHDN',
      },
      () => {
        this.modalConfig.set({
          icon: 'cloud_upload',
          variant: 'info',
          title: 'Submitting to LHDN…',
          message: 'Waiting for the validation result. This usually takes a few seconds, and at most about 30.',
          acknowledgeOnly: true,
          confirmLabel: 'Please wait',
          busy: true,
        });
        this.modalOpen.set(true);

        this.invoiceSvc.submitToLhdn(doc.id).subscribe({
          next: (r) => {
            this.loadDocuments();
            this.showMessage(
              r.pending
                ? {
                    icon: 'schedule',
                    variant: 'warning',
                    title: 'Accepted, still validating',
                    message:
                      `LHDN accepted ${doc.docId} but has not finished validating it. ` +
                      'Check back shortly for the final status.',
                    details: [`UUID: ${r.uuid ?? '\u2014'}`],
                  }
                : {
                    icon: 'verified',
                    variant: 'success',
                    title: 'Validated by LHDN',
                    message: `${doc.docId} was accepted and validated.`,
                    details: [
                      `UUID: ${r.uuid ?? '\u2014'}`,
                      ...(r.longId ? [`Long ID: ${r.longId}`] : []),
                      ...(r.signed ? ['Digitally signed (document version 1.1)'] : []),
                    ],
                  },
            );
          },
          error: (err) =>
            this.showMessage({
              icon: 'gpp_bad',
              variant: 'danger',
              title: 'LHDN rejected this document',
              message: this.errorText(err, 'The submission was not accepted.'),
              details: this.errorDetails(err),
            }),
        });
      },
    );
  }

  resubmitDocument(doc: DocumentRow) {
    this.askConfirm(
      {
        icon: 'restart_alt',
        variant: 'warning',
        title: 'Reopen for editing',
        message: `Reopen ${doc.docId} so it can be edited again?`,
        confirmLabel: 'Reopen',
      },
      () =>
        this.invoiceSvc.resubmitInvoice(doc.id).subscribe({
          next: () => this.loadDocuments(),
          error: (err) =>
            this.showMessage({
              icon: 'error_outline',
              variant: 'danger',
              title: 'Could not reopen',
              message: this.errorText(err, 'Failed to reopen this document.'),
              details: this.errorDetails(err),
            }),
        }),
    );
  }

  cancelDocument(doc: DocumentRow) {
    this.askConfirm(
      {
        icon: 'cancel',
        variant: 'danger',
        title: 'Cancel document',
        message: `Cancel ${doc.docId}? This cannot be undone.`,
        confirmLabel: 'Cancel document',
        cancelLabel: 'Keep it',
      },
      () =>
        this.invoiceSvc.cancelInvoice(doc.id).subscribe({
          next: () => this.loadDocuments(),
          error: (err) =>
            this.showMessage({
              icon: 'error_outline',
              variant: 'danger',
              title: 'Could not cancel',
              message: this.errorText(err, 'Failed to cancel this document.'),
              details: this.errorDetails(err),
            }),
        }),
    );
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

  /**
   * PDF: printable copy. JSON / XML: the LHDN UBL e-invoice, built by the
   * server with the same code that submits it, so it is exactly what MyInvois
   * receives (the same file as Download on the document page).
   */
  downloadDocument(id: number, format: 'pdf' | 'json' | 'xml') {
    this.activeDownloadId.set(null);
    if (format !== 'pdf') {
      this.invoiceSvc.downloadUbl(id, format).subscribe({
        next: ({ blob, fileName }) => saveBlob(blob, fileName),
        error: (e) => this.showMessage({
          icon: 'error_outline',
          variant: 'danger',
          title: 'Download failed',
          message: this.errorText(e, 'Could not create this file.'),
        }),
      });
      return;
    }
    this.invoiceSvc.getInvoiceById(id).subscribe({
      next: (inv) => this.pdfSvc.downloadPdf(inv),
      error: (e) => this.showMessage({
          icon: 'error_outline',
          variant: 'danger',
          title: 'Download failed',
          message: this.errorText(e, 'Could not create this file.'),
        }),
    });
  }

  // ── Row visibility rules (lowercase status from backend) ─────────
  isAuthor(doc: DocumentRow): boolean {
    return doc.createdById === this.currentUserId() || this.isAdmin();
  }

  isAdmin = computed(() => ['admin', 'super_admin'].includes(this.auth.currentUser()?.role ?? ''));

  /**
   * Editable while the document has not been lodged with LHDN. Editing a
   * pending or approved document voids the approval — the same rule the
   * detail page and the server-side guard use, shared so they cannot diverge.
   */
  canEdit(doc: DocumentRow): boolean {
    return this.canUpload() && this.isAuthor(doc) && isEditableStatus(doc.status);
  }

  /** True when editing this document would cancel an existing approval. */
  editVoids(doc: DocumentRow): boolean {
    return editVoidsApproval(doc.status);
  }

  /** Approved documents that have not yet gone to LHDN. */
  canSendToLhdn(doc: DocumentRow): boolean {
    return this.canApprove() && canSubmitToLhdn(doc.status);
  }
  canSubmitDoc(doc: DocumentRow): boolean {
    return this.canUpload() && this.isAuthor(doc) && doc.status === 'draft';
  }
  canApprovDoc(doc: DocumentRow): boolean {
    return this.canApprove() && doc.status === 'pending';
  }
  canCancel(doc: DocumentRow): boolean {
    return this.canUpload() && this.isAuthor(doc) && ['draft', 'pending', 'approved', 'rejected'].includes(doc.status);
  }

  /** The status to show: a validated document the buyer asked to reject says so. */
  /** "Rejection requested" only while the buyer's request can still be acted on (72 hours). */
  shownStatus(d: RejectionSource | null | undefined): string { return shownStatusOf(d); }

  statusClass(status: string): string {
    const map: Record<string, string> = {
      draft: 'st-draft',
      pending: 'st-pending',
      approved: 'st-approved',
      submitted: 'st-submitted',
      validated: 'st-validated',
      cancelled: 'st-cancelled',
      rejected: 'st-rejected',
      rejection_requested: 'st-pending',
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
      rejection_requested: 'Rejection requested',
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