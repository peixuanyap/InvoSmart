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
    <div class="ui-backdrop" (click)="dismiss()">
      <div class="ui-dialog" role="dialog" aria-modal="true" aria-labelledby="adm-title" (click)="$event.stopPropagation()">
        <h2 class="ui-dialog-title" id="adm-title">{{ action() === 'approve' ? 'Approve' : 'Reject' }} {{ docType() }} {{ docId() }}?</h2>
        <p class="ui-dialog-text">
          {{ clientName() || 'No client' }}, <strong>{{ amount() }}</strong>.
          @if (action() === 'approve') {
            {{ note() || 'It is marked as approved and queued for submission to LHDN.' }}
          } @else {
            The reason is sent to the author, who can edit the {{ docType() }} and send it again.
          }
        </p>

        @if (action() === 'reject') {
          <div class="ui-field">
            <label class="ui-label" for="adm-reason">Reason <span class="req">*</span></label>
            <textarea id="adm-reason" rows="3" maxlength="500" class="ui-input"
                      [placeholder]="'Why is this ' + docType() + ' being rejected?'"
                      [value]="reason()" (input)="reason.set($any($event.target).value)"></textarea>
          </div>
        }

        <div class="ui-dialog-actions">
          @if (action() === 'approve') {
            <button type="button" class="ui-btn ui-btn-secondary" (click)="dismiss()">Cancel</button>
            <button type="button" class="ui-btn ui-btn-primary btn-confirm-approve" [disabled]="busy()" (click)="confirm()">
              @if (busy()) { <span class="ui-spinner"></span> }
              Approve
            </button>
          } @else {
            <button type="button" class="ui-btn ui-btn-secondary" (click)="dismiss()">Keep it</button>
            <button type="button" class="ui-btn ui-btn-accent btn-confirm-reject" [disabled]="busy() || !reason().trim()" (click)="confirm()">
              @if (busy()) { <span class="ui-spinner"></span> }
              Reject with this reason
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
