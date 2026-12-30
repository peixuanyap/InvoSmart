import { LhdnHelpComponent } from '../../core/precheck/lhdn-help.component';
// src/app/invoices/adjustment-create/adjustment-create.component.ts
import { Component, OnInit, signal, computed, inject, ElementRef, DestroyRef, afterNextRender, HostListener } from '@angular/core';
import { CommonModule, Location } from '@angular/common';
import {
  ReactiveFormsModule,
  FormsModule,
  FormBuilder,
  FormArray,
  Validators,
  FormGroup,
} from '@angular/forms';
import { Router, RouterModule, ActivatedRoute } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { canViewInBrowser, fileSize, showFile, uniqueFileName } from '../../core/services/attachment-view';
import { LhdnLookupService } from '../../core/services/lhdn-lookup.service';
import { TourService } from '../../core/tour/tour.service';
import { InvoiceService, LhdnWindow } from '../../core/services/invoice.service';
import { ItemSuggestion, SuggestionsService } from '../../core/services/suggestions.service';
import { AiService, ClassificationSuggestion } from '../../core/services/ai.service';
import { PrecheckPanelComponent } from '../../core/precheck/precheck-panel.component';
import { AddClientComponent } from '../../clients/add-client.component';
import { PrecheckFinding, PrecheckResult, PrecheckService } from '../../core/precheck/precheck.service';
import { AuthService } from '../../core/services/auth.service';
import { calcInvoice, calcLine, rateForType } from '../../core/einvoice/invoice-calc';

// ── Types ──────────────────────────────────────────────────────────────────────

export type AdjType = 'credit_note' | 'debit_note' | 'refund';

interface AdjConfig {
  title: string;
  subtitle: string;
  typeCode: string;
  prefix: string;
  itemsLabel: string;
  amountLabel: string;
  grandLabel: string;
  diffSign: '+' | '-';
  reasonPresets: string[];
  showRefundPayment: boolean;
  submitLabel: string;
  backRoute: string;
}

const ADJ_CONFIGS: Record<AdjType, AdjConfig> = {
  credit_note: {
    title: 'New Credit Note',
    subtitle: 'Reduces the value of a previously validated invoice',
    typeCode: '02',
    prefix: 'CN',

    itemsLabel: 'Items being credited',
    amountLabel: 'Credited amount (RM)',
    grandLabel: 'Total credit',
    diffSign: '-',
    reasonPresets: [
      'Return of goods',
      'Pricing error',
      'Discount applied',
      'Overbilled',
      'Wrong quantity',
      'Other',
    ],
    showRefundPayment: false,
    submitLabel: 'Issue credit note',
    backRoute: '/credit-notes',
  },
  debit_note: {
    title: 'New Debit Note',
    subtitle: 'Adds charges to a previously validated invoice',
    typeCode: '03',
    prefix: 'DN',
    itemsLabel: 'Additional charges',
    amountLabel: 'Charge amount (RM)',
    grandLabel: 'Total additional charge',
    diffSign: '+',
    reasonPresets: [
      'Additional services',
      'Expedited shipping',
      'Undercharged',
      'Price adjustment',
      'Extra materials',
      'Other',
    ],
    showRefundPayment: false,
    submitLabel: 'Issue debit note',
    backRoute: '/debit-notes',
  },
  refund: {
    title: 'New Refund Note',
    subtitle: 'Confirms money returned to the buyer',
    typeCode: '04',
    prefix: 'RN',
    itemsLabel: 'Items being refunded',
    amountLabel: 'Refunded amount (RM)',
    grandLabel: 'Total refund',
    diffSign: '-',
    reasonPresets: [
      'Faulty goods returned',
      'Service not delivered',
      'Overpayment',
      'Order cancelled',
      'Duplicate payment',
      'Other',
    ],
    showRefundPayment: true,
    submitLabel: 'Issue refund note',
    backRoute: '/refunds',
  },
};

interface OriginalInvoice {
  id: number;
  /** What credit and refund notes can still take back (from the server). */
  adjustable_amount?: number | null;
  invoice_number: string;
  status: string;
  lhdn_uuid: string | null;
  issue_date: string;
  currency_code: string;
  total_payable_amount: number;
  client_name: string;
  client_tin: string;
  client_reg_type: string;
  client_reg_no: string;
  client_sst: string;
  client_phone: string;
  client_email: string;
  client_add1: string;
  client_add2: string;
  client_add3: string;
  client_city: string;
  client_state: string;
  client_postcode: string;
  client_country: string;
  type_code?: string;
  is_consolidated?: boolean;
}

interface InvoiceSearchResult {
  id: number;
  invoice_number: string;
  client_name: string;
  issue_date: string;
  status: string;
  total_payable_amount: number;
  lhdn_uuid: string | null;
  lhdn_status: string | null;
}

// ── Component ─────────────────────────────────────────────────────────────────

@Component({
  selector: 'app-adjustment-create',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, FormsModule, RouterModule, PrecheckPanelComponent, LhdnHelpComponent, AddClientComponent],
  templateUrl: './adjustment-create.component.html',
  styleUrls: ['./adjustment-create.component.css'],
})
export class AdjustmentCreateComponent implements OnInit {
  private fb = inject(FormBuilder);
  private http = inject(HttpClient);
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  readonly lhdn = inject(LhdnLookupService);
  private invoiceSvc = inject(InvoiceService);
  private auth = inject(AuthService);
  private readonly tour = inject(TourService);   // first-visit tips

  private readonly api = '/api';

  // ── Doc type — resolved from route data ──────────────────────────
  adjType = signal<AdjType>('credit_note');
  cfg = computed(() => ADJ_CONFIGS[this.adjType()]);

  // ── Edit mode ─────────────────────────────────────────────────────
  editMode = signal(false);
  editId = signal<number | null>(null);
  loadingInvoice = signal(false);
  rejectionReason = signal<string | null>(null);
  /** Rejected by LHDN (explained by the help panel), not by an approver. */
  rejectedByLhdn = signal(false);

  // ── Document number state ─────────────────────────────────────────
  numberLoading = signal(false);
  numberConflict = signal(false);

  get taxTypes() {
    return this.lhdn.taxTypes;
  }
  get classifCodes() {
    return this.lhdn.classificationCodes;
  }
  get paymentModes() {
    return this.lhdn.paymentModes;
  }
  get uomCodes() {
    return this.lhdn.uomCodes;
  }

  // ── Original invoice search ───────────────────────────────────────
  invSearchQuery = signal('');
  invSearchResults = signal<InvoiceSearchResult[]>([]);
  invSearchLoading = signal(false);
  showSearchDropdown = signal(false);
  originalInvoice = signal<OriginalInvoice | null>(null);

  // ── Reason presets ────────────────────────────────────────────────
  selectedReason = signal('');

  // ── Nav / UI ─────────────────────────────────────────────────────
  activeSection = signal('reference');
  saving = signal(false);
  error = signal('');

  // ── Main form ─────────────────────────────────────────────────────
  form = this.fb.group({
    // Sec 1 — original invoice ref (read-only display fields)
    origInvoiceId: ['', Validators.required],
    // Type code of the document being adjusted — decides whether this
    // adjustment is standard (02/03/04) or self-billed (12/13/14).
    origTypeCode: ['01'],
    origInvoiceNumber: [''],
    origLhdnUuid: [''], // LHDN-mandatory
    origIssueDate: [''],
    origTotal: [''],
    origCurrency: ['MYR'],

    // Client (read-only, auto-filled from original)
    clientName: [''],
    clientTin: [''],
    clientIdType: [''],
    clientIdNo: [''],
    clientSst: [''],
    clientPhone: [''],
    clientEmail: [''],
    clientAddress: [''],

    // Sec 2 — document info
    docNumber: ['', Validators.required],
    issueDate: [new Date().toISOString().slice(0, 10), Validators.required],
    reason: ['', Validators.required], // maps to line description / note

    // Sec 3 — items
    taxOption: ['exclusive'],
    items: this.fb.array([]),

    // Sec 4 — refund payment (refund note only)
    showRefundPayment: [false],
    refundPaymentMode: ['03'],
    refundAccountRef: [''],
    refundDate: [''],
    refundAmount: [null as number | null],

    // Sec 5 — additional
    additionalInfo: [''],
    customFormNo: [''],
    customK2FormNo: [''],
    incoterms: [''],

    // Sec 6 — attachments: saved ones by id (no data), new ones with base64 data
    attachments: this.fb.array([]),
  });

  // ── Signal bridge — makes computed() reactive to form changes ─────
  private _fv = signal<any>(null);
  private syncFv() {
    this._fv.set(this.form.getRawValue());
  }
  private startFvSync() {
    this.form.valueChanges.subscribe(() => this.syncFv());
    this.syncFv();
  }

  // ── Computed totals (read from signal, never from FormControl) ────
  // invoice-calc.ts follows the same steps as the server, which saves its own figures.
  private readonly location = inject(Location);

  calc = computed(() => {
    const v = this._fv();
    return calcInvoice(v?.items ?? [], { taxOption: v?.taxOption });
  });
  subtotal = computed(() => this.calc().subtotal);
  totalTax = computed(() => this.calc().tax);
  taxExclusiveAmount = computed(() => this.calc().excludingTax);
  taxInclusiveAmount = computed(() => this.calc().includingTax);
  grandTotal = computed(() => this.calc().payable);
  amountProblems = computed(() => this.calc().problems);

  /** The original's total, from the original itself (not a copy kept on the form). */
  origTotalNum = computed(() => {
    const o = this.originalInvoice();
    return o ? +o.total_payable_amount || 0 : +(this.f('origTotal')?.value || 0);
  });
  /** Other notes on the same original (this one left out when editing it). */
  private otherNotes = computed(() => {
    const list: { id: number; kind: string; status: string; total_payable_amount: number }[] =
      (this.originalInvoice() as any)?.adjustment_notes?.notes ?? [];
    return list.filter((n) => n.id !== this.editId());
  });
  /**
   * Credit notes and refund notes are limited apart: goods returned are often
   * a credit note AND a refund note for the same money. A refund note counts
   * earlier refunds; a credit (or debit) note counts earlier credits. Debit
   * notes add to both.
   */
  readonly limitKind = computed<'credit' | 'refund'>(() => (this.adjType() === 'refund' ? 'refund' : 'credit'));
  private netOf(statuses: string[]) {
    const kind = this.limitKind();
    const sum = this.otherNotes()
      .filter((n) => statuses.includes(n.status) && (n.kind === kind || n.kind === 'debit'))
      .reduce((s, n) => s + (n.kind === 'debit' ? -1 : 1) * Number(n.total_payable_amount || 0), 0);
    return Math.round(sum * 100) / 100;
  }
  /** Credited (or, for a refund note, refunded) by earlier validated notes, net of validated debit notes. */
  alreadyAdjusted = computed(() => this.netOf(['validated']));
  /** Earlier notes not validated yet (awaiting approval or LHDN): not in the balance, but held back from the limit. */
  inProgress = computed(() => this.netOf(['pending', 'approved', 'submitted']));
  /** What a credit or refund note can still take back. */
  adjustable = computed(() => Math.round((this.origTotalNum() - this.alreadyAdjusted() - this.inProgress()) * 100) / 100);
  overLimit = computed(() => this.cfg().diffSign === '-' && !!this.originalInvoice() && this.grandTotal() > this.adjustable() + 0.005);
  diffAmount = computed(() => this.grandTotal());
  /** The original's balance once this note is validated (other notes still in progress not counted). */
  remaining = computed(() => {
    const base = this.origTotalNum() - this.alreadyAdjusted();
    const diff = this.diffAmount();
    return Math.round((this.cfg().diffSign === '-' ? base - diff : base + diff) * 100) / 100;
  });

  // ── FormArray accessor ────────────────────────────────────────────
  get attachments(): FormArray {
    return this.form.get('attachments') as FormArray;
  }
  get items(): FormArray {
    return this.form.get('items') as FormArray;
  }

  // ─────────────────────────────────────────────────────────────────
  ngOnInit() {
    const routeType = this.route.snapshot.data['adjType'] as AdjType;
    if (routeType) this.adjType.set(routeType);

    this.startFvSync();

    const id = this.route.snapshot.paramMap.get('id');
    if (id) {
      // ── Edit mode ──────────────────────────────────────────────
      this.editMode.set(true);
      this.editId.set(+id);
      this.loadingInvoice.set(true);
      this.invoiceSvc.getInvoiceById(+id).subscribe({
        next: (inv: any) => {
          this.loadingInvoice.set(false);
          while (this.items.length) this.items.removeAt(0);

          // Set search query: use original_invoice_number if the backend returns it,
          // otherwise leave blank — the fetch below will fill in the correct number.
          this.invSearchQuery.set(inv.original_invoice_number || '');

          this.form.patchValue({
            origInvoiceId: String(inv.original_invoice_id || ''),
            origTypeCode: (inv as any).original_type_code
              || (['12','13','14'].includes(inv.type_code) ? '11' : '01'),
            origInvoiceNumber: inv.original_invoice_number || '',
            origLhdnUuid: inv.original_invoice_uuid || '',
            origIssueDate: inv.original_issue_date || '',
            origTotal: String(inv.original_total || ''),
            origCurrency: inv.currency_code,
            clientName: inv.client_name || '',
            clientTin: inv.client_tin || '',
            clientIdType: inv.client_reg_type || '',
            clientIdNo: inv.client_reg_no || '',
            clientSst: inv.client_sst || '',
            clientPhone: inv.client_phone || '',
            clientEmail: inv.client_email || '',
            docNumber: inv.invoice_number,
            issueDate: inv.issue_date?.slice(0, 10) || '',
            reason: inv.description || '',
            taxOption: inv.tax_option,
            additionalInfo: inv.additional_info || '',
            incoterms: inv.incoterms || '',
          });
          // Files already attached, kept (or removed) when the note is saved.
          while (this.attachments.length) this.attachments.removeAt(0);
          for (const a of inv.attachments ?? []) {
            this.attachments.push(this.fb.group({
              id: [a.id], name: [a.file_name], size: [a.file_size], mimeType: [a.mime_type], data: [null],
            }));
          }

          if (inv.rejection_reason) this.rejectionReason.set(inv.rejection_reason);
          this.rejectedByLhdn.set(inv.lhdn_status === 'Invalid');

          // ── Restore originalInvoice signal so the snapshot card renders ──
          // Fetch the full original invoice to repopulate the card.
          // Falls back to a lightweight object built from the draft's own
          // snapshot columns if the original can't be loaded.
          if (inv.original_invoice_id) {
            this.http.get<any>(`${this.api}/invoices/${inv.original_invoice_id}`).subscribe({
              next: (res) => {
                const origData = res.data ?? res;
                this.originalInvoice.set(origData);
                this.origHasNoUuid.set(!origData.lhdn_uuid);
                // Replace the raw ID/fallback text with the actual invoice number
                this.invSearchQuery.set(origData.invoice_number || '');
              },
              error: () => {
                // Original invoice may have been deleted or access denied.
                // Build a minimal snapshot from the columns stored on the draft.
                this.originalInvoice.set({
                  id: inv.original_invoice_id,
                  invoice_number: inv.original_invoice_number || '',
                  status: 'unknown',
                  lhdn_uuid: inv.original_invoice_uuid || null,
                  issue_date: inv.original_issue_date || '',
                  currency_code: inv.currency_code,
                  total_payable_amount: inv.original_total || 0,
                  client_name: inv.client_name || '',
                  client_tin: inv.client_tin || '',
                  client_reg_type: inv.client_reg_type || '',
                  client_reg_no: inv.client_reg_no || '',
                  client_sst: inv.client_sst || '',
                  client_phone: inv.client_phone || '',
                  client_email: inv.client_email || '',
                  client_add1: '',
                  client_add2: '',
                  client_add3: '',
                  client_city: '',
                  client_state: '',
                  client_postcode: '',
                  client_country: '',
                } as OriginalInvoice);
                this.origHasNoUuid.set(!inv.original_invoice_uuid);
              },
            });
          }

          for (const line of inv.lines) {
            const taxLine = line.tax_lines?.[0];
            const discount = line.allowance_charges?.find((ac: any) => !ac.charge_indicator);
            this.addItem();
            this.items.at(this.items.length - 1).patchValue({
              itemName: line.description,
              classifCode: line.classification_code || '004',
              uom: line.unit_code,
              quantity: line.quantity,
              unitPrice: line.unit_price,
              discount: discount?.amount || 0,
              taxType: taxLine?.tax_type_code || '01',
              taxPercent: taxLine?.tax_percent || 0,
              taxExemptionReason: taxLine?.tax_exemption_reason || '',
            });
          }
          this.syncFv();
        },
        error: () => {
          this.loadingInvoice.set(false);
          this.error.set('Failed to load document.');
        },
      });
    } else {
      // ── Create mode ────────────────────────────────────────────
      this.addItem();
      this.generateDocNumber();
      // Opened from an invoice or a consolidated batch: preselect the original.
      const preset = Number(this.route.snapshot.queryParamMap.get('invoiceId'));
      if (preset) this.selectOriginalInvoice({ id: preset, invoice_number: '' } as InvoiceSearchResult);
    }
  }

  /**
   * Within 72 hours of validation the original can simply be cancelled in
   * MyInvois (e-Invoice Guideline v4.8 §2.3.6), which is cleaner than a note
   * for a document that was wrong from the start.
   */
  origWindow = signal<LhdnWindow | null>(null);

  private loadOrigWindow(id: number) {
    this.origWindow.set(null);
    this.invoiceSvc.getLhdnWindow(id).subscribe({ next: (w) => this.origWindow.set(w), error: () => {} });
  }

  // ── Document number — sequential from backend ─────────────────────
  generateDocNumber() {
    this.numberLoading.set(true);
    this.numberConflict.set(false);
    this.invoiceSvc.getNextInvoiceNumber(this.cfg().typeCode).subscribe({
      next: (res) => {
        this.form.patchValue({ docNumber: res.invoiceNumber });
        this.numberLoading.set(false);
      },
      error: () => {
        this.numberLoading.set(false);
      },
    });
  }

  origHasNoUuid = signal(false);

  // ── Original invoice search ───────────────────────────────────────
  onSearchInput(event: Event) {
    const q = (event.target as HTMLInputElement).value;
    this.invSearchQuery.set(q);
    if (q.length < 2) {
      this.invSearchResults.set([]);
      this.showSearchDropdown.set(false);
      return;
    }
    this.invSearchLoading.set(true);
    this.showSearchDropdown.set(true);
    // Only invoices LHDN has validated can be adjusted: a note must quote
    // the original's UUID, and LHDN rejects one whose original it has not
    // validated. Submitted (still being checked), approved or rejected
    // invoices are left out.
    this.http
      .get<any>(`${this.api}/invoices`, {
        // No typeCode filter: an adjustment can be raised against a standard
        // invoice (01) OR a self-billed one (11). Filtering to '01' made
        // self-billed invoices unfindable, so they could never be adjusted.
        params: { search: q, status: 'validated', limit: '20' },
      })
      .subscribe({
        next: (res) => {
          const all: InvoiceSearchResult[] = res.data?.invoices ?? [];
          // Only invoices can be adjusted — not other credit/debit/refund notes.
          this.invSearchResults.set(
            all
              .filter(
                (i: any) =>
                  i.status === 'validated' && !!i.lhdn_uuid && ['01', '11'].includes(i.type_code),
              )
              .slice(0, 10),
          );
          this.invSearchLoading.set(false);
        },
        error: () => {
          this.invSearchLoading.set(false);
        },
      });
  }

  selectOriginalInvoice(result: InvoiceSearchResult) {
    this.invSearchLoading.set(true);
    this.showSearchDropdown.set(false);
    this.invSearchQuery.set(result.invoice_number);
    // GET /api/invoices/:id  — full detail including client snapshot
    this.http.get<any>(`${this.api}/invoices/${result.id}`).subscribe({
      next: (res) => {
        const inv: OriginalInvoice = res.data;
        this.originalInvoice.set(inv);
        const addr = [
          inv.client_add1,
          inv.client_add2,
          inv.client_add3,
          inv.client_city,
          inv.client_state,
          inv.client_postcode,
          inv.client_country,
        ]
          .filter(Boolean)
          .join(', ');
        this.form.patchValue({
          origInvoiceId: String(inv.id),
          origTypeCode: (inv as any).type_code || '01',
          origInvoiceNumber: inv.invoice_number,
          origLhdnUuid: inv.lhdn_uuid || '',
          origIssueDate: inv.issue_date,
          origTotal: String(inv.total_payable_amount),
          origCurrency: inv.currency_code,
          clientName: inv.client_name,
          clientTin: inv.client_tin,
          clientIdType: inv.client_reg_type,
          clientIdNo: inv.client_reg_no,
          clientSst: inv.client_sst || 'NA',
          clientPhone: inv.client_phone || 'NA',
          clientEmail: inv.client_email || 'NA',
          clientAddress: addr,
        });
        this.origHasNoUuid.set(!inv.lhdn_uuid);
        if (!this.invSearchQuery()) this.invSearchQuery.set(inv.invoice_number);
        this.loadOrigWindow(inv.id);
        this.invSearchLoading.set(false);
      },
      error: () => {
        this.invSearchLoading.set(false);
        this.error.set('Failed to load invoice details');
      },
    });
  }

  /** Time left in the 72-hour window, "71h 54m". */
  windowLeft(): string {
    const w = this.origWindow();
    const ms = w?.closesAt ? new Date(w.closesAt).getTime() - Date.now() : (w?.hoursLeft ?? 0) * 3600e3;
    const mins = Math.max(0, Math.floor(ms / 60000));
    return `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`;
  }

  clearOriginalInvoice() {
    this.originalInvoice.set(null);
    this.origWindow.set(null);
    this.invSearchQuery.set('');
    this.origHasNoUuid.set(false);
    this.form.patchValue({
      origInvoiceId: '',
      origInvoiceNumber: '',
      origLhdnUuid: '',
      origIssueDate: '',
      origTotal: '',
      clientName: '',
      clientTin: '',
      clientIdType: '',
      clientIdNo: '',
      clientSst: '',
      clientPhone: '',
      clientEmail: '',
      clientAddress: '',
    });
  }

  closeDropdown() {
    setTimeout(() => this.showSearchDropdown.set(false), 150);
  }

  // ── Reason presets ────────────────────────────────────────────────
  selectReason(r: string) {
    this.selectedReason.set(r);
    const current = this.f('reason')?.value || '';
    // Only replace if it was a preset value or empty
    if (!current || this.cfg().reasonPresets.includes(current)) {
      this.form.patchValue({ reason: r === 'Other' ? '' : r });
    }
  }

  /**
   * Type code for THIS adjustment.
   *
   * An adjustment inherits the self-billed nature of the document it adjusts:
   *   invoice 01 → CN 02 / DN 03 / RN 04
   *   invoice 11 → CN 12 / DN 13 / RN 14
   *
   * LHDN rejects a standard credit note raised against a self-billed invoice,
   * so this is derived rather than left to the user.
   */
  effectiveTypeCode(): string {
    const base = this.cfg().typeCode;                 // '02' | '03' | '04'
    const origSelfBilled = this.form?.get('origTypeCode')?.value === '11';
    if (!origSelfBilled) return base;
    return ({ '02': '12', '03': '13', '04': '14' } as Record<string, string>)[base] ?? base;
  }

  /** True when this adjustment will be issued as self-billed. */
  isSelfBilledAdjustment(): boolean {
    return ['12', '13', '14'].includes(this.effectiveTypeCode());
  }

  // ── Item suggestions: past items, as on the invoice form ─────────
  private readonly suggest = inject(SuggestionsService);
  itemSug = signal<{ row: number; items: ItemSuggestion[]; top: number; left: number; width: number } | null>(null);
  itemSugActive = signal(0);
  private itemSugTimer: ReturnType<typeof setTimeout> | null = null;
  private itemSugRun = 0;

  onItemNameInput(i: number, ev: Event) {
    const input = ev.target as HTMLInputElement;
    const q = input.value.trim();
    if (this.itemSugTimer) clearTimeout(this.itemSugTimer);
    if (q.length < 2) { this.itemSug.set(null); return; }
    this.itemSugTimer = setTimeout(() => {
      const run = ++this.itemSugRun;
      this.suggest.items(q, this.f('origCurrency')?.value || 'MYR').subscribe({
        next: (r) => {
          if (run !== this.itemSugRun || document.activeElement !== input) return;
          const items = r.items.filter((s) => s.description.trim().toLowerCase() !== q.toLowerCase() || s.uses > 0);
          if (!items.length) { this.itemSug.set(null); return; }
          const box = input.getBoundingClientRect();
          this.itemSug.set({ row: i, items, top: box.bottom + 4, left: box.left, width: Math.max(box.width, 380) });
          this.itemSugActive.set(0);
        },
        error: () => this.itemSug.set(null),
      });
    }, 300);
  }

  onItemNameKeydown(ev: KeyboardEvent) {
    const s = this.itemSug();
    if (!s) return;
    if (ev.key === 'ArrowDown') { ev.preventDefault(); this.itemSugActive.set((this.itemSugActive() + 1) % s.items.length); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); this.itemSugActive.set((this.itemSugActive() - 1 + s.items.length) % s.items.length); }
    else if (ev.key === 'Enter') { ev.preventDefault(); this.pickItem(s.items[this.itemSugActive()]); }
    else if (ev.key === 'Escape') { this.itemSug.set(null); }
  }

  closeItemSug() { setTimeout(() => this.itemSug.set(null), 150); }

  /** The list sits under the box it belongs to: scrolling the page closes it. */
  @HostListener('window:scroll')
  onScrollCloseSug() { if (this.itemSug()) this.itemSug.set(null); }

  /** "Others · Piece · Sales Tax 6%" */
  itemSugMeta(it: ItemSuggestion): string {
    const parts: string[] = [];
    if (it.classifCode) parts.push(this.lhdn.getClassification(it.classifCode));
    if (it.uom) {
      const u = this.lhdn.getUom(it.uom);
      parts.push(u === 'one' ? 'unit' : u);
    }
    if (it.taxType) {
      const t = this.lhdn.getTaxType(it.taxType);
      parts.push(it.taxPercent ? `${t} ${it.taxPercent}%` : t);
    }
    return parts.join(' · ');
  }

  /** Fills the line from a past item, with the price this company prefers for it (or the one clicked). */
  pickItem(s: ItemSuggestion, price: 'last' | 'usual' = s.preferredPrice) {
    const open = this.itemSug();
    const row = open && this.items.at(open.row);
    if (!row) return;
    row.patchValue({
      itemName: s.description,
      ...(s.uom ? { uom: s.uom } : {}),
      ...(s.classifCode ? { classifCode: s.classifCode } : {}),
      ...(s.taxType ? { taxType: s.taxType } : {}),
      ...(s.taxPercent !== null ? { taxPercent: s.taxPercent } : {}),
      unitPrice: price === 'usual' ? s.usualPrice : s.lastPrice,
    });
    this.suggest.feedback('item', s.key, 'picked', price);
    this.itemSug.set(null);
  }

  // ── Classification code from the item name (AI), as on the invoice form ──
  private readonly ai = inject(AiService);
  suggesting = signal<number | null>(null);
  codeHints = signal<Record<number, string>>({});

  suggestCode(i: number) {
    const item = this.items.at(i);
    const description = (item.get('itemName')?.value || '').trim();
    if (!description) { this.codeHints.update((s) => ({ ...s, [i]: 'Enter an item name first.' })); return; }
    this.suggesting.set(i);
    this.ai.classifyBatch([{ description }], null).subscribe({
      next: (out) => {
        this.suggesting.set(null);
        const res = out.items[0];
        if (!res) return;
        if (res.code) item.patchValue({ classifCode: res.code });
        this.codeHints.update((s) => ({ ...s, [i]: this.codeHint(res) }));
      },
      error: (e: any) => {
        this.suggesting.set(null);
        this.codeHints.update((s) => ({ ...s, [i]: e.error?.message || 'Could not get a suggestion.' }));
      },
    });
  }

  private codeHint(res: ClassificationSuggestion): string {
    // Just the code and how sure it is; the matching rule or model detail is not for the user.
    const pct = Math.round(Number(res.confidence) || 0);
    return pct > 0 ? `Suggested ${res.code}, ${pct}% confident` : `Suggested ${res.code} by AI`;
  }

  // ── Attachments (as on the invoice form) ──────────────────────────
  static readonly MAX_FILE = 10 * 1024 * 1024;
  static readonly MAX_TOTAL = 20 * 1024 * 1024;
  readonly attachError = signal('');
  readonly dragging = signal(false);

  onAttachment(event: Event) {
    const input = event.target as HTMLInputElement;
    this.addFiles(input.files);
    input.value = '';
  }

  onDropFiles(ev: DragEvent) {
    ev.preventDefault();
    this.dragging.set(false);
    this.addFiles(ev.dataTransfer?.files ?? null);
  }

  private addFiles(files: FileList | null) {
    if (!files?.length) return;
    const allowed = /\.(pdf|jpe?g|png|xlsx)$/i;
    let total = (this.attachments.value as any[]).reduce((s, a) => s + (a.size || 0), 0);
    const refused: string[] = [];
    const ok: File[] = [];
    for (const file of Array.from(files)) {
      if (!allowed.test(file.name)) { refused.push(`${file.name} is not a PDF, JPG, PNG or XLSX file`); continue; }
      if (file.size > AdjustmentCreateComponent.MAX_FILE) { refused.push(`${file.name} is over 10 MB`); continue; }
      if (total + file.size > AdjustmentCreateComponent.MAX_TOTAL) { refused.push(`${file.name} would take the attachments over 20 MB altogether`); continue; }
      total += file.size;
      ok.push(file);
    }
    this.attachError.set(refused.length ? `Not attached: ${refused.join('; ')}.` : '');
    ok.forEach((file) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const base64 = (e.target?.result as string).split(',')[1];
        const existing = this.attachments.value as { name: string; size: number; data: string | null }[];
        const same = existing.find((a) => a.data ? a.data === base64 : a.name === file.name && a.size === file.size);
        if (same) {
          const note = `${file.name} is already attached${same.name !== file.name ? ` as ${same.name}` : ''}.`;
          this.attachError.set(this.attachError() ? `${this.attachError()} ${note}` : note);
          return;
        }
        this.attachments.push(this.fb.group({
          name: [uniqueFileName(file.name, existing.map((a) => a.name))],
          size: [file.size],
          mimeType: [file.type],
          data: [base64],
        }));
      };
      reader.readAsDataURL(file);
    });
  }

  removeAttachment(i: number) { this.attachments.removeAt(i); }

  /** A file saved with the note earlier: opened (PDF, image) or downloaded. */
  openSavedAttachment(a: { id: number; name: string; mimeType: string | null }) {
    const id = this.editId();
    if (!id) return;
    const tab = canViewInBrowser(a.mimeType) ? window.open('', '_blank') : null;
    this.invoiceSvc.attachment(id, a.id).subscribe({
      next: (blob) => showFile(blob, a.name, tab),
      error: () => { tab?.close(); this.attachError.set(`Could not open ${a.name}. Try again.`); },
    });
  }

  sizeOf = fileSize;

  // ── Items ─────────────────────────────────────────────────────────
  addItem() {
    this.items.push(
      this.fb.group({
        itemName: ['', Validators.required],
        classifCode: ['004'],
        unitPrice: [0, [Validators.required, Validators.min(0)]],
        uom: ['C62'],
        quantity: [1, [Validators.required, Validators.min(0.0001)]],
        discount: [0],
        taxType: ['01'],
        taxPercent: [10],
        // Required only for an exempt (E) line; see the taxType subscription.
        taxExemptionReason: [''],
        amount: [{ value: 0, disabled: true }],
        lineTotal: [{ value: 0, disabled: true }],
      }),
    );
    this.subscribeItemCalc(this.items.length - 1);
  }

  private subscribeItemCalc(idx: number) {
    const item = this.items.at(idx) as FormGroup;
    const recalc = () => {
      const r = calcLine(item.getRawValue(), this.f('taxOption')?.value === 'inclusive' ? 'inclusive' : 'exclusive');
      item.get('amount')?.setValue(r.amount.toFixed(2), { emitEvent: false });
      item.get('lineTotal')?.setValue(r.total.toFixed(2), { emitEvent: false });
    };
    ['quantity', 'unitPrice', 'discount', 'taxPercent', 'taxType'].forEach((f) =>
      item.get(f)?.valueChanges.subscribe(recalc),
    );
    // Exempt and not-applicable lines carry no tax, so their rate is 0; a
    // sales or service tax line moves to a rate that belongs to it. An exempt
    // line must also say why.
    item.get('taxType')?.valueChanges.subscribe((t) => {
      const rate = +item.get('taxPercent')?.value;
      const next = rateForType(String(t), rate);
      if (next !== rate) item.get('taxPercent')?.setValue(next);
      const reason = item.get('taxExemptionReason');
      if (String(t) === 'E') reason?.setValidators([Validators.required, Validators.maxLength(300)]);
      else { reason?.clearValidators(); reason?.setValue('', { emitEvent: false }); }
      reason?.updateValueAndValidity({ emitEvent: false });
    });
    this.form.get('taxOption')?.valueChanges.subscribe(recalc);
    recalc();
  }

  removeItem(i: number) {
    if (this.items.length > 1) {
      this.items.removeAt(i);
      this.codeHints.set({});
      this.syncFv();
    }
  }

  // ── Nav ───────────────────────────────────────────────────────────
  // The menu highlights the section being read as the page scrolls (inside the
  // app shell's <main class="page-content">). While a menu click glides to its
  // section, the scroll position does not change the highlight.
  private host = inject(ElementRef);
  private destroyRef = inject(DestroyRef);
  private scroller: HTMLElement | null = null;
  private navScrolling = false;
  private navTimer: ReturnType<typeof setTimeout> | undefined;
  private static readonly SECTIONS = ['reference', 'docinfo', 'items', 'refundpay', 'additional', 'attachments'];

  constructor() {
    afterNextRender(() => {
      this.tour.offer('adjustment-form');
      this.scroller = (this.host.nativeElement as HTMLElement).closest('.page-content') as HTMLElement | null;
      const target: HTMLElement | Window = this.scroller ?? window;
      const onScroll = () => {
        if (this.navScrolling) { this.releaseNavSoon(150); return; }
        this.spy();
      };
      target.addEventListener('scroll', onScroll, { passive: true });
      this.destroyRef.onDestroy(() => {
        target.removeEventListener('scroll', onScroll);
        clearTimeout(this.navTimer);
      });
    });
  }

  private releaseNavSoon(ms: number) {
    clearTimeout(this.navTimer);
    this.navTimer = setTimeout(() => { this.navScrolling = false; }, ms);
  }

  /** The last section whose top has passed a line near the top; at the bottom, the last one. */
  private spy() {
    const present = AdjustmentCreateComponent.SECTIONS
      .map((id) => ({ id, el: document.getElementById(`sec-${id}`) }))
      .filter((s): s is { id: string; el: HTMLElement } => !!s.el);
    if (!present.length) return;
    const sc = this.scroller;
    const top = sc ? sc.getBoundingClientRect().top : 0;
    const height = sc ? sc.clientHeight : window.innerHeight;
    const line = top + Math.min(160, height * 0.3);
    let current = present[0].id;
    for (const s of present) if (s.el.getBoundingClientRect().top <= line) current = s.id;
    const atBottom = sc ? sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 4
                        : window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4;
    if (atBottom && (sc ? sc.scrollTop : window.scrollY) > 0) current = present[present.length - 1].id;
    if (current !== this.activeSection()) this.activeSection.set(current);
  }

  scrollTo(section: string) {
    this.activeSection.set(section);
    this.navScrolling = true;
    this.releaseNavSoon(900);
    document
      .getElementById(`sec-${section}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ── Submit ────────────────────────────────────────────────────────
  saveAsDraft() {
    if (!this.form.get('origInvoiceId')?.value && !this.editMode()) {
      this.form.get('origInvoiceId')?.markAsTouched();
      this.error.set('Choose the invoice this document adjusts, under Original invoice, then save the draft again.');
      this.scrollTo('reference');
      return;
    }
    if (!this.form.get('docNumber')?.value) {
      this.form.get('docNumber')?.markAsTouched();
      this.error.set('Enter a document number under Document info, then save the draft again.');
      this.scrollTo('docinfo');
      return;
    }
    const invalidQtyIndex = this.items.controls.findIndex((item) => {
      const qty = Number(item.get('quantity')?.value);
      return !Number.isFinite(qty) || qty < 0.0001;
    });

    if (invalidQtyIndex !== -1) {
      this.items.at(invalidQtyIndex).get('quantity')?.markAsTouched();

      this.error.set(
        `Line ${invalidQtyIndex + 1}: Quantity must be at least 0.0001.`
      );

      this.scrollTo('items');
      return;
    }

    this.error.set('');
    this.postAdjustment(true);
  }

  submit() {
    this.form.markAllAsTouched();
    if (!this.f('origLhdnUuid')?.value && !this.editMode()) {
      this.error.set(
        'The original invoice has not been validated by LHDN yet (no UUID). You can save as draft, but cannot submit until the original invoice is validated.',
      );
      this.scrollTo('reference');
      return;
    }
    if (this.form.invalid) {
      if (this.items.controls.some((c) => c.get('taxExemptionReason')?.invalid)) {
        this.error.set('Give the reason for each tax-exempt line.');
        this.scrollTo('items');
        return;
      }
      if (this.f('origInvoiceId')?.value && this.items.invalid) {
        this.error.set('Fill in every item line: an item name and a quantity above zero. The missing ones are marked in red.');
        this.scrollTo('items');
        return;
      }
      this.error.set(!this.f('origInvoiceId')?.value && !this.editMode()
        ? 'Choose the invoice this document adjusts, under Original invoice.'
        : 'Some required fields are missing. They are marked in red.');
      this.scrollTo('reference');
      return;
    }
    if (this.amountProblems().length) {
      this.error.set(`Some amounts cannot be right: ${this.amountProblems().join('; ')}.`);
      this.scrollTo('items');
      return;
    }
    if (!(this.grandTotal() > 0)) {
      this.error.set('A credit, debit or refund note must be for more than RM 0.00.');
      this.scrollTo('items');
      return;
    }
    if (this.overLimit()) {
      this.error.set(
        `This note is RM ${this.grandTotal().toFixed(2)}, but only ${this.formatAmount(this.adjustable())} of invoice ` +
        `${this.fv('origInvoiceNumber')} is left to ${this.limitKind()}.`,
      );
      this.scrollTo('items');
      return;
    }
    this.error.set('');
    // Saved as a draft and checked first, as on the invoice form; sent for
    // approval at once when nothing is found.
    this.checkNote(true);
  }

  // ── Pre-submission check (the same one as for invoices) ───────────
  private readonly precheckSvc = inject(PrecheckService);
  precheck = signal<PrecheckResult | null>(null);
  checking = signal(false);
  precheckError = signal('');
  /** Checked with only warnings or suggestions left: waiting for "Submit anyway". */
  awaitingConfirm = signal(false);
  /** The check's sections, as this form names them. */
  readonly precheckSections = { billing: 'Original invoice', general: 'Document info', items: 'Items', payment: 'Refund payment' };

  /** Saves the note as a draft, then runs the check on it (and sends it when clean, if asked). */
  // ── Edit the buyer from the pre-submission check ──────────────
  // Opens the same side panel as Clients, so the note being written stays here.
  clientPanelEditId = signal<number | null>(null);
  openClientEdit(id: number) { if (id) this.clientPanelEditId.set(id); }
  closeClientPanel() { this.clientPanelEditId.set(null); }
  onClientSaved() {
    this.closeClientPanel();
    if (this.precheck()) setTimeout(() => this.checkNote(), 300);
  }

  checkNote(andSend = false) {
    if (!this.form.get('origInvoiceId')?.value && !this.editMode()) {
      this.error.set('Choose the invoice this document adjusts, under Original invoice, then check again.');
      this.scrollTo('reference');
      return;
    }
    this.error.set('');
    this.checking.set(true);
    this.awaitingConfirm.set(false);
    this.precheckError.set('');
    const payload = this.buildPayload(true);
    const req$ = this.editMode()
      ? this.invoiceSvc.updateInvoice(this.editId()!, payload)
      : this.invoiceSvc.createInvoice(payload);
    req$.subscribe({
      next: (saved: any) => {
        const id = saved?.id ?? this.editId();
        if (id && !this.editMode()) {
          this.editMode.set(true);
          this.editId.set(id);
          this.location.replaceState(`${this.cfg().backRoute}/${id}/edit`);   // saved as a draft; keep editing it
        }
        this.form.markAsPristine();
        this.runPrecheck(id, andSend);
      },
      error: (e: any) => {
        this.checking.set(false);
        if (e.status === 409) {
          this.numberConflict.set(true);
          this.error.set('Document number already exists. Click refresh to get a new one.');
        } else {
          this.error.set(e.error?.message || 'Could not save the draft to check it. Try again.');
        }
      },
    });
  }

  private runPrecheck(id: number | null | undefined, andSend: boolean) {
    if (!id) { this.checking.set(false); return; }
    this.precheckSvc.check(id).subscribe({
      next: (r) => {
        this.precheck.set(r);
        this.checking.set(false);
        const { errors, warnings, tips } = r.summary;
        if (andSend && !errors && !warnings && !tips) { this.precheck.set(null); this.postAdjustment(false); return; }
        if (andSend && errors) {
          this.error.set(`Saved as a draft. ${errors === 1 ? 'One problem needs' : `${errors} problems need`} fixing before it can be sent for approval; see the pre-submission check below.`);
        }
        this.awaitingConfirm.set(andSend && !errors);
        setTimeout(() => document.getElementById('sec-precheck')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
      },
      error: (e) => {
        this.checking.set(false);
        if (andSend) { this.postAdjustment(false); return; }   // the check is a help, not a gate
        this.precheckError.set(e?.error?.message || 'The check could not run. Try again.');
      },
    });
  }

  /** Warnings only, and the user wants it sent as it is. */
  proceedAnyway() {
    this.awaitingConfirm.set(false);
    this.postAdjustment(false);
  }

  /** Puts a finding's suggested values into the form (the invoice form's names mapped to this one's). */
  applyFinding(f: PrecheckFinding) {
    if (f.fix?.type !== 'form') return;
    for (const c of f.fix.changes) {
      const name = c.control === 'invoiceDate' ? 'issueDate' : c.control;
      const ctl = this.form.get(name);
      if (!ctl) continue;
      ctl.setValue(c.value);
      ctl.markAsDirty();
    }
  }

  /** Scrolls to where a finding is. */
  showFinding(f: PrecheckFinding) {
    const map: Record<string, string> = { billing: 'reference', general: 'docinfo', items: 'items', payment: 'refundpay' };
    const target = map[f.section];
    if (!target || !document.getElementById(`sec-${target}`)) return;
    this.scrollTo(target);
    if (f.line === undefined) return;
    setTimeout(() => {
      const row = document.querySelectorAll('#sec-items tbody tr:not(.exempt-row)')[f.line!] as HTMLElement | undefined;
      row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 450);
  }

  private postAdjustment(saveAsDraft: boolean) {
    this.saving.set(true);
    this.error.set('');
    const payload = this.buildPayload(saveAsDraft);
    const cfg = this.cfg();
    const req$ = this.editMode()
      ? this.invoiceSvc.updateInvoice(this.editId()!, payload)
      : this.invoiceSvc.createInvoice(payload);
    this.sendSave(req$, cfg);
  }

  /** The request body for create and update, from the form. */
  private buildPayload(saveAsDraft: boolean): any {
    const f = this.form.getRawValue();
    const cfg = this.cfg();

    const payload: any = {
      // An adjustment inherits the self-billed nature of what it adjusts: a
      // credit note against a self-billed invoice (11) must itself be
      // self-billed (12). Deriving it removes a choice the user could get
      // wrong, and LHDN rejects the mismatch.
      typeCode: this.effectiveTypeCode(),
      originalInvoiceId: f.origInvoiceId ? +f.origInvoiceId : undefined,
      originalInvoiceUuid: f.origLhdnUuid || undefined,
      docNumber: f.docNumber,
      issueDate: f.issueDate,
      reason: f.reason,
      description: f.reason, // stored in DB description column
      currency: f.origCurrency || 'MYR',
      taxOption: f.taxOption,
      totalExcludingTax: this.taxExclusiveAmount(),
      totalTaxAmount: this.totalTax(),
      totalIncludingTax: this.taxInclusiveAmount(),
      allowanceTotalAmount: 0,
      chargeTotalAmount: 0,
      roundingAmount: 0,
      totalPayableAmount: this.grandTotal(),
      additionalInfo: f.additionalInfo || undefined,
      customFormNo: f.customFormNo || undefined,
      incoterms: f.incoterms || undefined,
      // Saved files by id, new ones with their data; always sent, so a removed file goes.
      attachments: (f.attachments as any[]).map((a: any) => (a.id
        ? { id: a.id }
        : { name: a.name, size: a.size, mimeType: a.mimeType, data: a.data })),
      customK2FormNo: f.customK2FormNo || undefined,
      saveAsDraft,
      userRole: this.auth.currentUser()?.role,
      items: f.items.map((it: any) => ({
        itemName: it.itemName,
        classifCode: it.classifCode,
        unitPrice: it.unitPrice,
        uom: it.uom,
        quantity: it.quantity,
        discount: it.discount || 0,
        taxType: it.taxType,
        taxPercent: it.taxPercent,
        taxExemptionReason: it.taxType === 'E' ? (it.taxExemptionReason || '').trim() || undefined : undefined,
      })),
    };

    if (cfg.showRefundPayment && f.showRefundPayment) {
      payload.payment = {
        paymentModeCode: f.refundPaymentMode,
        payeeAccountNo: f.refundAccountRef,
        prepaymentDate: f.refundDate,
        prepaymentAmount: f.refundAmount,
      };
    }
    return payload;
  }

  private sendSave(req$: Observable<any>, cfg: { backRoute: string }) {
    req$.subscribe({
      next: () => {
        this.saving.set(false);
        this.router.navigate([cfg.backRoute]);
      },
      error: (e: any) => {
        this.saving.set(false);
        // Saved, but only as a draft: keep editing that draft, so pressing the
        // button again after fixing does not create a second copy.
        const draft = e.status === 422 && e.error?.data?.savedAsDraft ? e.error.data.invoice : null;
        if (draft?.id && !this.editMode()) {
          this.editMode.set(true);
          this.editId.set(draft.id);
          this.location.replaceState(`${cfg.backRoute}/${draft.id}/edit`);
        }
        if (e.status === 409) {
          this.numberConflict.set(true);
          this.error.set('Document number already exists. Click refresh to get a new one.');
        } else {
          this.error.set(e.error?.message || 'Failed to save. Please try again.');
        }
      },
    });
  }

  cancel() {
    this.router.navigate([this.cfg().backRoute]);
  }

  // ── Format helpers ────────────────────────────────────────────────
  formatDate(d: string): string {
    if (!d) return '—';
    return new Date(d).toLocaleDateString('en-MY', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  }
  formatAmount(n: number): string {
    return `RM ${n.toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  f(n: string) {
    return this.form.get(n);
  }
  fv(n: string) {
    return this.form.get(n)?.value;
  }
}