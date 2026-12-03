import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterModule } from '@angular/router';
import {
  BatchType, ConsolidationBatch, ConsolidationRules, ConsolidationService,
} from '../core/services/consolidation.service';
import { PermissionsService } from '../core/services/permissions.service';
import { TourService } from '../core/tour/tour.service';
import { PHASE_LABELS, deadlineBadge, monthLabel } from '../core/einvoice/consolidation-grid';

/**
 * Monthly consolidated e-Invoices: one batch per month, type and branch.
 * LHDN allows one consolidated e-Invoice per month for receipts the buyer did
 * not ask an e-Invoice for, submitted within 7 days after the month ends
 * (Specific Guideline v4.9 §3.6).
 */
@Component({
  selector: 'app-consolidated-list',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule],
  templateUrl: './consolidated-list.component.html',
  styleUrls: ['./consolidated.css'],
})
export class ConsolidatedListComponent implements OnInit {
  private svc = inject(ConsolidationService);
  private router = inject(Router);
  readonly perms = inject(PermissionsService);
  private readonly tour = inject(TourService);   // first-visit tips

  rules = signal<ConsolidationRules | null>(null);
  batches = signal<ConsolidationBatch[]>([]);
  loading = signal(true);
  error = signal('');

  // New batch form
  showNew = signal(false);
  creating = signal(false);
  createError = signal('');
  newMonth = '';
  newType: BatchType = 'public_sales';
  newReason = '';
  newBranch = '';

  readonly monthLabel = monthLabel;
  readonly phaseLabel = (p?: string) => PHASE_LABELS[p || 'open'] || p;
  readonly deadline = deadlineBadge;

  reasons = computed(() => Object.entries(this.rules()?.selfBilledReasons ?? {}).map(([code, label]) => ({ code, label })));
  maxMonth = computed(() => (this.rules()?.today ?? new Date().toISOString()).slice(0, 7));

  /** Which "i" explanation is open in the New batch form, if any. */
  info = signal<'type' | 'case' | null>(null);
  toggleInfo(which: 'type' | 'case') { this.info.set(this.info() === which ? null : which); }

  ngOnInit() {
    this.svc.rules().subscribe({
      next: (r) => {
        this.rules.set(r);
        this.newMonth = this.defaultMonth(r.today);
        if (r.excludedActivity) this.newType = 'individual_payments';
      },
      error: () => {},
    });
    this.load();
  }

  load() {
    this.loading.set(true);
    this.svc.list().subscribe({
      next: (rows) => { this.batches.set(rows); this.loading.set(false); this.tour.offer('consolidated'); },
      error: (e) => { this.loading.set(false); this.error.set(e.error?.message || 'Could not load consolidated batches.'); },
    });
  }

  /** Up to the 7th the previous month is still due, so it is the default. */
  private defaultMonth(today: string): string {
    const [y, m, d] = today.split('-').map(Number);
    if (d > 7) return today.slice(0, 7);
    const prev = new Date(Date.UTC(y, m - 2, 1));
    return prev.toISOString().slice(0, 7);
  }

  openNew() {
    this.createError.set('');
    this.showNew.set(true);
  }

  create() {
    if (!this.newMonth) { this.createError.set('Choose a month.'); return; }
    if (this.newType === 'individual_payments' && !this.newReason) {
      this.createError.set('Choose which LHDN case these payments fall under.');
      return;
    }
    this.creating.set(true);
    this.createError.set('');
    this.svc.create({
      month: this.newMonth,
      type: this.newType,
      sbReason: this.newType === 'individual_payments' ? this.newReason : undefined,
      branch: this.newBranch.trim() || undefined,
    }).subscribe({
      next: (v) => { this.creating.set(false); this.router.navigate(['/consolidated', v.batch.id]); },
      error: (e) => { this.creating.set(false); this.createError.set(e.error?.message || 'Could not create the batch.'); },
    });
  }

  open(b: ConsolidationBatch) { this.router.navigate(['/consolidated', b.id]); }

  typeLabel(t: BatchType) { return this.rules()?.types[t]?.label ?? (t === 'public_sales' ? 'Sales to the public' : 'Payments to individuals'); }
}
