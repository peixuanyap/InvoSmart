import { Component, HostListener, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { ReceivedDocumentFull, ReceivedDocumentsService, receivedAsInvoice, receivedRejectionPending, receivedStatusSuffix } from '../core/services/received-documents.service';
import { InvoicePdfService } from '../core/services/invoice-pdf.service';
import { PermissionsService } from '../core/services/permissions.service';
import { LhdnCodePipe } from '../core/services/lhdn-code.pipe';
import { saveBlob } from '../core/services/invoice.service';
import { LhdnLookupService } from '../core/services/lhdn-lookup.service';
import { formatQuantity, unitSuffix } from '../core/einvoice/quantity';

/**
 * One e-Invoice a supplier issued to this company: the document as the
 * supplier submitted it to LHDN (fetched once from MyInvois, then kept), and
 * the buyer's one action on it: request rejection within 72 hours of validation.
 */
@Component({
  selector: 'app-received-document-details',
  standalone: true,
  imports: [CommonModule, FormsModule, LhdnCodePipe],
  templateUrl: './received-document-details.component.html',
  styleUrls: ['../invoice/invoice-details/invoice-details.component.css', './received-document-details.component.css'],
})
export class ReceivedDocumentDetailsComponent implements OnInit {
  /** "Rejection requested" only within the 72 hours LHDN allows for it. */
  readonly rejectionPending = receivedRejectionPending;
  private readonly route = inject(ActivatedRoute);
  private readonly svc = inject(ReceivedDocumentsService);
  readonly perms = inject(PermissionsService);
  private readonly lhdn = inject(LhdnLookupService);
  private readonly pdf = inject(InvoicePdfService);
  readonly menuOpen = signal(false);

  @HostListener('document:click', ['$event'])
  onDocClick(e: MouseEvent) {
    if (!(e.target as HTMLElement).closest('.dl-wrap')) this.menuOpen.set(false);
  }

  /** The PDF is drawn from the supplier's document, stamped if it no longer counts. */
  viewPdf() {
    const inv = this.doc() && receivedAsInvoice(this.doc()!);
    if (inv) this.pdf.generateAndOpen(inv);
  }

  downloadPdf() {
    this.menuOpen.set(false);
    const inv = this.doc() && receivedAsInvoice(this.doc()!);
    if (inv) this.pdf.downloadPdf(inv);
  }

  doc = signal<ReceivedDocumentFull | null>(null);
  loading = signal(true);
  error = signal('');
  notice = signal<{ tone: 'ok' | 'error'; text: string } | null>(null);

  showReject = signal(false);
  reason = '';
  rejecting = signal(false);
  downloading = signal(false);

  readonly d = computed(() => this.doc()?.details ?? null);
  readonly hoursLeft = computed(() => {
    const c = this.doc()?.reject_closes_at;
    return c ? Math.max(0, Math.round((new Date(c).getTime() - Date.now()) / 36e5)) : 0;
  });
  /** Self-billed (11-14): the buyer issued it, and this company is the supplier. */
  readonly selfBilled = computed(() => ['11', '12', '13', '14'].includes(this.d()?.typeCode || '')
    || /self-billed/i.test(this.doc()?.type_name || ''));
  readonly fromName = computed(() =>
    (this.selfBilled() ? this.d()?.buyer?.name : this.d()?.supplier?.name) || this.doc()?.supplier_name || 'the sender');
  readonly parties = computed(() => {
    const d = this.d();
    if (!d) return [];
    return this.selfBilled()
      ? [{ role: 'Buyer (issued it)', v: d.buyer }, { role: 'Supplier (your company)', v: d.supplier }]
      : [{ role: 'Supplier', v: d.supplier }, { role: 'Buyer (your company)', v: d.buyer }];
  });
  readonly title = computed(() => this.d()?.number || this.doc()?.internal_id || 'Received e-Invoice');

  ngOnInit() {
    const uuid = this.route.snapshot.paramMap.get('uuid') || '';
    this.svc.get(uuid).subscribe({
      next: (res) => { this.doc.set(res.data); this.loading.set(false); },
      error: (e) => {
        this.loading.set(false);
        this.error.set(e.status === 404 && !e.error?.message?.includes('LHDN')
          ? 'This document is not in your Received list. Open the Received page and press Refresh from MyInvois.'
          : e.error?.message || 'Could not load the document from MyInvois.');
      },
    });
  }

  goBack() { history.back(); }

  /** "12 kg", "2": the plain-count unit (C62) left out. */
  qty(quantity: number | null, unitCode: string | null): string {
    return formatQuantity(quantity, unitSuffix(unitCode, (c) => this.lhdn.getUom(c)));
  }

  money(n: number | null | undefined): string {
    if (n === null || n === undefined) return '—';
    const cur = this.d()?.currency || 'MYR';
    return `${cur === 'MYR' ? 'RM' : cur} ${Number(n).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  statusClass(s: string | undefined): string {
    if (this.doc() && receivedRejectionPending(this.doc()!) && s === 'Valid') return 'st-pending';
    return s === 'Valid' ? 'st-validated' : s === 'Cancelled' ? 'st-cancelled' : 'st-draft';
  }

  download(format: 'json' | 'xml') {
    const doc = this.doc();
    if (!doc) return;
    this.menuOpen.set(false);
    this.downloading.set(true);
    this.svc.download(doc.uuid, format).subscribe({
      next: (blob) => {
        this.downloading.set(false);
        saveBlob(blob, `${(doc.internal_id || doc.uuid).replace(/[^\w.-]+/g, '_')}${receivedStatusSuffix(doc)}.${format}`);
      },
      error: () => { this.downloading.set(false); this.notice.set({ tone: 'error', text: 'Could not download the document.' }); },
    });
  }

  confirmReject() {
    const doc = this.doc();
    if (!doc || !this.reason.trim()) return;
    this.rejecting.set(true);
    this.svc.reject(doc.uuid, this.reason.trim()).subscribe({
      next: (res) => {
        this.rejecting.set(false);
        this.showReject.set(false);
        this.doc.set({ ...doc, ...res.data });
        this.notice.set({ tone: 'ok', text: res.message });
      },
      error: (e) => {
        this.rejecting.set(false);
        this.notice.set({ tone: 'error', text: e.error?.message || 'Could not request the rejection.' });
      },
    });
  }
}
