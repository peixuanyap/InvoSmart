import { Component, OnInit, signal, inject, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { InvoiceService, InvoiceDetail } from '../../core/services/invoice.service';
import { LhdnCodePipe } from '../../core/services/lhdn-code.pipe';
import { PermissionsService } from '../../core/services/permissions.service';
import { LhdnLookupService } from '../../core/services/lhdn-lookup.service';
import { InvoicePdfService } from '../../core/services/invoice-pdf.service';
import { AuthService } from '../../core/services/auth.service';

@Component({
  selector: 'app-invoice-details',
  standalone: true,
  imports: [CommonModule, RouterModule, LhdnCodePipe],
  templateUrl: './invoice-details.component.html',
  styleUrls: ['./invoice-details.component.css'],
})
export class InvoiceDetailsComponent implements OnInit {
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

  invoice = signal<InvoiceDetail | null>(null);
  loading = signal(true);
  error = signal('');
  cancelling = signal(false);
  submitting = signal(false);
  approving = signal(false);

  readonly Number = Number;

  ngOnInit() {
    const id = Number(this.route.snapshot.paramMap.get('id'));
    this.invoiceSvc.getInvoiceById(id).subscribe({
      next: (inv) => {
        this.invoice.set(inv);
        this.loading.set(false);
      },
      error: () => {
        this.error.set('Failed to load invoice.');
        this.loading.set(false);
      },
    });
  }

  get inv() {
    return this.invoice()!;
  }

  goBack() {
    history.back();
  }

  edit() {
    const inv = this.invoice();
    if (!inv) return;
    const isAdj = ['02', '03', '04', '12', '13', '14'].includes(inv.type_code);
    if (isAdj) {
      const base =
        inv.type_code === '02'
          ? '/credit-notes'
          : inv.type_code === '03'
            ? '/debit-notes'
            : '/refunds';
      this.router.navigate([base, inv.id, 'edit']);
    } else {
      this.router.navigate(['/invoices', inv.id, 'edit']);
    }
  }

  submit() {
    if (!confirm('Submit this invoice for approval?')) return;
    this.submitting.set(true);
    this.invoiceSvc.submitForApproval(this.inv.id).subscribe({
      next: () => {
        this.submitting.set(false);
        this.reload();
      },
      error: (err) => {
        this.submitting.set(false);
        alert(err.error?.message || 'Failed to submit');
      },
    });
  }

  cancel() {
    if (!confirm('Cancel this invoice? This cannot be undone.')) return;
    this.cancelling.set(true);
    this.invoiceSvc.cancelInvoice(this.inv.id).subscribe({
      next: () => {
        this.cancelling.set(false);
        this.reload();
      },
      error: (err) => {
        this.cancelling.set(false);
        alert(err.error?.message || 'Failed to cancel');
      },
    });
  }

  resubmit() {
    if (!confirm('Reopen this invoice for editing?')) return;
    this.invoiceSvc.resubmitInvoice(this.inv.id).subscribe({
      next: () => this.reload(),
      error: (err) => alert(err.error?.message || 'Failed'),
    });
  }

  private reload() {
    const id = Number(this.route.snapshot.paramMap.get('id'));
    this.loading.set(true);
    this.invoiceSvc.getInvoiceById(id).subscribe({
      next: (inv) => {
        this.invoice.set(inv);
        this.loading.set(false);
      },
      error: () => this.loading.set(false),
    });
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

  fmt(d: string | null): string {
    if (!d) return '—';
    return new Date(d).toLocaleDateString('en-MY', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  }
  fmtAmt(n: string | number | null): string {
    if (n === null || n === undefined) return '—';
    return `RM ${Number(n).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  private isAuthor(): boolean {
    const inv = this.invoice();
    if (!inv) return false;
    return inv.created_by === this.currentUserId() || this.isAdmin();
  }

  canEdit(): boolean {
    return this.isAuthor() && ['draft', 'rejected'].includes(this.invoice()?.status || '');
  }
  canSubmit(): boolean {
    return this.isAuthor() && this.invoice()?.status === 'draft';
  }
  canApprove(): boolean {
    return this.invoice()?.status === 'pending' && this.canApprovePerm();
  }
  canCancel(): boolean {
    return (
      this.isAuthor() &&
      ['draft', 'pending', 'approved', 'rejected'].includes(this.invoice()?.status || '')
    );
  }
  canResubmit(): boolean {
    return this.isAuthor() && this.invoice()?.status === 'rejected';
  }

  approve() {
    if (!confirm('Approve this invoice for LHDN submission?')) return;
    this.approving.set(true);
    this.invoiceSvc.approveInvoice(this.inv.id).subscribe({
      next: () => {
        this.approving.set(false);
        this.reload();
      },
      error: (err) => {
        this.approving.set(false);
        alert(err.error?.message || 'Failed to approve');
      },
    });
  }

  /** Join address parts, resolving state/country codes via LHDN lookup */
  joinAddress(parts: (string | null | undefined)[], isClient = false): string {
    return (parts || []).filter(Boolean).join(', ');
  }

  /** Build client address string with resolved state/country labels */
  clientAddress(): string {
    const inv = this.invoice();
    if (!inv) return '—';
    return (
      [
        inv.client_add1,
        inv.client_add2,
        inv.client_add3,
        inv.client_city,
        this.lhdn.getState(inv.client_state || ''),
        inv.client_postcode,
        this.lhdn.getCountry(inv.client_country || ''),
      ]
        .filter(Boolean)
        .join(', ') || '—'
    );
  }

  /** Build shipping address string */
  shippingAddress(): string {
    const s = this.invoice()?.shipping;
    if (!s) return '—';
    return (
      [
        s.add_line1,
        s.add_line2,
        s.add_line3,
        s.city,
        this.lhdn.getState(s.state || ''),
        s.postcode,
        this.lhdn.getCountry(s.country_code || ''),
      ]
        .filter(Boolean)
        .join(', ') || '—'
    );
  }

  compAddress(): string {
    const inv = this.invoice();
    if (!inv) return '—';
    return (
      [
        (inv as any).comp_add1,
        (inv as any).comp_add2,
        (inv as any).comp_add3,
        (inv as any).comp_city,
        this.lhdn.getState((inv as any).comp_state || ''),
        (inv as any).comp_postcode,
        this.lhdn.getCountry((inv as any).comp_country || ''),
      ]
        .filter(Boolean)
        .join(', ') || '—'
    );
  }

  get inv_approved_by_name(): string {
    return (this.invoice() as any)?.approved_by_name || '—';
  }

  get inv_created_by_name(): string {
    return (this.invoice() as any)?.created_by_name || '—';
  }

  openPdf() {
    const inv = this.invoice();
    if (inv) this.pdfSvc.generateAndOpen(inv);
  }

  downloadPdf() {
    const inv = this.invoice();
    if (inv) this.pdfSvc.downloadPdf(inv);
  }
}
