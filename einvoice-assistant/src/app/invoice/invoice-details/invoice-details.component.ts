import { RejectionSource, shownStatus as shownStatusOf } from '../../core/einvoice/rejection-request';
import { LhdnStatusService } from '../../core/lhdn-status/lhdn-status.service';
import { canViewInBrowser, fileKind, fileSize, showFile } from '../../core/services/attachment-view';
import { PrecheckPanelComponent } from '../../core/precheck/precheck-panel.component';
import { LhdnHelpComponent } from '../../core/precheck/lhdn-help.component';
import { PrecheckResult, PrecheckService } from '../../core/precheck/precheck.service';
import { Component, DestroyRef, OnInit, signal, inject, computed, HostListener } from '@angular/core';
import { VerdictWatch } from '../../core/einvoice/verdict-watch';
import { CommonModule, formatDate } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import {
  InvoiceService,
  InvoiceDetail,
  AdjustmentNote,
  LhdnWindow,
  UblFormat,
  ValidationResult,
  saveBlob,
} from '../../core/services/invoice.service';
import { canSubmitToLhdn } from '../../core/services/document-route';
import { approvalResultModal, APPROVING_MODAL } from '../../core/einvoice/approval-result';
import { documentTimeline } from '../../core/einvoice/document-timeline';
import { formatQuantity, unitSuffix } from '../../core/einvoice/quantity';
import { TourService } from '../../core/tour/tour.service';
import {
  ConfirmModalComponent, ModalConfig,
} from '../../core/components/confirm-modal.component';
import { LhdnCodePipe } from '../../core/services/lhdn-code.pipe';
import { PermissionsService } from '../../core/services/permissions.service';
import { LhdnLookupService } from '../../core/services/lhdn-lookup.service';
import { InvoicePdfService } from '../../core/services/invoice-pdf.service';
import { AuthService } from '../../core/services/auth.service';
import { linesTotal } from '../../core/einvoice/invoice-calc';
import { ApprovalDecisionModalComponent } from '../../core/components/approval-decision-modal.component';

@Component({
  selector: 'app-invoice-details',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule, LhdnCodePipe, ConfirmModalComponent, ApprovalDecisionModalComponent, PrecheckPanelComponent, LhdnHelpComponent],
  templateUrl: './invoice-details.component.html',
  styleUrls: ['./invoice-details.component.css'],
})
export class InvoiceDetailsComponent implements OnInit {
  /** Not connected to MyInvois: Submit to LHDN is disabled (the bar above the page says who can fix it). */
  readonly lhdnStatus = inject(LhdnStatusService);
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
  /** Activity list: created, sent for approval, approved, validated, cancelled, with times. */
  timeline = computed(() => documentTimeline(this.invoice()));
  loading = signal(true);
  error = signal('');
  // ── Attached files: PDFs and images open in a new tab, others download ──
  attachError = signal('');
  canView = canViewInBrowser;
  kindOf = fileKind;
  sizeOf = fileSize;
  openAttachment(docId: number, att: { id: number; file_name: string; mime_type: string | null }) {
    this.attachError.set('');
    const tab = this.canView(att.mime_type) ? window.open('', '_blank') : null;
    this.invoiceSvc.attachment(docId, att.id).subscribe({
      next: (blob) => showFile(blob, att.file_name, tab),
      error: () => { tab?.close(); this.attachError.set(`Could not open ${att.file_name}. Try again.`); },
    });
  }

  cancelling = signal(false);
  submitting = signal(false);
  approving = signal(false);

  readonly Number = Number;

  /** While LHDN is still validating, re-check every 30 s so the verdict shows without a reload. */
  private readonly verdictWatch = new VerdictWatch(() => this.recheckVerdict());
  private readonly stopWatch = inject(DestroyRef).onDestroy(() => this.verdictWatch.stop());

  private recheckVerdict() {
    const id = Number(this.route.snapshot.paramMap.get('id'));
    this.invoiceSvc.getInvoiceById(id).subscribe({
      next: (d) => {
        const changed = d.status !== this.invoice()?.status;
        this.invoice.set(d);
        if (changed) this.loadLhdnWindow();
        this.verdictWatch.update(d.status);
      },
      error: () => {},          // a missed check is retried on the next tick
    });
  }

  ngOnInit() {
    const id = Number(this.route.snapshot.paramMap.get('id'));
    this.invoiceSvc.getInvoiceById(id).subscribe({
      next: (inv) => {
        this.invoice.set(inv);
        this.loading.set(false);
        this.loadLhdnWindow();
        this.verdictWatch.update(inv.status);
      },
      error: () => {
        this.error.set('Failed to load invoice.');
        this.loading.set(false);
      },
    });
  }

  // ── 72-hour MyInvois window (e-Invoice Guideline v4.8 §2.3.6) ─────
  lhdnWindow = signal<LhdnWindow | null>(null);
  showCancelLhdn = signal(false);
  cancelReason = '';
  cancellingLhdn = signal(false);

  loadLhdnWindow() {
    const inv = this.invoice();
    if (!inv || !['validated', 'cancelled'].includes(inv.status)) { this.lhdnWindow.set(null); this.offerTour(); return; }
    this.invoiceSvc.getLhdnWindow(inv.id).subscribe({
      next: (w) => { this.lhdnWindow.set(w); this.offerTour(); },
      error: () => this.offerTour(),
    });
  }

  /** First time a document at this stage is opened: what each button does. */
  private readonly tour = inject(TourService);
  private offerTour() {
    const s = this.invoice()?.status;
    if (s) this.tour.offer('document-details:' + s);
  }

  /** The note types that correct this document after the window closes. */
  // ── Notes issued against this invoice ──────────────────────────────
  noteRoute(n: AdjustmentNote) {
    return n.kind === 'credit' ? '/credit-notes' : n.kind === 'debit' ? '/debit-notes' : '/refunds';
  }
  /** The whole row opens the note; the number stays a link for keyboard and new-tab use. */
  openNote(n: AdjustmentNote) { this.router.navigate([this.noteRoute(n), n.id]); }
  noteTypeLabel(n: AdjustmentNote) {
    const base = n.kind === 'credit' ? 'credit note' : n.kind === 'debit' ? 'debit note' : 'refund note';
    return ['12', '13', '14'].includes(n.type_code) ? `Self-billed ${base}` : base[0].toUpperCase() + base.slice(1);
  }
  /** Invalid and cancelled notes never changed the amount: shown struck through. */
  noteVoid(n: AdjustmentNote) { return n.status === 'cancelled' || n.lhdn_status === 'Invalid'; }
  noteStatus(n: AdjustmentNote): { text: string; cls: string } {
    const d = (v: string | null) => (v ? ` ${formatDate(v, 'dd MMM y', 'en-US')}` : '');
    if (n.status === 'validated') return { text: `Validated${d(n.validation_datetime)}`, cls: 'is-ok' };
    if (n.status === 'cancelled') return { text: `Cancelled${d(n.lhdn_cancelled_at)}`, cls: 'is-bad' };
    if (n.lhdn_status === 'Invalid') return { text: 'Rejected by LHDN', cls: 'is-bad' };
    if (n.status === 'submitted') return { text: 'Awaiting LHDN validation', cls: 'is-wait' };
    return { text: 'Awaiting approval', cls: 'is-wait' };
  }

  readonly adjustRoutes = [
    { path: '/credit-notes/new', label: 'Credit note', icon: 'note_alt' },
    { path: '/debit-notes/new', label: 'Debit note', icon: 'request_quote' },
    { path: '/refunds/new', label: 'Refund note', icon: 'currency_exchange' },
  ];

  cancelInLhdn() {
    const reason = this.cancelReason.trim();
    if (!reason) return;
    this.cancellingLhdn.set(true);
    this.invoiceSvc.cancelInLhdn(this.inv.id, reason).subscribe({
      next: (res) => {
        this.cancellingLhdn.set(false);
        this.showCancelLhdn.set(false);
        this.showMessage({ icon: 'check_circle', variant: 'success', title: 'Cancelled in MyInvois', message: res.message });
        this.reload();
      },
      error: (err) => {
        this.cancellingLhdn.set(false);
        this.showMessage({
          icon: 'error_outline', variant: 'danger', title: 'Could not cancel in MyInvois',
          message: this.errorText(err, 'Could not cancel.'), details: this.errorDetails(err),
        });
        this.loadLhdnWindow();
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

    // Editing an approved document invalidates the sign-off, so the user is
    // told before they lose it rather than after.
    if (this.editVoidsApproval()) {
      const verb = inv.status === 'approved' ? 'approved' : 'submitted for approval';
      this.askConfirm(
        {
          icon: 'edit_note',
          variant: 'warning',
          title: 'Editing cancels the approval',
          message:
            `This invoice has already been ${verb}.\n\n` +
            'Editing it will cancel that approval and send it back for approval again.',
          confirmLabel: 'Edit anyway',
        },
        () => this.navigateToEdit(inv),
      );
      return;
    }
    this.navigateToEdit(inv);
  }

  /** Routes to the right edit screen for this document type. */
  private navigateToEdit(inv: InvoiceDetail) {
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
    this.askConfirm(
      {
        icon: 'send',
        variant: 'info',
        title: 'Submit for approval',
        message: 'Send this document to an approver for review?',
        confirmLabel: 'Submit',
      },
      () => {
        this.submitting.set(true);
        this.invoiceSvc.submitForApproval(this.inv.id).subscribe({
      next: () => {
        this.submitting.set(false);
        this.reload();
      },
      error: (err) => {
        this.submitting.set(false);
        this.showMessage({
              icon: 'error_outline', variant: 'danger',
              title: 'Could not submit',
              message: this.errorText(err, 'Could not submit.'),
              details: this.errorDetails(err),
            });
      },
      });
      },
    );
  }

  cancel() {
    this.askConfirm(
      {
        icon: 'cancel',
        variant: 'danger',
        title: 'Cancel document',
        message: 'Cancel this document? This cannot be undone.',
        confirmLabel: 'Cancel document',
        cancelLabel: 'Keep it',
      },
      () => {
        this.cancelling.set(true);
        this.invoiceSvc.cancelInvoice(this.inv.id).subscribe({
      next: () => {
        this.cancelling.set(false);
        this.reload();
      },
      error: (err) => {
        this.cancelling.set(false);
        this.showMessage({
              icon: 'error_outline', variant: 'danger',
              title: 'Could not cancel',
              message: this.errorText(err, 'Could not cancel.'),
              details: this.errorDetails(err),
            });
      },
      });
      },
    );
  }

  resubmit() {
    this.askConfirm(
      {
        icon: 'restart_alt',
        variant: 'warning',
        title: 'Reopen for editing',
        message: 'Reopen this document so it can be edited again?',
        confirmLabel: 'Reopen',
      },
      () =>
        this.invoiceSvc.resubmitInvoice(this.inv.id).subscribe({
      next: () => this.reload(),
      error: (err) => this.showMessage({ icon: 'error_outline', variant: 'danger', title: 'Could not reopen', message: this.errorText(err, 'Could not reopen.'), details: this.errorDetails(err) }),
        }),
    );
  }

  private reload() {
    const id = Number(this.route.snapshot.paramMap.get('id'));
    this.loading.set(true);
    this.invoiceSvc.getInvoiceById(id).subscribe({
      next: (inv) => {
        this.invoice.set(inv);
        this.loading.set(false);
        this.loadLhdnWindow();
        this.verdictWatch.update(inv.status);
      },
      error: () => this.loading.set(false),
    });
  }

  /** The status to show: a validated document the buyer asked to reject says so. */
  /** "Rejection requested" only while the buyer's request can still be acted on (72 hours). */
  shownStatus(d: RejectionSource | null | undefined): string { return shownStatusOf(d); }

  statusLabel(s: string): string {
    const m: Record<string, string> = {
      draft: 'Draft',
      pending: 'Pending Approval',
      approved: 'Approved',
      submitted: 'Submitted',
      validated: 'Validated',
      cancelled: 'Cancelled',
      rejected: 'Rejected',
      rejection_requested: 'Rejection requested',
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
      rejection_requested: 'st-pending',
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
  /** Subtotal row: the lines, before the invoice discount and charge. */
  readonly linesTotal = linesTotal;

  fmtAmt(n: string | number | null): string {
    if (n === null || n === undefined) return '—';
    return `RM ${Number(n).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  private isAuthor(): boolean {
    const inv = this.invoice();
    if (!inv) return false;
    return inv.created_by === this.currentUserId() || this.isAdmin();
  }

  /**
   * Anything not yet lodged with LHDN can be edited. Editing a pending or
   * approved invoice VOIDS the approval and sends it back for re-approval —
   * see editVoidsApproval() below, which drives the confirmation prompt.
   *
   * Once submitted or validated the document is immutable: LHDN's own model
   * requires a credit, debit or refund note to adjust it.
   */
  canEdit(): boolean {
    return (
      this.isAuthor() &&
      ['draft', 'rejected', 'pending', 'approved'].includes(this.invoice()?.status || '')
    );
  }

  /** True when editing would invalidate an existing approval. */
  editVoidsApproval(): boolean {
    return ['pending', 'approved'].includes(this.invoice()?.status || '');
  }
  canSubmit(): boolean {
    return this.isAuthor() && this.invoice()?.status === 'draft';
  }
  /** The author of a pending document, while someone else can approve it. */
  selfApprovalBlocked(): boolean {
    return this.canApprove() && !!(this.invoice() as any)?.self_approval_blocked;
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

  /** LHDN marked the last submission Invalid and it has not been accepted since. */
  rejectedByLhdn(): boolean {
    const d = this.invoice();
    return d?.lhdn_status === 'Invalid' && ['rejected', 'draft', 'pending', 'approved'].includes(d.status);
  }

  /** LHDN's reasons for that verdict, as stored with the document. */
  lhdnReasons = computed<string[]>(() => {
    const d = this.invoice();
    if (!d?.lhdn_validation_errors || d.lhdn_status !== 'Invalid') return [];
    try {
      const list = JSON.parse(d.lhdn_validation_errors);
      return Array.isArray(list) ? list.map(String).filter(Boolean) : [];
    } catch {
      return [];
    }
  });

  // ── Approve / Reject: the same dialog as Pending Approvals ──────────
  decision = signal<'approve' | 'reject' | null>(null);
  rejecting = signal(false);
  /** "invoice", "credit note"…, for the dialog's title. */
  decisionDocType(): string { return 'invoice'; }
  /** The amount as Pending Approvals shows it. */
  decisionAmount(): string {
    const doc: any = this.inv;
    const cur = doc?.currency_code || 'MYR';
    const v = Number(doc?.total_payable_amount || 0).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return cur === 'MYR' ? `RM ${v}` : `${cur} ${v}`;
  }

  approve() { this.decision.set('approve'); }
  /** Sends a pending document back to its author with a reason. */
  reject() { this.decision.set('reject'); }

  onDecision(reason: string) {
    const action = this.decision();
    if (action === 'reject') {
      this.rejecting.set(true);
      this.invoiceSvc.rejectInvoice(this.inv.id, reason).subscribe({
        next: () => {
          this.rejecting.set(false);
          this.decision.set(null);
          this.reload();
        },
        error: (err) => {
          this.rejecting.set(false);
          this.decision.set(null);
          this.showMessage({
            icon: 'error_outline', variant: 'danger',
            title: 'Could not reject',
            message: this.errorText(err, 'Could not reject.'),
            details: this.errorDetails(err),
          });
        },
      });
    } else if (action === 'approve') {
      this.doApprove();
    }
  }

  private doApprove() {
        this.approving.set(true);
        this.invoiceSvc.approveInvoice(this.inv.id).subscribe({
      next: (res) => {
        this.approving.set(false);
        this.decision.set(null);
        this.reload();
        const m = approvalResultModal(res?.lhdn);   // sent to LHDN too, when switched on
        if (m) this.showMessage(m);
      },
      error: (err) => {
        this.approving.set(false);
        this.decision.set(null);
        this.showMessage({
              icon: 'error_outline', variant: 'danger',
              title: 'Could not approve',
              message: this.errorText(err, 'Could not approve.'),
              details: this.errorDetails(err),
            });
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

  /** "12 kg", "2": trailing zeros and the plain-count unit (C62) left out. */
  qty(quantity: string | number, unitCode: string | null): string {
    return formatQuantity(quantity, unitSuffix(unitCode, (c) => this.lhdn.getUom(c)));
  }

  /** Self-billed (types 11-14): this company is the buyer and issues it for the supplier. */
  isSelfBilled(): boolean {
    const inv = this.invoice();
    return !!inv && (inv.is_self_billed || ['11', '12', '13', '14'].includes(inv.type_code));
  }

  /** Show Payment details only when something was entered. */
  hasPayment(): boolean {
    const p = this.invoice()?.payment;
    if (!p) return false;
    return [p.payment_mode_code, p.payee_account_no, p.billing_reference_no, p.prepayment_ref_id]
      .some((v) => v !== null && v !== undefined && String(v).trim() !== '') || Number(p.prepayment_amount) > 0;
  }

  /** Show Shipping details only when something was entered (shippingAddress() is '—' when empty). */
  hasShipping(): boolean {
    const s = this.invoice()?.shipping;
    if (!s) return false;
    const filled = (v: unknown) => v !== null && v !== undefined && String(v).trim() !== '';
    return [s.recipient_name, s.recipient_tin, s.recipient_brn, s.shipment_id, s.add_line1, s.city].some(filled)
      || Number(s.freight_charge_amount) > 0;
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
    this.closeDownloadMenu();
  }



  /** LHDN UUID, present only once the document has been lodged. */
  get inv_lhdn_uuid(): string | null {
    return (this.invoice() as any)?.lhdn_uuid ?? null;
  }

  // ── LHDN submission ───────────────────────────────────────────
  sendingToLhdn = signal(false);
  modalOpen = signal(false);
  modalConfig = signal<ModalConfig>({ title: '' });
  private onConfirmAction: (() => void) | null = null;

  private askConfirm(config: ModalConfig, action: () => void) {
    this.onConfirmAction = action;
    this.modalConfig.set(config);
    this.modalOpen.set(true);
  }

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

  private errorText(err: any, fallback: string): string {
    return err?.error?.message || err?.message || fallback;
  }

  /** Flattens LHDN's nested rejection detail into displayable lines. */
  private errorDetails(err: any): string[] {
    const d = err?.error?.data;
    if (Array.isArray(d?.errors)) {
      return d.errors.map((e: any) => e.message || String(e));
    }
    if (Array.isArray(d?.reasons) && d.reasons.length) return d.reasons.map(String);
    const inner = d?.lhdnError?.details || d?.lhdnError?.innerError;
    if (Array.isArray(inner)) {
      return inner.map((e: any) =>
        `${e.propertyPath ? e.propertyPath + ': ' : ''}${e.message || e.code || ''}`,
      );
    }
    return [];
  }

  /** Approved documents that have not yet been sent to LHDN. */
  canSendToLhdn(): boolean {
    return this.canApprovePerm() && canSubmitToLhdn(this.invoice()?.status);
  }

  /**
   * Submits to LHDN MyInvois. The request polls for the asynchronous
   * validation verdict, so it can take up to about 30 seconds (SUBMIT_WAIT on the server) — the modal stays open
   * with a spinner rather than leaving the page looking frozen.
   */
  sendToLhdn() {
    const d = this.invoice();
    if (!d || this.sendingToLhdn()) return;

    this.askConfirm(
      {
        icon: 'cloud_upload',
        variant: 'info',
        title: 'Submit to LHDN',
        message:
          `Submit ${d.invoice_number} to LHDN MyInvois?\n\n` +
          'Once validated it cannot be edited — changes would need a credit, ' +
          'debit or refund note.',
        confirmLabel: 'Submit to LHDN',
      },
      () => {
        this.sendingToLhdn.set(true);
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

        this.invoiceSvc.submitToLhdn(d.id).subscribe({
          next: (r) => {
            this.sendingToLhdn.set(false);
            this.reload();
            this.showMessage(
              r.pending
                ? {
                    icon: 'schedule',
                    variant: 'warning',
                    title: 'Accepted, still validating',
                    message:
                      'LHDN accepted the document but has not finished validating it. ' +
                      'Check back shortly for the final status.',
                    details: [`UUID: ${r.uuid ?? '\u2014'}`],
                  }
                : {
                    icon: 'verified',
                    variant: 'success',
                    title: 'Validated by LHDN',
                    message: `${d.invoice_number} was accepted and validated.`,
                    details: [
                      `UUID: ${r.uuid ?? '\u2014'}`,
                      ...(r.longId ? [`Long ID: ${r.longId}`] : []),
                      ...(r.signed ? ['Digitally signed (document version 1.1)'] : []),
                    ],
                  },
            );
          },
          error: (err) => {
            this.sendingToLhdn.set(false);
            // LHDN's verdict changed the document (now "rejected", with the
            // reasons stored on it), so show its new state behind the message.
            const byLhdn = Array.isArray(err?.error?.data?.reasons);
            if (byLhdn) this.reload();
            this.showMessage({
              icon: 'gpp_bad',
              variant: 'danger',
              title: byLhdn ? 'LHDN rejected this document' : 'Not submitted',
              message: byLhdn
                ? 'The reasons are kept on this page. Reopen the document for editing, correct them and submit again.'
                : this.errorText(err, 'The submission was not accepted.'),
              details: this.errorDetails(err),
            });
          },
        });
      },
    );
  }

  /** Fetches LHDN's full validation detail for an already-submitted document. */
  /** Already with LHDN: submitted, validated or cancelled there. */
  atLhdn = computed(() => ['submitted', 'validated', 'cancelled'].includes(this.invoice()?.status ?? ''));

  viewLhdnDetails() {
    const d = this.invoice();
    if (!d) return;
    this.invoiceSvc.getLhdnDetails(d.id).subscribe({
      next: (info) => {
        // LHDN had already decided but this page still said "submitted": now recorded.
        if (info?.recorded) this.reload();
        const steps = info?.validationResults?.validationSteps ?? [];
        this.showMessage({
          icon: 'fact_check',
          variant: info?.status === 'Valid' ? 'success' : 'warning',
          title: `LHDN status: ${info?.status ?? 'unknown'}`,
          message: `Document ${d.invoice_number}`,
          details: [
            `UUID: ${info?.uuid ?? '\u2014'}`,
            ...(info?.longId ? [`Long ID: ${info.longId}`] : []),
            ...(info?.dateTimeValidated ? [`Validated: ${new Date(info.dateTimeValidated).toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', dateStyle: 'medium', timeStyle: 'short' })} (Malaysia time)`] : []),
            ...steps.map((v: any) => `${v.name ?? 'Step'}: ${v.status ?? ''}`),
          ],
        });
      },
      error: (err) =>
        this.showMessage({
          icon: 'error_outline',
          variant: 'danger',
          title: 'Could not load LHDN details',
          message: this.errorText(err, 'LHDN did not return the document details.'),
          details: this.errorDetails(err),
        }),
    });
  }

  // ── LHDN pre-submission validation ────────────────────────────────
  // MyInvois validates asynchronously, so a bad document is only rejected
  // seconds AFTER it has consumed a submission slot and been logged against the
  // taxpayer. Running the same checks locally first keeps that from happening.

  checking = signal(false);
  validation = signal<ValidationResult | null>(null);
  showValidation = signal(false);

  /** Groups issues by their human-facing section so the panel reads sensibly. */
  validationGroups = computed(() => {
    const v = this.validation();
    if (!v) return [];
    const all = [...v.errors, ...v.warnings];
    const map = new Map<string, typeof all>();
    for (const issue of all) {
      const key = issue.path || 'Document';
      map.set(key, [...(map.get(key) ?? []), issue]);
    }
    return [...map.entries()].map(([path, issues]) => ({ path, issues }));
  });

  errorCount = computed(() => this.validation()?.errors.length ?? 0);
  warningCount = computed(() => this.validation()?.warnings.length ?? 0);

  private readonly precheckSvc = inject(PrecheckService);
  /** The pre-submission check: LHDN's rules, the company's history and the AI classifier. */
  precheck = signal<PrecheckResult | null>(null);
  precheckError = signal('');

  runValidation() {
    const inv = this.invoice();
    if (!inv || this.checking()) return;

    this.checking.set(true);
    this.showValidation.set(true);
    this.precheckError.set('');
    this.precheckSvc.check(inv.id).subscribe({
      next: (r) => {
        this.precheck.set(r);
        this.checking.set(false);
      },
      error: (e) => {
        this.precheckError.set(e?.error?.message || 'Could not run the check. Try again.');
        this.checking.set(false);
      },
    });
  }

  dismissValidation() {
    this.showValidation.set(false);
  }

  // ── UBL 2.1 export (LHDN JSON / XML) ──────────────────────────────────────
  downloadMenuOpen = signal(false);
  downloadingFormat = signal<UblFormat | null>(null);
  downloadError = signal('');

  toggleDownloadMenu() {
    this.downloadMenuOpen.update((v) => !v);
  }

  closeDownloadMenu() {
    this.downloadMenuOpen.set(false);
  }

  /** Closes the export menu when the user clicks anywhere outside it. */
  @HostListener('document:click', ['$event'])
  onDocumentClick(event: Event) {
    const target = event.target as HTMLElement;
    if (!target.closest('.dl-wrap')) this.closeDownloadMenu();
  }

  /**
   * Downloads the UBL document in the given format. The file is built
   * server-side by the same builder that feeds LHDN submission, so what the
   * user saves is what MyInvois receives.
   */
  downloadUbl(format: UblFormat) {
    const inv = this.invoice();
    if (!inv || this.downloadingFormat()) return;

    this.downloadError.set('');
    this.downloadingFormat.set(format);

    this.invoiceSvc.downloadUbl(inv.id, format).subscribe({
      next: ({ blob, fileName }: { blob: Blob; fileName: string }) => {
        saveBlob(blob, fileName);
        this.downloadingFormat.set(null);
        this.closeDownloadMenu();
      },
      error: () => {
        this.downloadError.set(`Could not generate the ${format.toUpperCase()} file.`);
        this.downloadingFormat.set(null);
      },
    });
  }
}