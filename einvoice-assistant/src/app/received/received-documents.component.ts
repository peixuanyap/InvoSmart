import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { ReceivedDocument, ReceivedDocumentsService, receivedRejectionPending } from '../core/services/received-documents.service';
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
  imports: [CommonModule, FormsModule, RouterLink],
  templateUrl: './received-documents.component.html',
  styleUrls: ['../consolidated/consolidated.css'],
  styles: [`
    .row-link { cursor: pointer; }
    .row-link:hover td { background: var(--gray-50, #f9fafb); }
    .doc-link { color: var(--purple, #7c3aed); font-weight: 600; text-decoration: none; }
    .doc-link:hover { text-decoration: underline; }
  `],
})
export class ReceivedDocumentsComponent implements OnInit {
  /** "Rejection requested" only within the 72 hours LHDN allows for it. */
  readonly rejectionPending = receivedRejectionPending;
  private svc = inject(ReceivedDocumentsService);
  readonly perms = inject(PermissionsService);
  private readonly tour = inject(TourService);   // first-visit tips
  private readonly router = inject(Router);

  docs = signal<ReceivedDocument[]>([]);
  configured = signal(true);
  loading = signal(true);
  message = signal<{ tone: 'ok' | 'error' | 'info'; text: string } | null>(null);

  rejecting = signal<ReceivedDocument | null>(null);
  reason = '';
  saving = signal(false);

  // Opening the page checks MyInvois quietly; the Refresh button says what happened.
  ngOnInit() { this.load(true, false); }

  load(refresh = false, announce = refresh) {
    this.loading.set(true);
    this.svc.list(refresh).subscribe({
      next: (res) => {
        this.loading.set(false);
        this.docs.set(res.data.documents);
        this.configured.set(res.data.lhdnConfigured);
        // Say what the refresh did: checked LHDN, or LHDN was asked too recently.
        if (announce && res.data.lhdnConfigured && (res.data.refreshed || res.data.waitMinutes)) {
          this.message.set({ tone: res.data.refreshed ? 'ok' : 'info', text: res.message });
        }
        this.tour.offer('received');
      },
      error: (e) => { this.loading.set(false); this.message.set({ tone: 'error', text: e.error?.message || 'Could not load received documents.' }); },
    });
  }

  hoursLeft(d: ReceivedDocument): number {
    if (!d.reject_closes_at) return 0;
    return Math.max(0, Math.round((new Date(d.reject_closes_at).getTime() - Date.now()) / 36e5));
  }

  open(d: ReceivedDocument) { this.router.navigate(['/received', d.uuid]); }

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
