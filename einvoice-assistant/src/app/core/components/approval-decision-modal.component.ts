// frontend/src/app/core/components/approval-decision-modal.component.ts
// ─────────────────────────────────────────────────────────────────────────────
// The "Approve invoice?" / "Reject invoice?" dialog. One component, so the
// Pending Approvals list and a document's own page ask the same way: the
// document number, the buyer, the amount, and for a rejection a reason that
// must be filled in before Reject can be pressed.
//
// Usage:
//   <app-approval-decision-modal
//     [action]="'reject'" docType="invoice" [docId]="inv.invoice_number"
//     [clientName]="inv.client_name" [amount]="'RM 3,024.00'" [busy]="busy()"
//     (confirmed)="doIt($event)" (dismissed)="close()" />
// `confirmed` carries the reason when rejecting, '' when approving.
// ─────────────────────────────────────────────────────────────────────────────

import { Component, input, output, signal, effect } from '@angular/core';

@Component({
  selector: 'app-approval-decision-modal',
  standalone: true,
  template: `
    <div class="modal-backdrop" (click)="dismiss()">
      <div class="confirm-modal" role="dialog" aria-modal="true" (click)="$event.stopPropagation()">
        @if (action() === 'approve') {
          <div class="confirm-icon confirm-icon-approve"><span class="material-icons">check_circle</span></div>
          <div class="confirm-title">Approve {{ docType() }}?</div>
        } @else {
          <div class="confirm-icon confirm-icon-reject"><span class="material-icons">cancel</span></div>
          <div class="confirm-title">Reject {{ docType() }}?</div>
        }
        <div class="confirm-sub"><strong>{{ docId() }}</strong>&nbsp;—&nbsp;{{ clientName() || '—' }}</div>
        <div class="confirm-amount">{{ amount() }}</div>

        @if (action() === 'approve') {
          <div class="confirm-note">{{ note() || 'This will mark the ' + docType() + ' as approved and queue it for LHDN submission.' }}</div>
        } @else {
          <div class="field-group">
            <label class="field-label" for="adm-reason">Reason for rejection <span class="req">*</span></label>
            <textarea id="adm-reason" rows="3" maxlength="500" class="reject-reason"
                      [placeholder]="'Explain why this ' + docType() + ' is being rejected…'"
                      [value]="reason()" (input)="reason.set($any($event.target).value)"></textarea>
          </div>
        }

        <div class="confirm-footer">
          <button type="button" class="btn-cancel-modal" (click)="dismiss()">Cancel</button>
          @if (action() === 'approve') {
            <button type="button" class="btn-confirm-approve" [disabled]="busy()" (click)="confirm()">
              @if (busy()) { <span class="btn-spinner"></span> }
              Approve
            </button>
          } @else {
            <button type="button" class="btn-confirm-reject" [disabled]="busy() || !reason().trim()" (click)="confirm()">
              @if (busy()) { <span class="btn-spinner"></span> }
              Reject
            </button>
          }
        </div>
      </div>
    </div>
  `,
  styleUrl: './approval-decision-modal.component.css',
})
export class ApprovalDecisionModalComponent {
  readonly action = input.required<'approve' | 'reject'>();
  /** "invoice", "credit note"… used in the title and the text. */
  readonly docType = input('invoice');
  readonly docId = input('');
  readonly clientName = input<string | null | undefined>('');
  /** Already formatted, e.g. "RM 3,024.00" or "USD 100.00 (≈ RM 470.00)". */
  readonly amount = input('');
  /** Replaces the line under the amount when approving. */
  readonly note = input<string | null>(null);
  readonly busy = input(false);

  readonly confirmed = output<string>();
  readonly dismissed = output<void>();

  readonly reason = signal('');

  constructor() {
    // A fresh dialog starts with an empty reason.
    effect(() => {
      this.action();
      this.docId();
      this.reason.set('');
    });
  }

  confirm() {
    if (this.busy()) return;
    if (this.action() === 'reject' && !this.reason().trim()) return;
    this.confirmed.emit(this.action() === 'reject' ? this.reason().trim() : '');
  }

  dismiss() {
    if (!this.busy()) this.dismissed.emit();
  }
}
