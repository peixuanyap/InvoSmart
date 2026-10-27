import { Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { AiHealth, AiService, RetrainStatus } from '../../core/services/ai.service';

/**
 * Admin view of the ai-service: whether it is up, what it has learned from
 * users' corrections, and a button to retrain the classification model on them.
 */
@Component({
  selector: 'app-ai-learning',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './ai-learning.component.html',
  styleUrls: ['./ai-learning.component.css'],
})
export class AiLearningComponent implements OnInit, OnDestroy {
  private ai = inject(AiService);

  health      = signal<AiHealth | null>(null);
  healthError = signal('');
  stats       = signal<Record<string, unknown> | null>(null);
  retrain     = signal<RetrainStatus | null>(null);
  message     = signal('');
  error       = signal('');
  exporting   = signal(false);

  private poll: ReturnType<typeof setInterval> | null = null;

  /** Readable labels for the learning store's counters. */
  readonly statLabels: Record<string, string> = {
    classification_entries: 'Remembered item codes',
    suppliers:              'Remembered suppliers',
    corrections:            'Corrections received',
    confirmations:          'Values confirmed',
  };

  ngOnInit() { this.refresh(); }
  ngOnDestroy() { this.stopPolling(); }

  refresh() {
    this.healthError.set('');
    this.ai.health().subscribe({
      next: (h) => this.health.set(h),
      error: (e: any) => { this.health.set(null); this.healthError.set(e.error?.message || 'The AI service is not reachable.'); },
    });
    this.ai.learningStats().subscribe({ next: (s) => this.stats.set(s), error: () => this.stats.set(null) });
    this.loadRetrainStatus();
  }

  statEntries(): { label: string; value: unknown }[] {
    const s = this.stats();
    if (!s) return [];
    return Object.entries(s)
      .filter(([k]) => k !== 'store')
      .map(([k, v]) => ({ label: this.statLabels[k] || k.replace(/_/g, ' '), value: v }));
  }

  startRetrain() {
    this.message.set('');
    this.error.set('');
    this.ai.retrain().subscribe({
      next: (r) => {
        this.message.set(r.status === 'already_running' ? 'A retrain is already running.' : 'Retraining started. This can take a few minutes.');
        this.loadRetrainStatus();
        this.startPolling();
      },
      error: (e: any) => this.error.set(e.error?.message || 'Could not start retraining.'),
    });
  }

  exportCsv() {
    this.exporting.set(true);
    this.ai.exportCorrections().subscribe({
      next: (blob) => {
        this.exporting.set(false);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'real_lines.csv';
        a.click();
        URL.revokeObjectURL(url);
      },
      error: () => { this.exporting.set(false); this.error.set('Could not export corrections.'); },
    });
  }

  finishedAt(ts: number | null): string {
    return ts ? new Date(ts * 1000).toLocaleString() : '';
  }

  private loadRetrainStatus() {
    this.ai.retrainStatus().subscribe({
      next: (s) => {
        this.retrain.set(s);
        if (s.running) this.startPolling();
        else if (this.poll) { this.stopPolling(); this.refresh(); }
      },
      error: () => {},
    });
  }

  private startPolling() {
    if (!this.poll) this.poll = setInterval(() => this.loadRetrainStatus(), 5000);
  }

  private stopPolling() {
    if (this.poll) { clearInterval(this.poll); this.poll = null; }
  }
}
