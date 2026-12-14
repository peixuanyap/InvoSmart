import { Component, effect, inject, input, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { LhdnExplanation, PrecheckFix, PrecheckService } from './precheck.service';

/**
 * "What went wrong / How to fix it" under an LHDN rejection. LHDN's own lines
 * stay on the page as the official reason; this explains them, from LHDN's
 * error guide where the code is known and from the AI otherwise.
 */
@Component({
  selector: 'app-lhdn-help',
  standalone: true,
  imports: [CommonModule],
  template: `
    @if (loading()) {
      <p class="lh-loading">Working out what LHDN means…</p>
    }
    @for (e of items(); track $index; let ei = $index) {
      <div class="lh">
        <p class="lh-title">What went wrong: {{ e.title }}</p>
        <p class="lh-what">{{ e.what }}</p>
        @if (e.fix.length) {
          <p class="lh-label">How to fix it</p>
          <ol class="lh-fix">
            @for (s of e.fix; track $index) { <li>{{ s }}</li> }
          </ol>
        }
        @if (e.actions.length) {
          <div class="lh-actions">
            @for (a of e.actions; track $index) {
              <button type="button" class="lh-btn"
                      [disabled]="tin()[ei]?.busy" (click)="act(a, ei)">{{ a.label }}</button>
            }
          </div>
        }
        <p class="lh-from">{{ sourceLabel(e) }}</p>
        @if (tin()[ei]; as t) {
          <p class="lh-tin" [class.is-ok]="t.ok === true" [class.is-bad]="t.ok === false" role="status">
            {{ t.busy ? 'Asking LHDN…' : t.text }}
          </p>
        }
      </div>
    }
  `,
  styles: [`
    :host { display: block; }
    .lh-loading { margin: 10px 0 0; font-size: 0.8rem; color: #6b7280; }
    .lh { margin-top: 12px; padding: 12px 14px; border-radius: 8px; background: #ffffff; border: 1px solid #fecaca; color: #374151; }
    .lh-title { margin: 0; font-size: 0.84rem; color: #111827; font-weight: 600; }
    .lh-what { margin: 4px 0 0; font-size: 0.82rem; line-height: 1.55; }
    .lh-label { margin: 10px 0 2px; font-size: 0.78rem; font-weight: 600; color: #111827; }
    .lh-fix { margin: 0; padding-left: 18px; font-size: 0.8rem; line-height: 1.55; }
    .lh-from { margin: 8px 0 0; font-size: 0.74rem; color: #9ca3af; }
    .lh-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
    .lh-btn {
      height: 30px; padding: 0 12px; border-radius: 6px; border: 1px solid #d1d5db; background: #ffffff; color: #1f2937;
      font: inherit; font-size: 0.78rem; font-weight: 600; cursor: pointer;
    }
    .lh-btn:hover:not(:disabled) { border-color: #6b7280; }
    .lh-btn:disabled { opacity: 0.55; cursor: default; }
    .lh-btn:focus-visible { outline: 2px solid #7c3aed; outline-offset: 2px; }
    .lh-tin { margin: 8px 0 0; font-size: 0.78rem; }
    .lh-tin.is-ok { color: #15803d; }
    .lh-tin.is-bad { color: #b91c1c; }
  `],
})
export class LhdnHelpComponent {
  private readonly svc = inject(PrecheckService);
  private readonly router = inject(Router);

  readonly invoiceId = input<number | null>(null);
  readonly items = signal<LhdnExplanation[]>([]);
  readonly loading = signal(false);
  readonly tin = signal<Record<number, { busy: boolean; ok?: boolean | null; text?: string }>>({});

  constructor() {
    effect(() => {
      const id = this.invoiceId();
      this.items.set([]);
      if (!id) return;
      this.loading.set(true);
      this.svc.lhdnHelp(id).subscribe({
        next: (r) => { this.items.set(r); this.loading.set(false); },
        error: () => this.loading.set(false),           // LHDN's own lines are still shown
      });
    });
  }

  sourceLabel(e: LhdnExplanation) {
    if (e.source === 'lhdn-guide') return `Explained from LHDN's error guide${e.code ? ` (${e.code})` : ''}.`;
    if (e.source === 'ai') return 'Explained by the AI; check it against LHDN\'s message below.';
    return 'What LHDN checks at this step.';
  }

  act(a: PrecheckFix, i: number) {
    if (a.type === 'client') this.router.navigate(['/clients', a.clientId, 'edit']);
    else if (a.type === 'open') this.router.navigateByUrl(a.route);
    else if (a.type === 'action' && a.action === 'verify_tin') {
      this.tin.update((s) => ({ ...s, [i]: { busy: true } }));
      this.svc.verifyTin(a.clientId).subscribe({
        next: (v) => this.tin.update((s) => ({ ...s, [i]: {
          busy: false, ok: v.tin_validated,
          text: v.tin_validated === true
            ? 'LHDN now accepts this TIN and ID number. Reopen the invoice and submit it again.'
            : v.tin_validated === false
              ? `LHDN still does not accept it: ${v.tin_validation_message || 'not found, or it does not match the ID number'}. Edit the client to correct it.`
              : 'LHDN could not be asked right now. Try again shortly.',
        } })),
        error: (e) => this.tin.update((s) => ({ ...s, [i]: { busy: false, ok: null, text: e?.error?.message || 'LHDN could not be asked right now.' } })),
      });
    }
  }
}
