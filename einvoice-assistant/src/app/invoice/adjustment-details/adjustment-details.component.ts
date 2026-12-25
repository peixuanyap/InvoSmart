import { RejectionSource, shownStatus as shownStatusOf } from '../../core/einvoice/rejection-request';
import { LhdnStatusService } from '../../core/lhdn-status/lhdn-status.service';
import { canViewInBrowser, fileKind, fileSize, showFile } from '../../core/services/attachment-view';
import { PrecheckPanelComponent } from '../../core/precheck/precheck-panel.component';
import { LhdnHelpComponent } from '../../core/precheck/lhdn-help.component';
import { PrecheckResult, PrecheckService } from '../../core/precheck/precheck.service';
import { Component, DestroyRef, OnInit, signal, inject, computed, HostListener } from '@angular/core';
import { VerdictWatch } from '../../core/einvoice/verdict-watch';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import {
  InvoiceService,
  InvoiceDetail,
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
  imports: [CommonModule, FormsModule, RouterModule, LhdnCodePipe, ConfirmModalComponent, ApprovalDecisionModalComponent, PrecheckPanelComponent, LhdnHelpComponent],
  templateUrl: './adjustment-details.component.html',
  // Same look as the invoice details page; adjustment-only parts in its own file.
  styleUrls: ['../invoice-details/invoice-details.component.css', './adjustment-details.component.css'],
})
export class AdjustmentDetailsComponent implements OnInit {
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

  doc = signal<InvoiceDetail | null>(null);
  /** Activity list: created, sent for approval, approved, validated, cancelled, with times. */
  timeline = computed(() => documentTimeline(this.doc()));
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

  // Original invoice — fetched separately to show its details
  origInvoice = signal<Partial<InvoiceDetail> | null>(null);
  loadingOrig = signal(false);

  /** While LHDN is still validating, re-check every 30 s so the verdict shows without a reload. */
  private readonly verdictWatch = new VerdictWatch(() => this.recheckVerdict());
  private readonly stopWatch = inject(DestroyRef).onDestroy(() => this.verdictWatch.stop());

  private recheckVerdict() {
    const id = Number(this.route.snapshot.paramMap.get('id'));
    this.invoiceSvc.getInvoiceById(id).subscribe({
      next: (d) => {
        const changed = d.status !== this.doc()?.status;
        this.doc.set(d);
        if (changed) this.loadLhdnWindow();
        this.verdictWatch.update(d.status);
      },
      error: () => {},          // a missed check is retried on the next tick
    });
  }

  ngOnInit() {
    const id = Number(this.route.snapshot.paramMap.get('id'));
    this.invoiceSvc.getInvoiceById(id).subscribe({
      next: (d) => {
        this.doc.set(d);
        this.loading.set(false);
        this.loadLhdnWindow();
        this.verdictWatch.update(d.status);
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
    const go = () => this.router.navigate([this.meta().editBase, doc.id, 'edit']);
    // Editing a note that was sent for approval, or approved, undoes that:
    // said before, not after.
    if (['pending', 'approved'].includes(doc.status)) {
      const verb = doc.status === 'approved' ? 'approved' : 'submitted for approval';
      this.askConfirm(
        {
          icon: 'edit_note',
          variant: 'warning',
          title: 'Editing cancels the approval',
          message: `This note has already been ${verb}.\n\nEditing it will cancel that approval and send it back for approval again.`,
          confirmLabel: 'Edit anyway',
        },
        go,
      );
      return;
    }
    go();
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
        this.invoiceSvc.submitForApproval(this.d.id).subscribe({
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

  // ── Approve / Reject: the same dialog as Pending Approvals ──────────
  decision = signal<'approve' | 'reject' | null>(null);
  rejecting = signal(false);
  /** "invoice", "credit note"…, for the dialog's title. */
  decisionDocType(): string { return this.meta().label.toLowerCase(); }
  /** The amount as Pending Approvals shows it. */
  decisionAmount(): string {
    const doc: any = this.d;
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
      this.invoiceSvc.rejectInvoice(this.d.id, reason).subscribe({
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
        this.invoiceSvc.approveInvoice(this.d.id).subscribe({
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
        this.invoiceSvc.cancelInvoice(this.d.id).subscribe({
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

  private reload() {
    const id = Number(this.route.snapshot.paramMap.get('id'));
    this.loading.set(true);
    this.invoiceSvc.getInvoiceById(id).subscribe({
      next: (d) => {
        this.doc.set(d);
        this.loading.set(false);
        this.loadLhdnWindow();
        this.verdictWatch.update(d.status);
      },
      error: () => this.loading.set(false),
    });
  }

  // ── 72-hour MyInvois window (e-Invoice Guideline v4.8 §2.3.6) ─────
  // A validated credit, debit or refund note can be cancelled in MyInvois
  // within 72 hours of validation, the same as an invoice.
  lhdnWindow = signal<LhdnWindow | null>(null);
  showCancelLhdn = signal(false);
  cancelReason = '';
  cancellingLhdn = signal(false);

  loadLhdnWindow() {
    const d = this.doc();
    if (!d || !['validated', 'cancelled'].includes(d.status)) { this.lhdnWindow.set(null); this.offerTour(); return; }
    this.invoiceSvc.getLhdnWindow(d.id).subscribe({
      next: (w) => { this.lhdnWindow.set(w); this.offerTour(); },
      error: () => this.offerTour(),
    });
  }

  /** First time a document at this stage is opened: what each button does. */
  private readonly tour = inject(TourService);
  private offerTour() {
    const s = this.doc()?.status;
    if (s) this.tour.offer('document-details:' + s);
  }

  cancelInLhdn() {
    const reason = this.cancelReason.trim();
    if (!reason) return;
    this.cancellingLhdn.set(true);
    this.invoiceSvc.cancelInLhdn(this.d.id, reason).subscribe({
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

  // ── Permission guards ──────────────────────────────────────────
  private isAuthor(): boolean {
    return this.doc()?.created_by === this.currentUserId() || this.isAdmin();
  }
  /** As for invoices: editable until it is sent to LHDN (an approval is then undone). */
  canEdit(): boolean {
    return this.isAuthor() && ['draft', 'rejected', 'pending', 'approved'].includes(this.doc()?.status || '');
  }
  canSubmit(): boolean {
    return this.isAuthor() && this.doc()?.status === 'draft';
  }
  /** The author of a pending document, while someone else can approve it. */
  selfApprovalBlocked(): boolean {
    return this.canApprove() && !!(this.doc() as any)?.self_approval_blocked;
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

  fmt(d: string | null | undefined): string {
    if (!d) return '—';
    return new Date(d).toLocaleDateString('en-MY', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  }

  /** Subtotal row: the lines, before the invoice discount and charge. */
  readonly linesTotal = linesTotal;

  fmtAmt(n: string | number | null | undefined): string {
    if (n === null || n === undefined) return '—';
    return `RM ${Number(n).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  compAddress(): string {
    const d = this.doc();
    if (!d) return '—';
    return (
      [
        d.comp_add1,
        d.comp_add2,
        d.comp_add3,
        d.comp_city,
        this.lhdn.getState(d.comp_state || ''),
        d.comp_postcode,
        this.lhdn.getCountry(d.comp_country || ''),
      ]
        .filter(Boolean)
        .join(', ') || '—'
    );
  }

  /** "12 kg", "2": trailing zeros and the plain-count unit (C62) left out. */
  qty(quantity: string | number, unitCode: string | null): string {
    return formatQuantity(quantity, unitSuffix(unitCode, (c) => this.lhdn.getUom(c)));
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
    this.closeDownloadMenu();
  }



  /** LHDN UUID, present only once the document has been lodged. */
  get inv_lhdn_uuid(): string | null {
    return (this.doc() as any)?.lhdn_uuid ?? null;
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
    return this.canApprovePerm() && canSubmitToLhdn(this.doc()?.status);
  }

  /**
   * Submits to LHDN MyInvois. The request polls for the asynchronous
   * validation verdict, so it can take up to about 30 seconds (SUBMIT_WAIT on the server) — the modal stays open
   * with a spinner rather than leaving the page looking frozen.
   */
  sendToLhdn() {
    const d = this.doc();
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
            this.showMessage({
              icon: 'gpp_bad',
              variant: 'danger',
              title: 'LHDN rejected this document',
              message: this.errorText(err, 'The submission was not accepted.'),
              details: this.errorDetails(err),
            });
          },
        });
      },
    );
  }

  /** Fetches LHDN's full validation detail for an already-submitted document. */
  /** Already with LHDN: submitted, validated or cancelled there. */
  atLhdn = computed(() => ['submitted', 'validated', 'cancelled'].includes(this.doc()?.status ?? ''));

  viewLhdnDetails() {
    const d = this.doc();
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
    const d = this.doc();
    if (!d || this.checking()) return;

    this.checking.set(true);
    this.showValidation.set(true);
    this.precheckError.set('');
    this.precheckSvc.check(d.id).subscribe({
      next: (r) => { this.precheck.set(r); this.checking.set(false); },
      error: (e) => {
        this.precheckError.set(e?.error?.message || 'Could not run the check. Try again.');
        this.checking.set(false);
      },
    });
  }

  dismissValidation() {
    this.showValidation.set(false);
  }

  // ── UBL 2.1 export (LHDN JSON / XML) ────────────────────────────────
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
   * Downloads this adjustment document (CN/DN/RN) as UBL 2.1. The builder emits
   * the mandatory BillingReference back to the original invoice.
   */
  downloadUbl(format: UblFormat) {
    const d = this.d;
    if (!d || this.downloadingFormat()) return;

    this.downloadError.set('');
    this.downloadingFormat.set(format);

    this.invoiceSvc.downloadUbl(d.id, format).subscribe({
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