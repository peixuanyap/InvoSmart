import { Component, OnInit, signal, inject, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { InvoiceService, InvoiceDetail } from '../../core/services/invoice.service';
import { LhdnCodePipe } from '../../core/services/lhdn-code.pipe';
import { PermissionsService } from '../../core/services/permissions.service';
import { LhdnLookupService } from '../../core/services/lhdn-lookup.service';
import { InvoicePdfService } from '../../core/services/invoice-pdf.service';
import { AuthService } from '../../core/services/auth.service';

// Map type_code → document label and back-route
const ADJ_META: Record<string, { label: string; editBase: string; listBase: string }> = {
  '02': { label: 'Credit Note', editBase: '/credit-notes', listBase: '/credit-notes' },
  '03': { label: 'Debit Note', editBase: '/debit-notes', listBase: '/debit-notes' },
  '04': { label: 'Refund Note', editBase: '/refunds', listBase: '/refunds' },
  '12': { label: 'Self-Billed Credit Note', editBase: '/credit-notes', listBase: '/credit-notes' },
  '13': { label: 'Self-Billed Debit Note', editBase: '/debit-notes', listBase: '/debit-notes' },
  '14': { label: 'Self-Billed Refund Note', editBase: '/refunds', listBase: '/refunds' },
};

@Component({
  selector: 'app-adjustment-details',
  standalone: true,
  imports: [CommonModule, RouterModule, LhdnCodePipe],
  templateUrl: './adjustment-details.component.html',
  styleUrls: ['./adjustment-details.component.css'],
})
export class AdjustmentDetailsComponent implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly invoiceSvc = inject(InvoiceService);
  private readonly perms = inject(PermissionsService);
  private readonly lhdn = inject(LhdnLookupService);
  private readonly pdfSvc = inject(InvoicePdfService);
  private readonly auth = inject(AuthService);

  canApprovePerm = computed(() => this.perms.canApproveInvoices());
  canExport = computed(() => this.perms.canExport());
  isAdmin = computed(() => ['admin', 'super_admin'].includes(this.auth.currentUser()?.role ?? ''));
  currentUserId = computed(() => this.auth.currentUser()?.id);

  doc = signal<InvoiceDetail | null>(null);
  loading = signal(true);
  error = signal('');
  cancelling = signal(false);
  submitting = signal(false);
  approving = signal(false);

  readonly Number = Number;

  // Original invoice — fetched separately to show its details
  origInvoice = signal<Partial<InvoiceDetail> | null>(null);
  loadingOrig = signal(false);

  ngOnInit() {
    const id = Number(this.route.snapshot.paramMap.get('id'));
    this.invoiceSvc.getInvoiceById(id).subscribe({
      next: (d) => {
        this.doc.set(d);
        this.loading.set(false);
        // Fetch original invoice for context if referenced
        if (d.original_invoice_id) {
          this.loadingOrig.set(true);
          this.invoiceSvc.getInvoiceById(d.original_invoice_id).subscribe({
            next: (orig) => {
              this.origInvoice.set(orig);
              this.loadingOrig.set(false);
            },
            error: () => this.loadingOrig.set(false),
          });
        }
      },
      error: () => {
        this.error.set('Failed to load document.');
        this.loading.set(false);
      },
    });
  }

  get d() {
    return this.doc()!;
  }

  meta() {
    return ADJ_META[this.doc()?.type_code ?? '02'] ?? ADJ_META['02'];
  }

  // Is this a refund note (shows payment info)
  isRefund() {
    return ['04', '14'].includes(this.doc()?.type_code ?? '');
  }

  goBack() {
    history.back();
  }

  edit() {
    const doc = this.doc();
    if (!doc) return;
    this.router.navigate([this.meta().editBase, doc.id, 'edit']);
  }

  submit() {
    if (!confirm('Submit this document for approval?')) return;
    this.submitting.set(true);
    this.invoiceSvc.submitForApproval(this.d.id).subscribe({
      next: () => {
        this.submitting.set(false);
        this.reload();
      },
      error: (e) => {
        this.submitting.set(false);
        alert(e.error?.message || 'Failed to submit');
      },
    });
  }

  approve() {
    if (!confirm('Approve this document for LHDN submission?')) return;
    this.approving.set(true);
    this.invoiceSvc.approveInvoice(this.d.id).subscribe({
      next: () => {
        this.approving.set(false);
        this.reload();
      },
      error: (e) => {
        this.approving.set(false);
        alert(e.error?.message || 'Failed to approve');
      },
    });
  }

  cancel() {
    if (!confirm('Cancel this document? This cannot be undone.')) return;
    this.cancelling.set(true);
    this.invoiceSvc.cancelInvoice(this.d.id).subscribe({
      next: () => {
        this.cancelling.set(false);
        this.reload();
      },
      error: (e) => {
        this.cancelling.set(false);
        alert(e.error?.message || 'Failed to cancel');
      },
    });
  }

  private reload() {
    const id = Number(this.route.snapshot.paramMap.get('id'));
    this.loading.set(true);
    this.invoiceSvc.getInvoiceById(id).subscribe({
      next: (d) => {
        this.doc.set(d);
        this.loading.set(false);
      },
      error: () => this.loading.set(false),
    });
  }

  // ── Permission guards ──────────────────────────────────────────
  private isAuthor(): boolean {
    return this.doc()?.created_by === this.currentUserId() || this.isAdmin();
  }
  canEdit(): boolean {
    return this.isAuthor() && ['draft', 'rejected'].includes(this.doc()?.status || '');
  }
  canSubmit(): boolean {
    return this.isAuthor() && this.doc()?.status === 'draft';
  }
  canApprove(): boolean {
    return this.doc()?.status === 'pending' && this.canApprovePerm();
  }
  canCancel(): boolean {
    return (
      this.isAuthor() &&
      ['draft', 'pending', 'approved', 'rejected'].includes(this.doc()?.status || '')
    );
  }

  // ── Formatters ─────────────────────────────────────────────────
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

  fmt(d: string | null | undefined): string {
    if (!d) return '—';
    return new Date(d).toLocaleDateString('en-MY', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  }

  fmtAmt(n: string | number | null | undefined): string {
    if (n === null || n === undefined) return '—';
    return `RM ${Number(n).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  clientAddress(): string {
    const d = this.doc();
    if (!d) return '—';
    return (
      [
        d.client_add1,
        d.client_add2,
        d.client_add3,
        d.client_city,
        this.lhdn.getState(d.client_state || ''),
        d.client_postcode,
        this.lhdn.getCountry(d.client_country || ''),
      ]
        .filter(Boolean)
        .join(', ') || '—'
    );
  }

  openPdf() {
    const d = this.doc();
    if (d) this.pdfSvc.generateAndOpen(d);
  }
  downloadPdf() {
    const d = this.doc();
    if (d) this.pdfSvc.downloadPdf(d);
  }
}
