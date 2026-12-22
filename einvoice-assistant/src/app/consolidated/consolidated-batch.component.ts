import { tinConfirmed } from '../core/einvoice/scenario';
import { LhdnStatusService } from '../core/lhdn-status/lhdn-status.service';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import {
  BatchPreview, BatchView, ConsolidationEntry, ConsolidationRules, ConsolidationService,
  EntryInput, Grouping, ScanResult,
} from '../core/services/consolidation.service';
import { PermissionsService } from '../core/services/permissions.service';
import { TourService } from '../core/tour/tour.service';
import { LhdnLookupService } from '../core/services/lhdn-lookup.service';
import { InvoicePdfService } from '../core/services/invoice-pdf.service';
import { saveBlob, InvoiceService } from '../core/services/invoice.service';
import {
  GridColumn, GridKey, PHASE_LABELS, applyCell, deadlineBadge, dayMonthLabel, gridColumns,
  monthLabel, parseTsv, rowsFromPaste,
} from '../core/einvoice/consolidation-grid';

interface CompanyProfile {
  name: string; tin: string | null; registration_type: string | null; registration_no: string | null; sst: string | null;
  add_line1: string | null; add_line2: string | null; city: string | null; postcode: string | null; state: string | null;
}

interface ScanItem {
  file: File;
  state: 'reading' | 'done' | 'rejected' | 'failed';
  message?: string;
  result?: ScanResult;
  row?: EntryInput;
  keep: boolean;
}

/** Entry columns as stored, keyed by the grid key. */
const ENTRY_KEY: Record<GridKey, keyof ConsolidationEntry> = {
  entryDate: 'entry_date', refFrom: 'ref_from', refTo: 'ref_to', description: 'description',
  amountExcl: 'amount_excl', taxType: 'tax_type', taxRate: 'tax_rate', taxAmount: 'tax_amount', branch: 'branch',
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * One month's consolidated batch (Specific Guideline v4.9 §3.6):
 * an Excel-like grid of receipts or receipt ranges, the checks LHDN applies,
 * and "Close month and submit".
 */
@Component({
  selector: 'app-consolidated-batch',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule],
  templateUrl: './consolidated-batch.component.html',
  styleUrls: ['./consolidated.css', './consolidated-batch.component.css'],
})
export class ConsolidatedBatchComponent implements OnInit {
  readonly lhdnStatus = inject(LhdnStatusService);
  private svc = inject(ConsolidationService);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private http = inject(HttpClient);
  readonly perms = inject(PermissionsService);
  readonly lhdn = inject(LhdnLookupService);
  private readonly pdf = inject(InvoicePdfService);
  private readonly invoiceSvc = inject(InvoiceService);

  // ── The issued consolidated e-Invoice: View PDF / Download, as on its page ──
  readonly issuedMenu = signal(false);
  readonly issuedBusy = signal<string | null>(null);
  /** Sent to LHDN: submitted, validated, or cancelled afterwards. */
  readonly issued = computed(() => ['submitted', 'validated', 'cancelled'].includes(String(this.phase()?.phase)));

  issuedPdf(mode: 'view' | 'download') {
    const id = this.batch()?.invoice_id;
    this.issuedMenu.set(false);
    if (!id || this.issuedBusy()) return;
    // The window opens now, while the click still counts, or browsers block it.
    const win = mode === 'view' ? window.open('', '_blank') : null;
    this.issuedBusy.set('pdf');
    this.invoiceSvc.getInvoiceById(id).subscribe({
      next: async (inv) => {
        try {
          if (mode === 'view') await this.pdf.generateAndOpen(inv, win);
          else await this.pdf.downloadPdf(inv);
        } catch { this.say('error', 'Could not make the PDF.'); }
        this.issuedBusy.set(null);
      },
      error: () => { win?.close(); this.issuedBusy.set(null); this.say('error', 'Could not load the e-Invoice.'); },
    });
  }

  issuedUbl(format: 'xml' | 'json') {
    const id = this.batch()?.invoice_id;
    this.issuedMenu.set(false);
    if (!id || this.issuedBusy()) return;
    this.issuedBusy.set(format);
    this.invoiceSvc.downloadUbl(id, format).subscribe({
      next: ({ blob, fileName }) => { saveBlob(blob, fileName); this.issuedBusy.set(null); },
      error: () => { this.issuedBusy.set(null); this.say('error', `Could not make the ${format.toUpperCase()} file.`); },
    });
  }
  private readonly tour = inject(TourService);   // first-visit tips

  id = 0;
  view = signal<BatchView | null>(null);
  rules = signal<ConsolidationRules | null>(null);
  loading = signal(true);
  busy = signal(false);
  notice = signal<{ tone: 'ok' | 'error' | 'info'; text: string } | null>(null);

  // Grid state
  selected = signal<Set<number>>(new Set());
  draft: EntryInput = {};
  filter = signal<'all' | 'issues'>('all');

  // Drawers
  drawer = signal<'none' | 'scan' | 'submit' | 'moveout'>('none');

  // Scan
  scans = signal<ScanItem[]>([]);

  // Move out
  moveEntry = signal<ConsolidationEntry | null>(null);
  moveClients = signal<{ id: number; name: string; category: string }[]>([]);
  moveClientId = '';
  moveError = signal('');

  // Submit
  grouping = signal<Grouping>('range');
  preview = signal<BatchPreview | null>(null);
  previewLoading = signal(false);
  submitError = signal('');
  submitErrors = signal<string[]>([]);
  dlOpen = signal(false);
  downloading = signal<'json' | 'xml' | 'pdf' | null>(null);

  readonly monthLabel = monthLabel;
  readonly dayMonthLabel = dayMonthLabel;

  batch = computed(() => this.view()?.batch ?? null);
  phase = computed(() => this.view()?.phase ?? null);
  canEdit = computed(() => !!this.phase()?.canEdit && this.perms.canUpload());
  isPayments = computed(() => this.batch()?.type === 'individual_payments');
  columns = computed<GridColumn[]>(() => gridColumns(this.batch()?.type ?? 'public_sales'));
  phaseLabel = computed(() => PHASE_LABELS[this.phase()?.phase ?? 'open']);
  deadline = computed(() => (this.phase() ? deadlineBadge(this.phase()!) : null));
  /** This company's profile, shown as a party in the submit drawer. */
  company = signal<CompanyProfile | null>(null);

  /** Supplier and buyer on the consolidated e-Invoice; self-billed swaps them. */
  submitParties = computed(() => {
    const c = this.company();
    const you = c
      ? {
          name: c.name,
          lines: [
            [c.tin && `TIN ${c.tin}`, c.registration_no && `${c.registration_type || 'BRN'} ${c.registration_no}`].filter(Boolean).join('  ·  '),
            c.sst ? `SST ${c.sst}` : '',
            [c.add_line1, c.add_line2, c.postcode && c.city ? `${c.postcode} ${c.city}` : c.city, c.state && this.lhdn.getState(c.state)].filter(Boolean).join(', '),
          ].filter(Boolean),
        }
      : { name: 'Your company', lines: ['From your company profile'] };
    const pub = this.isPayments()
      ? { name: 'General Public', lines: ['TIN EI00000000010', 'MSIC 00000; ID NA'] }
      : { name: 'General Public', lines: ['TIN EI00000000010', 'ID, SST, address and contact NA'] };
    return this.isPayments()
      ? [{ role: 'Supplier', ...pub }, { role: 'Buyer', ...you }]
      : [{ role: 'Supplier', ...you }, { role: 'Buyer', ...pub }];
  });

  /** One pill for where the batch stands and when it is due. */
  statusPill = computed<{ text: string; tone: string }>(() => {
    const p = this.phase();
    if (!p) return { text: '', tone: 'neutral' };
    const due = dayMonthLabel(p.deadline);
    switch (p.phase) {
      case 'open': return { text: `Open, submit from ${dayMonthLabel(this.submitOpensOn())}`, tone: 'open' };
      case 'ready':
        return p.overdue
          ? { text: `Overdue, was due ${due}`, tone: 'overdue' }
          : { text: `Ready to submit, due ${due} (${p.daysLeft} day${p.daysLeft === 1 ? '' : 's'} left)`, tone: 'ready' };
      case 'rejected': return { text: `Rejected, resubmit by ${due}`, tone: 'rejected' };
      default: return { text: this.phaseLabel(), tone: p.phase };
    }
  });
  reasonLabel = computed(() => {
    const code = this.batch()?.sb_reason;
    return code ? this.rules()?.selfBilledReasons[code] ?? code : null;
  });

  entries = computed(() => {
    const rows = this.view()?.entries ?? [];
    return this.filter() === 'issues' ? rows.filter((e) => e.status === 'error' || e.status === 'warning') : rows;
  });

  /** The 1st of next month, when submission opens. */
  submitOpensOn = computed(() => {
    const b = this.batch();
    if (!b) return '';
    const [y, m] = b.period_month.split('-').map(Number);
    return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
  });

  isEmpty = computed(() => !(this.view()?.entries.length));

  ngOnInit() {
    this.id = Number(this.route.snapshot.paramMap.get('id'));
    this.svc.rules().subscribe({ next: (r) => this.rules.set(r), error: () => {} });
    this.http.get<{ data: CompanyProfile }>('/api/company').subscribe({ next: (r) => this.company.set(r.data), error: () => {} });
    this.reload();
  }

  reload() {
    this.loading.set(true);
    this.svc.get(this.id).subscribe({
      next: (v) => { this.setView(v); this.loading.set(false); this.tour.offer('consolidated-batch'); },
      error: (e) => { this.loading.set(false); this.say('error', e.error?.message || 'Could not load this batch.'); },
    });
  }

  private setView(v: BatchView) {
    this.view.set(v);
    this.grouping.set(v.batch.grouping || 'range');
    const ids = new Set(v.entries.map((e) => e.id));
    this.selected.set(new Set([...this.selected()].filter((id) => ids.has(id))));
  }

  private noticeTimer: ReturnType<typeof setTimeout> | undefined;
  /** Shows a toast; confirmations fade after 4 s, errors stay until closed. */
  private say(tone: 'ok' | 'error' | 'info', text: string) {
    this.notice.set({ tone, text });
    clearTimeout(this.noticeTimer);
    if (tone !== 'error') this.noticeTimer = setTimeout(() => this.notice.set(null), 4000);
  }

  private handle = (okMessage?: string) => ({
    next: (res: { message?: string; data?: BatchView } | BatchView) => {
      this.busy.set(false);
      const v = 'batch' in res ? res : res.data!;
      this.setView(v);
      const msg = okMessage ?? ('message' in res ? res.message : undefined);
      if (msg) this.say('ok', msg);
    },
    error: (e: any) => { this.busy.set(false); this.say('error', e.error?.message || 'Something went wrong.'); },
  });

  // ── Grid cells ─────────────────────────────────────────────────────

  cellValue(e: ConsolidationEntry, c: GridColumn): string {
    const v = e[ENTRY_KEY[c.key]];
    if (v == null) return '';
    if (c.kind === 'money') return Number(v).toFixed(2);
    if (c.kind === 'rate') return String(Number(v));
    return String(v);
  }

  draftValue(c: GridColumn): string {
    const v = (this.draft as Record<string, unknown>)[c.key];
    return v == null ? '' : String(v);
  }

  inputType(c: GridColumn): string {
    if (c.kind === 'date') return 'date';
    if (c.kind === 'money' || c.kind === 'rate') return 'number';
    return 'text';
  }

  /**
   * Saves one edited cell. When the amount or rate changes and the tax still
   * equalled amount × rate, the tax follows, so the common case needs one edit.
   */
  onCellChange(e: ConsolidationEntry, c: GridColumn, raw: string) {
    const patch: EntryInput = {};
    applyCell(patch, c.key, raw);
    if (!raw.trim() && c.key !== 'refFrom') (patch as Record<string, unknown>)[c.key] = null;
    if (c.key === 'amountExcl' || c.key === 'taxRate') {
      const oldTax = round2(Number(e.amount_excl) * Number(e.tax_rate) / 100);
      if (Math.abs(oldTax - Number(e.tax_amount)) < 0.011) {
        const amount = c.key === 'amountExcl' ? Number(patch.amountExcl ?? 0) : Number(e.amount_excl);
        const rate = c.key === 'taxRate' ? Number(patch.taxRate ?? 0) : Number(e.tax_rate);
        patch.taxAmount = round2(amount * rate / 100);
        if (rate > 0 && e.tax_type === '06') patch.taxType = '01';
      }
    }
    if (c.key === 'taxType' && (patch.taxType === '06' || patch.taxType === 'E')) {
      patch.taxRate = 0;
      patch.taxAmount = 0;
    } else if (c.key === 'taxType' && !Number(e.tax_rate)) {
      // Switched to a taxed type with no rate yet: use the usual rate, then the tax follows.
      const rate = this.defaultRate(patch.taxType);
      if (rate) {
        patch.taxRate = rate;
        patch.taxAmount = round2(Number(e.amount_excl) * rate / 100);
      }
    }
    this.busy.set(true);
    this.svc.updateRow(this.id, e.id, patch).subscribe(this.handle(''));
  }

  onDraftChange(c: GridColumn, raw: string) {
    applyCell(this.draft, c.key, raw);
    if (!raw.trim()) (this.draft as Record<string, unknown>)[c.key] = undefined;
    if (c.key === 'taxType') {
      if (this.draft.taxType === '06' || this.draft.taxType === 'E') this.draft.taxRate = 0;
      else if (!Number(this.draft.taxRate)) this.draft.taxRate = this.defaultRate(this.draft.taxType) ?? this.draft.taxRate;
    }
  }

  /**
   * The rate a taxed row usually has: the one this batch already uses for that
   * tax type, else the standard rate (sales tax 10%, service tax 8%; F&B and a
   * few services charge 6%, which the user can type over).
   */
  defaultRate(taxType: string | null | undefined): number | null {
    if (!taxType) return null;
    const used = this.entries().find((e) => e.tax_type === taxType && Number(e.tax_rate) > 0);
    if (used) return Number(used.tax_rate);
    return ({ '01': 10, '02': 8 } as Record<string, number>)[taxType] ?? null;
  }

  /** Tax the new row will get if the Tax cell is left blank: amount × rate. */
  draftTax(): number {
    return round2(Number(this.draft.amountExcl ?? 0) * Number(this.draft.taxRate ?? 0) / 100);
  }

  draftTotal(): number | null {
    if (this.draft.amountExcl == null) return null;
    return round2(Number(this.draft.amountExcl) + Number(this.draft.taxAmount ?? this.draftTax()));
  }

  addDraft() {
    const d = this.draft;
    if (!d.refFrom && d.amountExcl == null) { this.say('info', 'Type at least the receipt number and amount.'); return; }
    const rate = Number(d.taxRate ?? 0);
    const row: EntryInput = {
      ...d,
      source: 'manual',
      taxType: d.taxType ?? (rate > 0 ? '01' : '06'),
      taxRate: rate,
      taxAmount: d.taxAmount ?? round2(Number(d.amountExcl ?? 0) * rate / 100),
    };
    this.busy.set(true);
    this.svc.addRows(this.id, [row]).subscribe({
      ...this.handle(''),
      next: (res) => {
        this.busy.set(false);
        this.setView(res.data);
        // Keep date, tax and branch for the next receipt; clear the rest.
        this.draft = { entryDate: d.entryDate, taxType: d.taxType, taxRate: d.taxRate, branch: d.branch };
        setTimeout(() => (document.querySelector('.draft-row input') as HTMLInputElement | null)?.focus());
      },
    });
  }

  /** Enter moves down a row in the same column, like a spreadsheet. */
  onCellKey(ev: KeyboardEvent, rowIndex: number, colIndex: number, isDraft = false) {
    const move = (dr: number) => {
      ev.preventDefault();
      const target = document.querySelector<HTMLInputElement>(`[data-cell="${rowIndex + dr}-${colIndex}"]`)
        ?? (dr > 0 ? document.querySelector<HTMLInputElement>(`[data-cell="draft-${colIndex}"]`) : null);
      (ev.target as HTMLInputElement).blur();
      target?.focus();
    };
    if (ev.key === 'Enter' && isDraft) { ev.preventDefault(); (ev.target as HTMLInputElement).blur(); this.addDraft(); return; }
    if (ev.key === 'Enter' || (ev.key === 'ArrowDown' && ev.altKey)) move(1);
    else if (ev.key === 'ArrowUp' && ev.altKey) move(-1);
  }

  /**
   * A block pasted from Excel (several cells) becomes new rows, filled from
   * the column the paste started in. A single value pastes normally.
   */
  onPaste(ev: ClipboardEvent, colIndex: number) {
    const text = ev.clipboardData?.getData('text/plain') ?? '';
    if (!/[\t\n]/.test(text.trim())) return;
    ev.preventDefault();
    if (!this.canEdit()) return;
    const { rows, skipped } = rowsFromPaste(parseTsv(text), this.columns(), colIndex);
    if (!rows.length) { this.say('info', 'Nothing to paste.'); return; }
    // Rows pasted without a date take the date typed in the new-row line, if any.
    if (this.draft.entryDate) for (const r of rows) r.entryDate ??= this.draft.entryDate;
    this.busy.set(true);
    this.svc.addRows(this.id, rows).subscribe(
      this.handle(`${rows.length} row${rows.length === 1 ? '' : 's'} pasted${skipped ? `, ${skipped} blank skipped` : ''}. Check any flagged rows.`),
    );
  }

  // ── Selection and delete ───────────────────────────────────────────

  toggle(id: number) {
    const s = new Set(this.selected());
    s.has(id) ? s.delete(id) : s.add(id);
    this.selected.set(s);
  }

  allSelected = computed(() => {
    const ids = this.entries().filter((e) => e.status !== 'moved_out').map((e) => e.id);
    return ids.length > 0 && ids.every((id) => this.selected().has(id));
  });

  toggleAll(on: boolean) {
    this.selected.set(on ? new Set(this.entries().filter((e) => e.status !== 'moved_out').map((e) => e.id)) : new Set());
  }

  deleteSelected() {
    const ids = [...this.selected()];
    if (!ids.length) return;
    this.busy.set(true);
    this.svc.deleteRows(this.id, ids).subscribe(this.handle());
  }

  deleteRow(e: ConsolidationEntry) {
    this.busy.set(true);
    this.svc.deleteRows(this.id, [e.id]).subscribe(this.handle());
  }

  // ── Import, template, daily rows ───────────────────────────────────

  onImport(ev: Event) {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.busy.set(true);
    this.svc.importFile(this.id, file).subscribe(this.handle());
  }

  downloadTemplate(format: 'xlsx' | 'csv') {
    const type = this.batch()?.type ?? 'public_sales';
    this.svc.downloadTemplate(format, type).subscribe({
      next: (blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${type === 'individual_payments' ? 'payments-to-individuals' : 'daily-sales'}-template.${format}`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      },
      error: () => this.say('error', 'Could not download the template.'),
    });
  }

  addDaily() {
    this.busy.set(true);
    this.svc.addDaily(this.id).subscribe(this.handle());
  }

  // ── Scan receipts ──────────────────────────────────────────────────

  openScan() { this.scans.set([]); this.drawer.set('scan'); }

  /** Template format menu in the toolbar. */
  tplOpen = signal(false);

  /** Receipts dragged over the drop area. */
  scanDrag = signal(false);
  onScanDrag(ev: DragEvent, over: boolean) {
    ev.preventDefault();
    this.scanDrag.set(over);
  }
  onScanDrop(ev: DragEvent) {
    ev.preventDefault();
    this.scanDrag.set(false);
    const ok = /\.(jpe?g|png|webp|pdf)$/i;
    this.addScanFiles(Array.from(ev.dataTransfer?.files ?? []).filter((f) => ok.test(f.name) || f.type.startsWith('image/')));
  }

  onScanFiles(ev: Event) {
    const input = ev.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    this.addScanFiles(files);
  }

  private addScanFiles(files: File[]) {
    if (!files.length) return;
    const start = this.scans().length;
    this.scans.update((s) => [...s, ...files.map((file) => ({ file, state: 'reading' as const, keep: true }))]);
    // One at a time: the ai-service reads a page in several seconds.
    const next = (i: number) => {
      if (i >= start + files.length) return;
      this.scanOne(i, false, () => next(i + 1));
    };
    next(start);
  }

  scanOne(i: number, force: boolean, done?: () => void) {
    const item = this.scans()[i];
    this.patchScan(i, { state: 'reading', message: undefined });
    this.svc.scan(this.id, item.file, force).subscribe({
      next: (r) => {
        if (!r.accepted) this.patchScan(i, { state: 'rejected', result: r, keep: false, message: 'The photo is too unclear to read.' });
        else this.patchScan(i, { state: 'done', result: r, row: { ...r.row } });
        done?.();
      },
      error: (e) => { this.patchScan(i, { state: 'failed', keep: false, message: e.error?.message || 'Could not read this file.' }); done?.(); },
    });
  }

  patchKeep(i: number, keep: boolean) { this.patchScan(i, { keep }); }

  private patchScan(i: number, patch: Partial<ScanItem>) {
    this.scans.update((s) => s.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  }

  setScanField(i: number, key: 'entryDate' | 'refFrom' | 'amountExcl' | 'taxAmount', raw: string) {
    const row = { ...(this.scans()[i].row ?? {}) };
    applyCell(row, key, raw);
    if (key === 'taxAmount') row.taxType = Number(row.taxAmount) > 0 ? (row.taxType === '06' ? '01' : row.taxType) : '06';
    this.patchScan(i, { row });
  }

  scanKeepCount = computed(() => this.scans().filter((s) => s.state === 'done' && s.keep).length);
  scanReading = computed(() => this.scans().some((s) => s.state === 'reading'));

  addScanned() {
    const rows = this.scans().filter((s) => s.state === 'done' && s.keep && s.row).map((s) => {
      const r = s.row!;
      const rate = Number(r.taxRate ?? 0);
      // A rate the receipt did not print is derived from the amounts.
      const derived = !rate && Number(r.taxAmount) > 0 && Number(r.amountExcl) > 0
        ? round2(Number(r.taxAmount) / Number(r.amountExcl) * 100) : rate;
      return { ...r, taxRate: derived, source: 'photo' };
    });
    if (!rows.length) return;
    this.busy.set(true);
    this.svc.addRows(this.id, rows).subscribe({
      ...this.handle(),
      next: (res) => { this.busy.set(false); this.setView(res.data); this.say('ok', res.message); this.drawer.set('none'); },
    });
  }

  viewAttachment(e: ConsolidationEntry) {
    if (!e.attachment_id) return;
    this.svc.attachment(this.id, e.attachment_id).subscribe({
      next: (blob) => window.open(URL.createObjectURL(blob), '_blank'),
      error: () => this.say('error', 'Could not open the attachment.'),
    });
  }

  // ── Move out ───────────────────────────────────────────────────────

  openMoveOut(e: ConsolidationEntry) {
    this.moveEntry.set(e);
    this.moveClientId = '';
    this.moveError.set('');
    this.drawer.set('moveout');
    this.http.get<any>('/api/clients').subscribe({
      // Only clients LHDN has confirmed, as on a new invoice.
      next: (res) => this.moveClients.set((res.data?.clients ?? []).filter((c: any) => c.category !== 'general_public' && tinConfirmed(c))),
      error: () => {},
    });
  }

  confirmMoveOut() {
    const e = this.moveEntry();
    if (!e) return;
    if (!this.moveClientId) { this.moveError.set(this.isPayments() ? 'Choose the seller.' : 'Choose the customer.'); return; }
    this.busy.set(true);
    this.svc.moveOut(this.id, e.id, Number(this.moveClientId)).subscribe({
      next: (res) => {
        this.busy.set(false);
        this.setView(res.data);
        this.drawer.set('none');
        this.say('ok', `${res.message}. Open it from the row to complete and submit it.`);
      },
      error: (err) => { this.busy.set(false); this.moveError.set(err.error?.message || 'Could not move this row.'); },
    });
  }

  addClient() { this.router.navigate(['/clients/add']); }

  /** Rows LHDN wants on their own e-Invoice. */
  mustMoveOut(e: ConsolidationEntry) { return e.issues?.some((i) => i.code === 'over_limit'); }

  // ── Grouping, preview, submit ──────────────────────────────────────

  openSubmit() {
    this.submitError.set('');
    this.submitErrors.set([]);
    this.dlOpen.set(false);
    this.drawer.set('submit');
    this.loadPreview();
  }

  setGrouping(g: Grouping) {
    this.grouping.set(g);
    this.loadPreview();
  }

  loadPreview() {
    this.previewLoading.set(true);
    this.svc.preview(this.id, this.grouping()).subscribe({
      next: (p) => { this.preview.set(p); this.previewLoading.set(false); },
      error: (e) => { this.previewLoading.set(false); this.submitError.set(e.error?.message || 'Could not build the preview.'); },
    });
  }

  canSubmitNow = computed(() => {
    const p = this.preview();
    return !!p && p.phase.canSubmit && !p.errorCount && p.validation.valid && p.lines.length > 0 && this.perms.canApproveInvoices();
  });

  submit() {
    this.busy.set(true);
    this.submitError.set('');
    this.submitErrors.set([]);
    this.svc.submit(this.id, this.grouping()).subscribe({
      next: (res) => {
        this.busy.set(false);
        this.setView(res.data);
        this.drawer.set('none');
        this.say('ok', res.message);
      },
      error: (e) => {
        this.busy.set(false);
        this.submitError.set(e.error?.message || 'Submission failed.');
        const d = e.error?.data;
        if (d?.errors) this.submitErrors.set(d.errors.map((x: any) => x.message || String(x)));
        if (d?.batch) this.setView(d);
      },
    });
  }

  /** Download the previewed document: JSON or XML as MyInvois gets it, or a draft PDF. */
  async downloadDoc(format: 'json' | 'xml' | 'pdf') {
    const p = this.preview();
    this.dlOpen.set(false);
    if (!p || this.downloading()) return;
    this.downloading.set(format);
    if (format === 'pdf') {
      try {
        if (p.record) await this.pdf.downloadPdf(p.record);
      } catch {
        this.say('error', 'Could not make the PDF.');
      }
      this.downloading.set(null);
      return;
    }
    this.svc.downloadDocument(this.id, this.grouping(), format).subscribe({
      next: ({ blob, fileName }) => { saveBlob(blob, fileName); this.downloading.set(null); },
      error: () => { this.say('error', `Could not make the ${format.toUpperCase()} file.`); this.downloading.set(null); },
    });
  }

  /** Credit, debit or refund note against the validated consolidated e-Invoice. */
  adjust(kind: 'credit-notes' | 'debit-notes' | 'refunds') {
    const invoiceId = this.batch()?.invoice_id;
    if (invoiceId) this.router.navigate([`/${kind}/new`], { queryParams: { invoiceId } });
  }

  issueText(e: ConsolidationEntry) { return (e.issues ?? []).map((i) => i.message).join('\n'); }
  back() { this.router.navigate(['/consolidated']); }
}
