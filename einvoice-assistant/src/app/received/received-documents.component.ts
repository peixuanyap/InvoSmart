import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ReceivedDocument, ReceivedDocumentsService } from '../core/services/received-documents.service';
import { PermissionsService } from '../core/services/permissions.service';
import { TourService } from '../core/tour/tour.service';

/**
 * e-Invoices suppliers issued to this company. The buyer can reject one within
 * 72 hours of validation; the supplier then decides whether to cancel it
 * (e-Invoice Guideline v4.8 §2.3.6). After 72 hours only the supplier can fix
 * it, with a credit, debit or refund note.
 */
@Component({
  selector: 'app-received-documents',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './received-documents.component.html',
  styleUrls: ['../consolidated/consolidated.css'],
})
export class ReceivedDocumentsComponent implements OnInit {
  private svc = inject(ReceivedDocumentsService);
  readonly perms = inject(PermissionsService);
  private readonly tour = inject(TourService);   // first-visit tips

  docs = signal<ReceivedDocument[]>([]);
  configured = signal(true);
  loading = signal(true);
  message = signal<{ tone: 'ok' | 'error' | 'info'; text: string } | null>(null);

  rejecting = signal<ReceivedDocument | null>(null);
  reason = '';
  saving = signal(false);

  ngOnInit() { this.load(true); }

  load(refresh = false) {
    this.loading.set(true);
    this.svc.list(refresh).subscribe({
      next: (res) => {
        this.loading.set(false);
        this.docs.set(res.data.documents);
        this.configured.set(res.data.lhdnConfigured);
        this.tour.offer('received');
      },
      error: (e) => { this.loading.set(false); this.message.set({ tone: 'error', text: e.error?.message || 'Could not load received documents.' }); },
    });
  }

  hoursLeft(d: ReceivedDocument): number {
    if (!d.reject_closes_at) return 0;
    return Math.max(0, Math.round((new Date(d.reject_closes_at).getTime() - Date.now()) / 36e5));
  }

  openReject(d: ReceivedDocument) { this.rejecting.set(d); this.reason = ''; }

  confirmReject() {
    const d = this.rejecting();
    if (!d) return;
    if (!this.reason.trim()) { this.message.set({ tone: 'error', text: 'Say why you are rejecting it. The supplier sees this.' }); return; }
    this.saving.set(true);
    this.svc.reject(d.uuid, this.reason.trim()).subscribe({
      next: (res) => {
        this.saving.set(false);
        this.rejecting.set(null);
        this.docs.update((list) => list.map((x) => (x.uuid === d.uuid ? res.data : x)));
        this.message.set({ tone: 'ok', text: res.message });
      },
      error: (e) => { this.saving.set(false); this.message.set({ tone: 'error', text: e.error?.message || 'Could not reject the document.' }); },
    });
  }
}
