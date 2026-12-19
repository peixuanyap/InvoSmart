import { leadInOnly } from '../einvoice/issue-message';
// frontend/src/app/core/components/confirm-modal.component.ts
// ─────────────────────────────────────────────────────────────────────────────
// The confirm / alert dialog used across the app, styled to match the existing
// logout modal in app.html.
//
// This replaces the browser's confirm() and alert(), which cannot be styled,
// block the whole tab, and look nothing like the rest of the product. It also
// gives errors somewhere sensible to live: an LHDN rejection can carry several
// lines of detail, which a native alert renders badly.
//
// Usage:
//   <app-confirm-modal
//     [open]="showModal()"
//     [config]="modalConfig()"
//     (confirmed)="doTheThing()"
//     (dismissed)="showModal.set(false)" />
// ─────────────────────────────────────────────────────────────────────────────

import { Component, EventEmitter, Input, Output } from '@angular/core';
import { CommonModule } from '@angular/common';

export type ModalVariant = 'danger' | 'warning' | 'success' | 'info';

export interface ModalConfig {
  /** No longer shown: dialogs carry no icons. Kept so existing callers compile. */
  icon?: string;
  variant?: ModalVariant;
  title: string;
  /** Main body text. Newlines are preserved. */
  message?: string;
  /** Optional detail lines — used for validation errors and LHDN responses. */
  details?: string[];
  confirmLabel?: string;
  cancelLabel?: string;
  /** Hides the cancel button, turning the dialog into an acknowledgement. */
  acknowledgeOnly?: boolean;
  /** Shows a spinner on the confirm button. */
  busy?: boolean;
}

@Component({
  selector: 'app-confirm-modal',
  standalone: true,
  imports: [CommonModule],
  template: `
    @if (open) {
      <div class="ui-backdrop" (click)="onCancel()">
        <div class="ui-dialog" role="dialog" aria-modal="true" aria-labelledby="cm-title" (click)="$event.stopPropagation()">
          <h2 class="ui-dialog-title" id="cm-title">{{ config.title }}</h2>

          @if (config.message) {
            <p class="ui-dialog-text">{{ leadIn(config) }}</p>
          }

          @if (config.details?.length) {
            <ul class="ui-dialog-list">
              @for (d of config.details; track d) { <li>{{ d }}</li> }
            </ul>
          }

          <div class="ui-dialog-actions">
            @if (!config.acknowledgeOnly) {
              <button type="button" class="ui-btn ui-btn-secondary btn-cancel-modal" (click)="onCancel()">
                {{ config.cancelLabel || 'Cancel' }}
              </button>
            }
            <button type="button" class="ui-btn btn-confirm-modal" [class]="confirmClass()"
                    [disabled]="config.busy" (click)="onConfirm()">
              @if (config.busy) { <span class="ui-spinner"></span> }
              {{ config.confirmLabel || (config.acknowledgeOnly ? 'OK' : 'Confirm') }}
            </button>
          </div>
        </div>
      </div>
    }
  `,
  styleUrl: './confirm-modal.component.css',
})

export class ConfirmModalComponent {
  /** The message, without the issues it lists again below it. */
  leadIn(c: { message?: string; details?: string[] }) { return leadInOnly(c.message, c.details?.length ?? 0); }

  @Input() open = false;
  @Input() config: ModalConfig = { title: '' };

  @Output() confirmed = new EventEmitter<void>();
  @Output() dismissed = new EventEmitter<void>();

  /** Crimson only for an action that moves a document forward (approving); graphite otherwise. */
  confirmClass(): string {
    const forward = this.config.variant === 'success' && !this.config.acknowledgeOnly;
    return 'ui-btn btn-confirm-modal ' + (forward ? 'ui-btn-accent' : 'ui-btn-primary');
  }

  defaultIcon(): string {
    return (
      {
        danger: 'error_outline',
        warning: 'warning_amber',
        success: 'check_circle',
        info: 'info',
      } as Record<string, string>
    )[this.config.variant || 'info'];
  }

  onConfirm() {
    if (this.config.busy) return;
    this.confirmed.emit();
  }

  onCancel() {
    if (this.config.busy) return;
    this.dismissed.emit();
  }
}