import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { PrecheckFinding, PrecheckFix, PrecheckResult, PrecheckService } from './precheck.service';

/**
 * The pre-submission check's findings, each with its suggested fix.
 *
 * Form fixes are handed to the page (`applyFix`), which owns the form. The
 * other kinds are handled here: opening a client or page (in a new tab while
 * a form is being edited, so nothing typed is lost) and asking LHDN about a
 * TIN. Dismissing a warning or tip is remembered for this document.
 */
@Component({
  selector: 'app-precheck-panel',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './precheck-panel.component.html',
  styleUrl: './precheck-panel.component.css',
})
export class PrecheckPanelComponent {
  private readonly svc = inject(PrecheckService);
  private readonly router = inject(Router);

  readonly result = input<PrecheckResult | null>(null);
  readonly loading = input(false);
  readonly error = input('');
  /** The form is open here, so form fixes can be applied. */
  readonly editable = input(true);

  /** When set, nothing here blocks sending: a button to go ahead anyway. */
  readonly proceedLabel = input<string | null>(null);
  /** The page's own names for its sections (a note's form has different ones). */
  readonly sectionNames = input<Partial<Record<string, string>> | null>(null);

  readonly applyFix = output<PrecheckFinding>();
  readonly proceed = output<void>();
  readonly show = output<PrecheckFinding>();
  readonly recheck = output<void>();
  /** The page opens the client in its own side panel (no leaving the form). */
  readonly clientInPanel = input(false);
  readonly editClient = output<number>();

  /** Findings applied or dismissed on this page since the last check. */
  private readonly applied = signal<Set<string>>(new Set());
  private readonly dismissedNow = signal<Set<string>>(new Set());
  readonly showDismissed = signal(false);
  readonly tinState = signal<Record<string, { busy: boolean; text?: string; ok?: boolean | null }>>({});

  readonly visible = computed(() =>
    (this.result()?.findings ?? []).filter((f) => !f.dismissed && !this.dismissedNow().has(f.id)));
  readonly hidden = computed(() =>
    (this.result()?.findings ?? []).filter((f) => f.dismissed || this.dismissedNow().has(f.id)));
  readonly counts = computed(() => {
    const v = this.visible().filter((f) => !this.applied().has(f.id));
    return {
      errors: v.filter((f) => f.severity === 'error').length,
      warnings: v.filter((f) => f.severity === 'warning').length,
      tips: v.filter((f) => f.severity === 'tip').length,
    };
  });

  constructor() {
    // A new check starts with a clean slate: its findings already reflect
    // what was applied and dismissed before it.
    effect(() => {
      this.result();
      untracked(() => {
        this.applied.set(new Set());
        this.dismissedNow.set(new Set());
      });
    });
  }

  isApplied(f: PrecheckFinding) { return this.applied().has(f.id); }

  /** The severity, said plainly. */
  label(f: PrecheckFinding) {
    return f.severity === 'error' ? 'Must fix' : f.severity === 'warning' ? 'Check' : 'Suggestion';
  }

  /** Where the finding came from, in the user's words. */
  sourceLabel(f: PrecheckFinding) {
    if (f.id.startsWith('ml:classification')) return `AI classifier, ${f.confidence ?? ''}% sure`;
    if (f.id.startsWith('ml:unusual')) return 'your past invoices';
    if (f.source === 'data') return 'your records';
    return 'LHDN rules';
  }

  /** "1 must be fixed, 3 to check and 1 suggestion." */
  summary() {
    const c = this.counts();
    const parts = [
      c.errors ? `${c.errors} must be fixed` : '',
      c.warnings ? `${c.warnings} to check` : '',
      c.tips ? `${c.tips} suggestion${c.tips === 1 ? '' : 's'}` : '',
    ].filter(Boolean);
    if (!parts.length) return 'Nothing left to fix.';
    return (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0]) + '.';
  }

  sectionLabel(f: PrecheckFinding) {
    const own = this.sectionNames()?.[f.section];
    if (own) return own;
    return { billing: 'Billing & Shipping', general: 'General Info', items: 'Items', payment: 'Payment', company: 'Company profile' }[f.section];
  }

  canShow(f: PrecheckFinding) { return this.editable() && f.section !== 'company'; }

  /** "Sales Tax 10%, Sales Tax 5% or Exempt", for a page where the form is not open. */
  choiceList(f: PrecheckFinding) {
    const l = (f.choices ?? []).map((c) => c.label);
    return l.length > 1 ? `${l.slice(0, -1).join(', ')} or ${l[l.length - 1]}` : l.join('');
  }

  /** `chosen`: the button pressed, when the finding offers choices. */
  onFix(f: PrecheckFinding, chosen?: PrecheckFix) {
    const fix = chosen ?? (f.fix as PrecheckFix);
    if (!fix) return;
    if (fix.type === 'form') {
      if (!this.editable()) return;
      this.applyFix.emit({ ...f, fix });
      this.applied.update((s) => new Set(s).add(f.id));
      this.record(f, 'applied');
    } else if (fix.type === 'client') {
      if (this.clientInPanel()) this.editClient.emit(Number(fix.clientId));
      else this.openRoute(`/clients/${fix.clientId}/edit`);
      this.record(f, 'applied');
    } else if (fix.type === 'open') {
      this.openRoute(fix.route);
    } else if (fix.type === 'action' && fix.action === 'verify_tin') {
      this.verifyTin(f, fix.clientId);
    }
  }

  dismiss(f: PrecheckFinding) {
    this.dismissedNow.update((s) => new Set(s).add(f.id));
    this.record(f, 'dismissed');
  }

  private record(f: PrecheckFinding, action: 'applied' | 'dismissed') {
    const id = this.result()?.invoiceId;
    if (id) this.svc.feedback(id, f, action).subscribe({ error: () => {} });
  }

  /** While a form is open, other pages open in a new tab so nothing typed is lost. */
  private openRoute(route: string) {
    if (this.editable()) window.open(route, '_blank', 'noopener');
    else this.router.navigateByUrl(route);
  }

  private verifyTin(f: PrecheckFinding, clientId: number) {
    this.tinState.update((s) => ({ ...s, [f.id]: { busy: true } }));
    this.svc.verifyTin(clientId).subscribe({
      next: (v) => this.tinState.update((s) => ({
        ...s,
        [f.id]: {
          busy: false,
          ok: v.tin_validated,
          text: v.tin_validated === true
            ? 'LHDN confirms this TIN and ID number belong together. Check again to update the result.'
            : v.tin_validated === false
              ? `LHDN still does not accept it: ${v.tin_validation_message || 'not found, or it does not match the ID number'}.`
              : 'LHDN could not be asked right now. Try again shortly.',
        },
      })),
      error: (e) => this.tinState.update((s) => ({
        ...s, [f.id]: { busy: false, ok: null, text: e?.error?.message || 'LHDN could not be asked right now. Try again shortly.' },
      })),
    });
  }
}
